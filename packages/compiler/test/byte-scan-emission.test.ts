import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

/** The LLVM for one program's IR, or the diagnostics' text. */
async function llvmFor(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-byte-scan-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const COUNT = `
function countJsonEscape(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92 || c < 32) count++;
  }
  return count;
}
console.log(countJsonEscape("a\\"b\\\\\\\\c\\n"));
`;

const FIND = `
function findJsonEscape(s: string, start: number): number {
  for (let i = start; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 34 || c === 92 || c < 32) return i;
  }
  return -1;
}
console.log(findJsonEscape("abc\\"def", 0));
`;

const BYTES = `
function countZeros(b: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < b.length; i++) {
    const v = b[i]!;
    if (v === 0) count++;
  }
  return count;
}
console.log(countZeros(new Uint8Array([0, 1, 2, 0])));
`;

test("a byte scan counts and finds in 16-lane chunks on both copies", async () => {
  const count = await llvmFor(COUNT);
  // The inline-bytes copy scans i8 lanes and the units copy i16 lanes.
  expect(count, "count i8").toContain("@llvm.ctpop.i8");
  expect(count, "count i16").toContain("@llvm.ctpop.i16");
  expect(count, "count scan").toContain("byte.scan.head");
  const find = await llvmFor(FIND);
  expect(find, "find i8").toContain("@llvm.cttz.i8");
  expect(find, "find i16").toContain("@llvm.cttz.i16");
  // A 16-lane byte chunk has a 16-bit mask; an 8-lane unit chunk an 8-bit one.
  const bytes = await llvmFor(BYTES);
  expect(bytes, "bytes mask").toContain("@llvm.ctpop.i16");
  expect(bytes, "bytes lanes").toContain("load <16 x i8>");
});

test("an inclusive byte bound keeps its vector chunks inside the view", async () => {
  const source = `
function countZeros(b: Uint8Array): number {
  let count = 0;
  for (let i = 0; i <= b.length; i++) {
    const v = b[i]!;
    if (v === 0) count++;
  }
  return count;
}
function findZero(b: Uint8Array): number {
  for (let i = 0; i <= b.length; i++) {
    const v = b[i]!;
    if (v === 0) return i;
  }
  return -1;
}
const buffer = new Uint8Array(32);
const view = buffer.subarray(0, 31);
console.log(countZeros(view), findZero(view));
`;
  const ll = await llvmFor(source);
  // Chunks are capped at the view's element count; the scalar loop takes the
  // inclusive last index.
  expect(ll).toContain("llvm.smin.i64");
  expect(ll).toContain("@llvm.ctpop.i16");
});

test("a bound larger than the view is not scanned", async () => {
  const source = `
function countZeros(b: Uint8Array, extra: number): number {
  let count = 0;
  for (let i = 0; i < b.length + extra; i++) {
    const v = b[i]!;
    if (v === 0) count++;
  }
  return count;
}
let total = 0;
for (let extra = 0; extra < 4; extra++) total += countZeros(new Uint8Array(32), extra);
console.log(total);
`;
  const ll = await llvmFor(source);
  expect(ll).not.toContain("@llvm.ctpop");
});

test("a loop the scan cannot prove keeps its scalar body", async () => {
  const source = `
function weighted(s: string): number {
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c * 2 > 100) total++;
  }
  return total;
}
function elseBranch(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32) count++;
    else count += 2;
  }
  return count;
}
console.log(weighted("abc"), elseBranch("ab"));
`;
  const ll = await llvmFor(source);
  expect(ll).not.toContain("@llvm.ctpop");
  expect(ll).not.toContain("@llvm.cttz");
});
