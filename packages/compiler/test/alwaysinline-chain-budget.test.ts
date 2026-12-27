/* `alwaysinline` copies a callee into every call site that reaches it, so a
 * chain of small functions that calls its predecessor more than once can
 * multiply at every layer. The loop-callee heuristic only marks a chain
 * whose whole copy stays within its node budget, and only up to four
 * bodies; the loop-entry fast copy has its own, larger budget and no
 * chain-length limit, so its fixtures here are longer than the loop-callee
 * heuristic accepts. These programs pin both sides. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

/** A chain of `layers` functions, each calling its predecessor `fan` times,
 * whose top is called once per iteration of a top-level loop. */
function chain(layers: number, fan: number): string {
  let source = "function c1(x: number): number { return x + 1; }\n";
  for (let layer = 2; layer <= layers; layer++) {
    const terms = Array.from({ length: fan }, () => `c${layer - 1}(x)`).join(" + ");
    source += `function c${layer}(x: number): number { return ${terms}; }\n`;
  }
  source += `let total = 0;
for (let i = 0; i < 10; i++) total = total + c${layers}(i);
console.log(total);
`;
  return source;
}

async function emit(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-inline-budget-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outPath, outDir: dir, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), { pointerBits: 64 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const marks = (ll: string): string[] =>
  ll.split("\n").filter((line) => line.includes("alwaysinline"));

test("a chain whose copies stay within the budget marks its call sites", async () => {
  const ll = await emit(chain(4, 2));
  // The leaf is reached through every inlined body: its two calls inside c2
  // carry the attribute, as do the calls of c2, c3 and c4.
  expect(ll).toMatch(/call [^@]*@sc_f_c1[^(\s]*\([^)]*\) alwaysinline/);
  expect(ll).toMatch(/call [^@]*@sc_f_c4[^(\s]*\([^)]*\) alwaysinline/);
  expect(marks(ll).length).toBe(7);
});

test("a chain whose copies multiply past the budget marks nothing", async () => {
  const ll = await emit(chain(4, 4));
  // Four calls at every layer expand the leaf to 64 copies, past the budget.
  expect(marks(ll)).toEqual([]);
});

/** `layers` bodies, each calling the one below it twice, ending in a leaf. */
function chainBodies(layers: number): string {
  let source = "function c1(x: number): number { return x + 1; }\n";
  for (let layer = 2; layer <= layers; layer++)
    source += `function c${layer}(x: number): number { return c${layer - 1}(x) + c${layer - 1}(x); }\n`;
  return source;
}

/** A `sum` whose loop indexes `values` by `(i + offset) % size`, read from a
 * double parameter: the fast copy assumes an integer range for `offset`,
 * the ordinary copy does not, so the loop runs as two copies. The loop
 * calls `callee` once per iteration. */
function versionedLoop(bodies: string, callee: string): string {
  return `${bodies}
function sum(values: Int32Array, offset: number, size: number): number {
  let total = 0;
  let i = 0;
  while (i < values.length) {
    total += values[(i + offset) % size]! + ${callee}(i);
    i++;
  }
  return total;
}
const values = new Int32Array([3, 1, 4, 1, 5]);
for (const offset of [0, 3, 2 ** 40, 1.5, -0, NaN])
  console.log(sum(values, offset, values.length));
`;
}

/** The fast and the ordinary copy of `sum`'s loop. */
function loopCopies(ll: string): { fast: string; slow: string } {
  const body = /define internal double @sc_bf_sum\([^\n]*\{([\s\S]*?)\n\}/.exec(ll)?.[1];
  expect(body, "the emitted sum body").toBeDefined();
  const fast = body!.indexOf("\nentry.fast");
  const slow = body!.indexOf("\nentry.slow");
  expect(fast, "the fast copy").toBeGreaterThan(-1);
  expect(slow, "the ordinary copy").toBeGreaterThan(fast);
  return { fast: body!.slice(fast, slow), slow: body!.slice(slow) };
}

/** The call lines of `symbol` in one copy of a loop. */
const calls = (copy: string, symbol: string): string[] =>
  copy.split("\n").filter((line) => line.includes("call") && line.includes(`@sc_f_${symbol}`));

test("a versioned loop's fast copy inlines a chain within its budget", async () => {
  // Six layers of two calls expand to 314 nodes, under the fast copy's 400,
  // and past the four-body limit of the loop-callee heuristic: the attribute
  // can only come from the loop-entry copy.
  const ll = await emit(versionedLoop(chainBodies(6), "c6"));
  const { fast, slow } = loopCopies(ll);
  expect(calls(fast, "c6")).toHaveLength(1);
  expect(calls(fast, "c6")[0]).toContain("alwaysinline");
  // The ordinary copy keeps the cost model's decision for the same call.
  expect(calls(slow, "c6")).toHaveLength(1);
  expect(calls(slow, "c6")[0]).not.toContain("alwaysinline");
});

test("a versioned loop's fast copy leaves a chain past its budget to LLVM", async () => {
  // Eight layers expand past 400 nodes: both copies keep the call unmarked.
  const ll = await emit(versionedLoop(chainBodies(8), "c8"));
  const { fast, slow } = loopCopies(ll);
  expect(calls(fast, "c8")).toHaveLength(1);
  expect(calls(fast, "c8")[0]).not.toContain("alwaysinline");
  expect(calls(slow, "c8")).toHaveLength(1);
  expect(calls(slow, "c8")[0]).not.toContain("alwaysinline");
});

test("a versioned loop's fast copy leaves a copy path that revisits a body to LLVM", async () => {
  // `cycleRoot` is uniquely called from the loop so it enters the budget check,
  // where `back` reaches itself through `pair` and no finite copy fits.
  const ll = await emit(
    versionedLoop(
      `function pair(x: number): number { return back(x) + back(x); }
function back(x: number): number { return pair(x); }
function cycleRoot(x: number): number { return back(x); }
`,
      "cycleRoot",
    ),
  );
  const { fast, slow } = loopCopies(ll);
  expect(calls(fast, "cycleRoot")).toHaveLength(1);
  expect(calls(fast, "cycleRoot")[0]).not.toContain("alwaysinline");
  expect(calls(slow, "cycleRoot")).toHaveLength(1);
  expect(calls(slow, "cycleRoot")[0]).not.toContain("alwaysinline");
});

/** The bodies of the module's `alwaysinline` definitions, by symbol. */
function inlineDefinitions(ll: string): Map<string, string[]> {
  const bodies = new Map<string, string[]>();
  const lines = ll.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const header = /^define\b.*@([\w.$]+)\(.*\balwaysinline\b.*\{/.exec(lines[index]!);
    if (header === null) continue;
    const body: string[] = [];
    for (index++; index < lines.length && lines[index] !== "}"; index++) body.push(lines[index]!);
    bodies.set(header[1]!, body);
  }
  return bodies;
}

/** The most lines a copy of a generated helper may expand to. */
const HELPER_COPY_LINES = 200;

/** The lines a copy of `name` expands to, through the other alwaysinline
 * definitions it calls, or null past `budget` or on a copy cycle. */
function expandedLines(
  name: string,
  bodies: ReadonlyMap<string, string[]>,
  budget: number,
): number | null {
  const path = new Set<string>();
  const visit = (current: string): number | null => {
    if (path.has(current)) return null;
    const body = bodies.get(current);
    if (body === undefined) return 0;
    // The body's own lines are checked before any of its calls is scanned,
    // so a leaf larger than the budget cannot pass as a bounded copy.
    if (body.length > budget) return null;
    path.add(current);
    let total = body.length;
    for (const line of body) {
      const call = /\bcall\b[^@]*@([\w.$]+)\(/.exec(line);
      if (call === null) continue;
      const inner = visit(call[1]!);
      if (inner === null) {
        path.delete(current);
        return null;
      }
      total += inner;
      if (total > budget) {
        path.delete(current);
        return null;
      }
    }
    path.delete(current);
    return total;
  };
  return visit(name);
}

test("the copy check refuses a body larger than the budget", () => {
  const body = (count: number, call?: string): string[] => [
    ...Array.from({ length: count }, () => "  %t = add i64 1, 2"),
    ...(call === undefined ? [] : [`  %u = ${call}`]),
  ];
  // A leaf past the budget is refused before any of its calls is scanned.
  const oversizedLeaf = new Map([["leaf", body(HELPER_COPY_LINES + 1)]]);
  expect(expandedLines("leaf", oversizedLeaf, HELPER_COPY_LINES)).toBeNull();
  // `pair` holds 151 lines on its own and calls a 50-line leaf: 201 in all,
  // which the check must refuse and a 49-line leaf must bring back in.
  const pair = (leafLines: number): Map<string, string[]> =>
    new Map([
      ["pair", body(150, "call i64 @leaf()")],
      ["leaf", body(leafLines)],
    ]);
  expect(expandedLines("pair", pair(50), HELPER_COPY_LINES)).toBeNull();
  expect(expandedLines("pair", pair(49), HELPER_COPY_LINES)).toBe(200);
});

test("the generated helper chain marked alwaysinline stays within a bounded copy", async () => {
  // A number-key map lookup inside a loop asks for the `.loop` lookup chain:
  // its entry, integer-key entry and hashed probes are all marked.
  const ll = await emit(`const m = new Map<number, number>();
m.set(1, 1);
let total = 0;
for (let i = 0; i < 10; i++) total = total + (m.get(1) ?? 0);
console.log(total);
`);
  const definitions = inlineDefinitions(ll);
  expect(definitions.size).toBeGreaterThan(1);
  for (const name of definitions.keys()) {
    const expanded = expandedLines(name, definitions, HELPER_COPY_LINES);
    expect(expanded, name).not.toBeNull();
    expect(expanded, name).toBeLessThanOrEqual(HELPER_COPY_LINES);
  }
});
