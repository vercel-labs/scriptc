import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function build(source: string) {
  const outDir = await mkdtemp(join(tmpdir(), "scriptc-logical-mixed-"));
  directories.push(outDir);
  const entry = join(outDir, "main.ts");
  await writeFile(entry, source);
  const outPath = join(outDir, "program.ll");
  return { outPath, result: await compile(entry, { entry, outDir, outPath, outputKind: "llvm" }) };
}

async function emit(source: string): Promise<string> {
  const { outPath, result } = await build(source);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return readFile(outPath, "utf8");
}

// The trap for a value its destination union cannot hold, naming the value.
const stranded = "is not representable in the target union";

test("a truthy or falsy left operand decides a mixed pair", async () => {
  const llvm = await emit(`
const t = true;
const f = false;
const one = 1;
const zero = 0;
const text = "x";
const blank = "";
const nan = NaN;
const nothing = null;
const missing = undefined;
const xs = ["a"];
console.log(t && "y", f && "y", one && "y", zero && "y", text && "y", blank && "y", nan && "y");
console.log(t || "y", f || "y", one || "y", zero || "y", text || "y", blank || "y", nan || "y");
console.log(nothing || "y", missing || "y", one && 3, zero || 3, text && 3, blank || 3);
console.log(t && xs.map((x) => x.toUpperCase()), zero || xs.map((x) => x.toUpperCase()));
`);
  expect(llvm).not.toContain(stranded);
});

test("the answered operand keeps the checker's declared type", async () => {
  await emit(`
const one = 1;
const zero = 0;
const text = "x";
const blank = "";
function andAnswer(): string {
  return one && "y";
}
function orAnswer(): string {
  return blank || "y";
}
function truthyLeft(): number {
  return one || 5;
}
function falsyLeft(): number {
  return zero || 5;
}
console.log(andAnswer(), orAnswer(), truthyLeft(), falsyLeft(), text || "y");
`);
});

test("a decided left operand with a union right is not stored in a union it cannot enter", async () => {
  // Before, the union lift converted the number left into the `"a" | { k }`
  // union and trapped at run time; the pair answers the right operand.
  const llvm = await emit(`
const one = 1;
const rec: { k: number } = { k: 1 };
const r = one && (Math.random() > 2 ? "a" : rec);
const q = one || (Math.random() > 2 ? "a" : rec);
console.log(r, q);
`);
  expect(llvm).not.toContain(stranded);
});

test("a runtime-optional read keeps its fallback reachable", async () => {
  // The read is declared present, so its truthiness is not a static fact:
  // the absent-aware lowering must stay in charge rather than answer the
  // right operand. The corpus program pins the values against Node.
  await emit(`
const xs = ["a", "b"];
const at = xs[3];
console.log(at && "present", xs[3] || "fallback", xs[3] ?? "nullish");
`);
});
