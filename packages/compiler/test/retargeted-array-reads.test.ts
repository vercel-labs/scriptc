/* An array converted to an array of a union (arrayRetype) stays one array
 * under the narrow name and the union's. A store through a dynamic view of
 * the union array is one the conversion cannot see, so the array can hold
 * another arm where the narrow name reads. A narrow read checks the arm of
 * the element before using it and stops with the element guard's trap
 * instead of reading the other arm with the narrow layout. Node reads
 * `undefined` there, so these programs intentionally diverge and are not
 * corpus cases (tests/corpus/union-array-dynamic-write-narrow-reads.ts pins
 * the reads that agree). */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const ELEMENT_TRAP =
  "scriptc: an array element read through a narrower view of the array holds a value of another type " +
  "(it was stored through a wider view of the same array)\n";

/** The LLVM of `source` in the repository, where `@scriptc/threads` resolves:
 * nothing is linked or run. */
async function emitLlvm(source: string): Promise<string> {
  mkdirSync(repoCache, { recursive: true });
  const dir = mkdtempSync(join(repoCache, "scriptc-retargeted-reads-ir-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const built = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ll"),
      outputKind: "llvm",
    });
    if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
    return readFileSync(join(dir, "main.ll"), "utf8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The publish walker of the checked array in `llvm`: the emitted function
 * whose body carries the slot prevalidation loop (pub.check.head). */
function checkedPublishWalker(llvm: string): string {
  for (const match of llvm.matchAll(/^define [^\n]*\n[\s\S]*?^}$/gm)) {
    if (match[0].includes("pub.check.head")) return match[0];
  }
  return "";
}

/** The basic blocks of an emitted function, by label. */
function emittedBlocks(fn: string): Map<string, { lines: string[]; term: string }> {
  const blocks = new Map<string, { lines: string[]; term: string }>();
  let current: { lines: string[]; term: string } | null = null;
  for (const raw of fn.split("\n")) {
    const label = /^([A-Za-z$._][\w$.-]*):$/.exec(raw);
    if (label !== null) {
      current = { lines: [], term: "" };
      blocks.set(label[1]!, current);
      continue;
    }
    if (current === null || raw.trim() === "" || raw.startsWith("}")) continue;
    if (/^\s+(?:br|ret|switch|unreachable|indirectbr|callbr|invoke|resume)\b/.test(raw)) {
      current.term = raw.trim();
    } else current.lines.push(raw.trim());
  }
  return blocks;
}

/** The labels `term` branches to. */
function successors(term: string): string[] {
  return [...term.matchAll(/label %([\w$.-]+)/g)].map((match) => match[1]!);
}

/** The predecessor blocks of every block, in emission order. */
function predecessorsOf(blocks: Map<string, { term: string }>): Map<string, string[]> {
  const preds = new Map<string, string[]>();
  for (const [label, block] of blocks) {
    for (const target of successors(block.term)) {
      const list = preds.get(target) ?? [];
      list.push(label);
      preds.set(target, list);
    }
  }
  return preds;
}

/** The workspace packages (`@scriptc/threads`) resolve from inside the
 * repository: `inRepo` builds there, under node_modules/.cache. */
const repoCache = join(import.meta.dirname, "../../../node_modules/.cache");

async function run(source: string, inRepo = false): Promise<ReturnType<typeof spawnSync>> {
  if (inRepo) mkdirSync(repoCache, { recursive: true });
  const dir = mkdtempSync(join(inRepo ? repoCache : tmpdir(), "scriptc-retargeted-reads-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const built = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize: process.env["SCRIPTC_SAN"] === "1",
    });
    if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
    return spawnSync(built.binaryPath, [], { timeout: 30_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const RECORDS = `
interface A { a: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1 }];
const wide: (A | B)[] = narrow;
append(wide, { b: "x" });
console.log("first", narrow[0]!.a);
`;

function expectTrap(result: ReturnType<typeof spawnSync>, stdout: string): void {
  expect(result.error).toBeUndefined();
  expect(result.signal).toBe("SIGABRT");
  expect(result.stdout.toString()).toBe(stdout);
  expect(result.stderr.toString()).toBe(ELEMENT_TRAP);
}

test.skipIf(process.platform === "win32")(
  "an indexed narrow read of another arm stops at the element guard",
  async () => {
    expectTrap(await run(`${RECORDS}console.log(String(narrow[1]!.a));\n`), "first 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "a narrow for-of and callback read of another arm stop at the element guard",
  async () => {
    expectTrap(
      await run(`${RECORDS}for (const value of narrow) console.log("of", value.a);\n`),
      "first 1\nof 1\n",
    );
    expectTrap(
      await run(`${RECORDS}console.log(narrow.map((value) => value.a).join(","));\n`),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a narrow pop and a comparator sort of another arm stop at the element guard",
  async () => {
    expectTrap(await run(`${RECORDS}console.log(String(narrow.pop()!.a));\n`), "first 1\n");
    expectTrap(
      await run(`${RECORDS}narrow.sort((p, q) => p.a - q.a);\nconsole.log("sorted");\n`),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "class arms and an undefined element stop at the element guard",
  async () => {
    expectTrap(
      await run(`
class A { a: number; constructor(a: number) { this.a = a; } }
class B { b: string; constructor(b: string) { this.b = b; } }
const narrow: A[] = [new A(1)];
const wide: (A | B)[] = narrow;
Array.prototype.push.call(wide, new B("x"));
console.log("first", narrow[0]!.a);
console.log(String(narrow[1]!.a));
`),
      "first 1\n",
    );
    expectTrap(
      await run(`
interface A { a: number }
const narrow: A[] = [{ a: 1 }];
const wide: (A | undefined)[] = narrow;
Reflect.set(wide, 1, undefined);
console.log("first", narrow[0]!.a, String(wide[1]));
console.log(String(narrow[1]!.a));
`),
      "first 1 undefined\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "typed JSON.stringify of another arm stops at the element guard, dense, holey and sliced",
  async () => {
    expectTrap(await run(`${RECORDS}console.log(JSON.stringify(narrow));\n`), "first 1\n");
    expectTrap(
      await run(`${RECORDS}narrow.length = 4;\nconsole.log(JSON.stringify(narrow));\n`),
      "first 1\n",
    );
    expectTrap(await run(`${RECORDS}console.log(JSON.stringify(narrow.slice(1)));\n`), "first 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "dynamic views and stream sources of another arm stop at the element guard",
  async () => {
    // A live view's indexed read, then a materialized copy of the array.
    expectTrap(
      await run(
        `${RECORDS}function show(v: any): void { console.log(v.length, JSON.stringify(v[1])); }\nshow(narrow);\n`,
      ),
      "first 1\n",
    );
    expectTrap(
      await run(
        `${RECORDS}function show(v: any): void { console.log(v.length, JSON.stringify(v)); }\nshow(narrow.slice());\n`,
      ),
      "first 1\n",
    );
    expectTrap(
      await run(
        `import { Readable } from "node:stream";\n${RECORDS}Readable.from(narrow).on("data", (d: A) => console.log("data", d.a));\n`,
      ),
      "first 1\n",
    );
    expectTrap(
      await run(
        `${RECORDS}const reader = ReadableStream.from(narrow).getReader();\nasync function main(): Promise<void> {\n  for (;;) {\n    const r = await reader.read();\n    if (r.done) break;\n    console.log("chunk", r.value.a);\n  }\n}\nvoid main();\n`,
      ),
      // The stream reads one element per chunk: the A first, then the B.
      "first 1\nchunk 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a comparator sort checks the values its snapshot hands the comparator",
  async () => {
    // A holey array sorts a compacted snapshot (sortValues).
    expectTrap(
      await run(
        `${RECORDS}narrow.length = 4;\nnarrow.sort((p, q) => (p?.a ?? 0) - (q?.a ?? 0));\nconsole.log("sorted");\n`,
      ),
      "first 1\n",
    );
    // Holes never reach the comparator, and only A values do: no trap.
    const result = await run(`
interface A { a: number }
interface B { b: string }
function total(xs: readonly (A | B)[]): number {
  let s = 0;
  for (const x of xs) if ("a" in x) s += x.a;
  return s;
}
const holey: A[] = [{ a: 9 }, { a: 4 }];
console.log(total(holey));
holey.length = 4;
holey.sort((p, q) => (p?.a ?? 0) - (q?.a ?? 0));
console.log(JSON.stringify(holey));
`);
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe('13\n[{"a":4},{"a":9},null,null]\n');
  },
);

test.skipIf(process.platform === "win32")(
  "a connect lookup answer of another arm stops at the element guard",
  async () => {
    // The lookup answer thunk reads each record's `address` at the narrow
    // record's offset: it checks the record first. The program never
    // connects, so it needs no listener.
    expectTrap(
      await run(`
import * as net from "node:net";
interface Addr { address: string; family: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
const narrow: Addr[] = [{ address: "127.0.0.1", family: 4 }];
const wide: (Addr | B)[] = narrow;
append(wide, { b: "x" });
console.log("first", narrow[0]!.address);
const socket = net.connect({
  port: 9,
  host: "example.invalid",
  autoSelectFamily: true,
  lookup: (
    hostname: string,
    options: unknown,
    callback: (err: Error | null, addresses: Addr[]) => void,
  ) => {
    callback(null, narrow);
  },
});
socket.on("error", () => console.log("error"));
`),
      "first 127.0.0.1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a bulk transfer of another arm into a narrow container stops at the element guard",
  async () => {
    // Spreads, concat, splice insertion, flat copies and Set seeds move raw
    // slots into a container with the narrow element ops: the source's
    // elements are checked before the move.
    for (const transfer of [
      "const copy: A[] = [...narrow];\nconsole.log(copy.length);",
      "const into: A[] = [{ a: 5 }];\ninto.push(...narrow);\nconsole.log(into.length);",
      "const joined = [{ a: 5 }].concat(narrow);\nconsole.log(joined.length);",
      "const into: A[] = [{ a: 5 }];\ninto.unshift(...narrow);\nconsole.log(into.length);",
      "const into: A[] = [{ a: 5 }];\ninto.splice(1, 0, ...narrow);\nconsole.log(into.length);",
      "console.log(narrow.flat().length);",
      "console.log(new Set(narrow).size);",
    ])
      expectTrap(await run(`${RECORDS}${transfer}\n`), "first 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "transfers of a shared array's own arm and a comparator without parameters do not trap",
  async () => {
    const result = await run(`
interface A { a: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
function total(xs: readonly (A | B)[]): number {
  let s = 0;
  for (const x of xs) if ("a" in x) s += x.a;
  return s;
}
const clean: A[] = [{ a: 1 }, { a: 2 }];
console.log(total(clean));
const into: A[] = [{ a: 5 }];
into.push(...clean);
into.unshift(...clean);
into.splice(1, 0, ...clean);
console.log([...clean, ...into].length, into.concat(clean).length, new Set(clean).size);
const narrow: A[] = [{ a: 1 }];
const wide: (A | B)[] = narrow;
append(wide, { b: "x" });
narrow.sort(() => 0);
console.log("sorted", wide.length);
`);
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("3\n9 9 2\nsorted 2\n");
  },
);

test.skipIf(process.platform === "win32")(
  "flat() of an inner array holding another arm stops at the element guard",
  async () => {
    // flatOne reads each element of the receiver as an inner array and
    // moves that array's slots into a result with the narrow element ops.
    expectTrap(
      await run(
        `${RECORDS}const nested: A[][] = [narrow, [{ a: 2 }]];\nconsole.log(nested.flat().length);\n`,
      ),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "NULL stored through a nullable view stops at the element guard before a retain",
  async () => {
    // Map and closure retains do not accept NULL: the slot is checked first.
    expectTrap(
      await run(`
function append(values: any[], value: any): void { values.push(value); }
const narrow: Map<string, number>[] = [new Map([["k", 1]])];
const wide: (Map<string, number> | null)[] = narrow;
append(wide, null);
const keep: Map<string, number>[] = [];
for (let i = 0; i < narrow.length; i++) keep.push(narrow[i]!);
console.log("kept", keep.length);
`),
      "",
    );
    expectTrap(
      await run(`
function append(values: any[], value: any): void { values.push(value); }
const narrow: (() => number)[] = [() => 1];
const wide: ((() => number) | null)[] = narrow;
append(wide, null);
const keep: (() => number)[] = [];
keep.push(narrow[1]!);
console.log("kept", keep.length);
`),
      "",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "publishing an array holding another arm stops at the element guard",
  async () => {
    // scr_pub_arr hands each slot to the element's publish walker, which
    // reads it with the narrow record's layout.
    expectTrap(
      await run(
        `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1, tag: "t" }];
const wide: (A | B)[] = narrow;
append(wide, { b: 2 });
console.log("first", narrow[0]!.tag);
publish(narrow);
console.log("published");
`,
        true,
      ),
      "first t\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "the transfer check of a sparse array walks its present elements only",
  async () => {
    // Two billion holes before the B: a check that queried every index
    // would take tens of seconds; the present-element walk is immediate.
    const started = Date.now();
    expectTrap(
      await run(`
interface A { a: number }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1 }];
const wide: (A | B)[] = narrow;
narrow.length = 2_000_000_000;
append(wide, { b: "x" });
console.log("first", narrow[0]!.a, narrow.length);
console.log([{ a: 5 }].concat(narrow).length);
`),
      "first 1 2000000001\n",
    );
    expect(Date.now() - started).toBeLessThan(20_000);
  },
);

test.skipIf(process.platform === "win32")(
  "toSpliced with items holding another arm stops at the element guard",
  async () => {
    // The copy takes the receiver's element ops and the items' slots.
    expectTrap(
      await run(
        `${RECORDS}const other: A[] = [{ a: 5 }];\nconsole.log(other.toSpliced(1, 0, ...narrow).length);\n`,
      ),
      "first 1\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "a present undefined in a sparse shared array stops at the element guard",
  async () => {
    // The slot past the dense storage is present: its state, not a NULL
    // test, decides that, and the element check rejects the unit arm.
    expectTrap(
      await run(`
interface A { a: number }
function append(values: any[], value: any): void { values.push(value); }
function get(xs: A[], i: number): A | undefined { return xs[i]; }
const narrow: A[] = [{ a: 1 }];
const wide: (A | undefined)[] = narrow;
narrow.length = 2_000_000_000;
append(wide, undefined);
console.log("first", get(narrow, 0)?.a, narrow.length);
const e = get(narrow, 2_000_000_000);
console.log(e === undefined ? "missing" : String(e.a));
`),
      "first 1 2000000001\n",
    );
  },
);

test.skipIf(process.platform === "win32")(
  "promise combinators over an array a nullable view wrote through settle without a crash",
  async () => {
    // A promise array converted to a nullable promise array is copied, so
    // the combinators see only promises; their entries are checked when the
    // conversion shares.
    const result = await run(`
function append(values: any[], value: any): void { values.push(value); }
const narrow: Promise<number>[] = [Promise.resolve(1)];
const wide: (Promise<number> | undefined)[] = narrow;
append(wide, undefined);
Promise.all(narrow).then((v) => console.log("all", v.length));
Promise.any(narrow).then((v) => console.log("any", v));
`);
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("all 1\nany 1\n");
  },
);

test.skipIf(process.platform === "win32")(
  "publishing an array whose foreign arm the runtime would skip stops at the element guard",
  async () => {
    // scr_pub_push skips NULL, the null sentinel and values already
    // published without calling the element walker: the array walker checks
    // every present slot first.
    expectTrap(
      await run(
        `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1, tag: "t" }];
const wide: (A | B)[] = narrow;
const b: B = { b: 2 };
publish(b);
append(wide, b);
console.log("first", narrow[0]!.tag);
publish(narrow);
console.log("published");
`,
        true,
      ),
      "first t\n",
    );
    expectTrap(
      await run(
        `
import { publish } from "@scriptc/threads";
function append(values: any[], value: any): void { values.push(value); }
const narrow: Map<string, number>[] = [new Map([["k", 1]])];
const wide: (Map<string, number> | null)[] = narrow;
append(wide, null);
console.log("first", narrow[0]!.size);
publish(narrow);
console.log("published");
`,
        true,
      ),
      "first 1\n",
    );
  },
);

/** A shared narrow array reached through many references, which is what a Map
 * with many keys on one array is to the publish walk: every entry hands the
 * array's walker the same object in one walk. */
const MANY_ALIASES = `
interface A { a: number; tag: string }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
function build(): A[] {
  const values: A[] = [{ a: 0, tag: "t" }];
  const wide: (A | B)[] = values;
  append(wide, { a: 1, tag: "w" });
  return values;
}
const narrow: A[] = build();
const aliases = new Map<string, A[]>();
for (let i = 0; i < 8; i++) aliases.set("k" + i, narrow);
publish(aliases);
`;

test.skipIf(process.platform === "win32")(
  "the checked publish walker scans a shared array's slots behind this walk's memo",
  async () => {
    // The scan runs once per array per walk, not once per reference: the
    // walker branches on the (array, validator) memo it records, and only its
    // not-yet-validated edge reaches the loop.
    const walker = checkedPublishWalker(
      await emitLlvm(`import { publish } from "@scriptc/threads";\n${MANY_ALIASES}`),
    );
    expect(walker).not.toBe("");
    const blocks = emittedBlocks(walker);
    const preds = predecessorsOf(blocks);
    const entry = blocks.get("entry");
    expect(entry, walker).toBeDefined();
    const memo =
      /(%[\w.$]+) = call zeroext i1 @scr_pub_arr_validated\(ptr %ctx, ptr %o, ptr (@[\w.$]+)\)/.exec(
        entry!.lines.join("\n"),
      );
    expect(memo, walker).not.toBeNull();
    // The walker is its own validator: a union view that marked the array
    // first cannot stand in for checking it against this element type.
    expect(memo![2]).toBe(/define internal void (@[\w.$]+)/.exec(walker)![1]);
    // Entry branches on the memo: the done block when it says validated, the
    // first scan block when it does not.
    const [done, first] = successors(entry!.term);
    expect(entry!.term).toBe(`br i1 ${memo![1]}, label %${done}, label %${first}`);
    const step = (label: string): string[] => {
      const block = blocks.get(label);
      expect(block, `missing block ${label}`).toBeDefined();
      return successors(block!.term);
    };
    // The scan chain hangs off that edge alone: first -> head, head -> the
    // body per present slot, body -> value/next, and the guard in value ->
    // its ok block -> next or its bad block (the trap).
    expect(step(first!)).toHaveLength(1);
    const head = step(first!)[0]!;
    const [body, loopDone] = step(head);
    expect(loopDone).toBe(done);
    const [value, next] = step(body);
    const [guardOk, guardBad] = step(value);
    expect(step(guardOk!)).toEqual([next]);
    expect(step(guardBad!)).toEqual([]);
    expect(preds.get(first!)).toEqual(["entry"]);
    expect([...preds.get(head)!].sort()).toEqual([first!, next].sort());
    expect(preds.get(body)).toEqual([head]);
    expect(preds.get(value)).toEqual([body]);
    expect(preds.get(guardOk!)).toEqual([value]);
    expect(preds.get(guardBad!)).toEqual([value]);
    expect([...preds.get(next)!].sort()).toEqual([body, guardOk!].sort());
    // One static loop serves every reference, and both the slot read and the
    // element guard's trap sit inside it: no path reads a slot without the
    // check, and the guard's other arm has no continuation.
    const reads = [...blocks].filter(([, block]) =>
      block.lines.some((line) => line.includes("@scr_arr_peek_ref(")),
    );
    expect(reads.map(([label]) => label)).toEqual([value]);
    const trap = [...blocks].find(([, block]) =>
      block.lines.some((line) => line.includes("call void @scr_trap(")),
    );
    expect(trap?.[0]).toBe(guardBad);
    expect(trap![1].term).toBe("unreachable");
  },
);

test.skipIf(process.platform === "win32")(
  "a narrow publish still checks an array a union view marked first",
  async () => {
    // A union view of the same array marks it published without checking the
    // slot against `A`, and the worklist runs the last pushed field first, so
    // the union walker can mark the array while the narrow walker waits on the
    // stack. The narrow walker's own memo, not the array's published bit,
    // decides whether it scans, and it scans.
    const SOURCE = `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
const narrow: A[] = [{ a: 1, tag: "t" }];
const wide: (A | B)[] = narrow;
append(wide, { b: 2 });
console.log("built", narrow[0]!.tag);
`;
    // `{ narrow, wide }` pushes narrow first, so the union walker runs first;
    // the other orders cover the narrow walker running first and the views
    // reached through a nested object and an array element.
    for (const holders of [
      `const holders = { narrow, wide };`,
      `const holders = { wide, narrow };`,
      `const holders = [{ narrow, wide }];`,
      `const holders = { inner: [{ narrow, wide }] };`,
    ]) {
      expectTrap(
        await run(`${SOURCE}${holders}\npublish(holders);\nconsole.log("published");\n`, true),
        "built t\n",
      );
    }
  },
);

test.skipIf(process.platform === "win32")(
  "a graph of clean views of one array publishes once and again without a refusal",
  async () => {
    // Every slot is an `A`, so neither the union walker nor the narrow walker
    // refuses, and a second publish of the narrow view is a no-op.
    const result = await run(
      `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
const clean: A[] = [{ a: 1, tag: "t" }, { a: 2, tag: "u" }];
const cleanWide: (A | B)[] = clean;
append(cleanWide, { a: 3, tag: "v" });
publish({ narrow: clean, wide: cleanWide });
publish(clean);
console.log("ok", clean.length);
`,
      true,
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("ok 3\n");
  },
);

test.skipIf(process.platform === "win32")(
  "a catchable publish refusal releases a populated validation memo once",
  async () => {
    // The narrow view validates its slots before the walk refuses a closure,
    // so the refusal releases a populated memo. That the refusal is catchable
    // and the memo is released once is what the program shows: the sanitized
    // lane's ASan reports a second free of it, and both attempts run so a
    // leaked or reused table would surface too. Which view the worklist runs
    // first is not visible in the output, so the emitted walker pins it below.
    const REFUSED = `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: number }
function append(values: any[], value: any): void { values.push(value); }
function attempt(what: string, run: () => void): void {
  try {
    run();
    console.log(what, "ok");
  } catch (e) {
    console.log(what, e instanceof TypeError ? "TypeError" : "other");
  }
}
const narrow: A[] = [{ a: 1, tag: "t" }];
const wide: (A | B)[] = narrow;
append(wide, { a: 2, tag: "u" });
const refusal = { hook: () => "hook", label: "x" };
const graph = { a: refusal, b: wide, z: narrow };
attempt("first", () => {
  publish(graph);
});
attempt("second", () => {
  publish(graph);
});
console.log("done");
`;
    const result = await run(REFUSED, true);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("first TypeError\nsecond TypeError\ndone\n");
    // The worklist runs the last pushed field first, so the graph's walker
    // hands the checked array walker the last push: the refusal, which comes
    // from the object's closure field, is reached after the array's slots were
    // validated and its memo allocated.
    const functions = [...(await emitLlvm(REFUSED)).matchAll(/^define [^\n]*\n[\s\S]*?^}$/gm)].map(
      (match) => match[0],
    );
    const checked = functions.find(
      (fn) => fn.includes("pub.check.head") && fn.includes("@scr_pub_arr_validated("),
    );
    expect(checked).toBeDefined();
    const checkedSym = /define internal void (@[\w.$]+)/.exec(checked!)![1];
    const graph = functions.find(
      (fn) => fn.includes("call void @scr_pub_push(") && fn.includes(checkedSym),
    );
    expect(graph).toBeDefined();
    const pushes = [
      ...graph!.matchAll(/call void @scr_pub_push\(ptr %ctx, ptr %[\w.$]+, ptr (@[\w.$]+)\)/g),
    ].map((match) => match[1]);
    expect(pushes).toHaveLength(3);
    expect(pushes.at(-1)).toBe(checkedSym);
  },
);

test.skipIf(process.platform === "win32")(
  "publishing many aliases of one big shared array costs what one publish costs",
  async () => {
    // Before the memo, every alias of the array rescanned all of its slots:
    // 4000 aliases of 50000 elements scanned 200 million slots. The program
    // times one array's publish and then the aliased publish of an equal
    // array, so the two walks are comparable on the same machine.
    const result = await run(
      `
import { publish } from "@scriptc/threads";
interface A { a: number; tag: string }
interface B { b: string }
function append(values: any[], value: any): void { values.push(value); }
function build(): A[] {
  const values: A[] = [];
  for (let i = 0; i < 50000; i++) values.push({ a: i, tag: "t" });
  const wide: (A | B)[] = values;
  append(wide, { a: -1, tag: "w" });
  return values;
}
const single: A[] = build();
let started = Date.now();
publish(single);
const one = Date.now() - started;
const shared: A[] = build();
const aliases = new Map<string, A[]>();
for (let i = 0; i < 4000; i++) aliases.set("k" + i, shared);
started = Date.now();
publish(aliases);
const aliased = Date.now() - started;
console.log(one, aliased, aliases.size);
`,
      true,
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    const [one, aliased, size] = result.stdout.toString().trim().split(" ").map(Number);
    expect(size).toBe(4000);
    expect(aliased).toBeLessThanOrEqual(one! * 4 + 250);
  },
);
