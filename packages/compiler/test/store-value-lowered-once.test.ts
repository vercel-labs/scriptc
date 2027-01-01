/* A store into a class instance whose value may hold an absence evaluates the
 * receiver and then the right-hand side, and the right-hand side lowers once
 * even when it is spelled with parentheses or a `satisfies` expression. Those
 * wrappers are erased before `lowerExpr` sees the node, so the destination-
 * directed path (`lowerExprExpecting`) has to answer a node an enclosing
 * construct already evaluated with the value it holds; lowering it again would
 * run its side effects twice. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrModule } from "../src/ir/ir.js";

async function compileToIr(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-store-value-once-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function bodyOf(module: IrModule, name: string): unknown {
  const fn = module.functions.find((candidate) => candidate.name === name);
  expect(fn, `no function ${name}`).toBeDefined();
  return fn!.body;
}

/** How many times `body` calls `callee`. */
function callCount(body: unknown, callee: string): number {
  let seen = 0;
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown> & { kind?: string };
    if (node.kind === "call" && node["callee"] === callee) seen += 1;
    for (const key of Object.keys(node)) walk(node[key]);
  };
  walk(body);
  return seen;
}

const PRELUDE = `
class Panel {
  value = "initial";
  set text(next: string) {
    this.value = next;
  }
}
const panels: Panel[] = [new Panel()];
function note(): string {
  console.log("note");
  return "next";
}
`;

test("a satisfied right-hand side lowers once", async () => {
  const body = bodyOf(
    await compileToIr(`${PRELUDE}
function write(index: number): void {
  (panels[index] as { text: string })["text"] = (note() satisfies string);
}
write(0);
`),
    "write",
  );
  expect(callCount(body, "note")).toBe(1);
});

test("a conditional right-hand side lowers each branch once", async () => {
  const body = bodyOf(
    await compileToIr(`${PRELUDE}
function noteOther(): string {
  console.log("other");
  return "other";
}
function write(index: number, pick: boolean): void {
  (panels[index] as { text: string })["text"] = pick ? note() : (noteOther());
}
write(0, true);
`),
    "write",
  );
  expect(callCount(body, "note")).toBe(1);
  expect(callCount(body, "noteOther")).toBe(1);
});

test("nested optional FileHandle closings lower in bounded work", async () => {
  // Each level nests the previous call in an argument and repeats a
  // parenthesized comma receiver, which an enclosing construct has already
  // evaluated. A lowering that runs the receiver again doubles the work at
  // every level, so this depth would never finish; the saved-receiver lookup
  // answers each repeated node with its held value.
  const depth = 20;
  let expression = "(handle as FileHandle | null)";
  for (let i = 0; i < depth; i++)
    expression = `((${expression}), (handle as FileHandle | null))?.close()`;
  const source = `import type { FileHandle } from "node:fs/promises";
function closeNested(handle: FileHandle | null): unknown {
  return ${expression};
}
closeNested(null);
`;
  const started = performance.now();
  const module = await compileToIr(source);
  const elapsed = performance.now() - started;
  expect(module.functions.some((fn) => fn.name === "closeNested")).toBe(true);
  // A loose bound: a blow-up turns into minutes, the fixed lowering is fast.
  expect(elapsed).toBeLessThan(60_000);
}, 120_000);
