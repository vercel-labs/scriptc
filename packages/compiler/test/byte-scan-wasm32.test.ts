import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule, type LlvmTargetOptions } from "../src/backend/llvm/emitter.js";

/* Byte scans on a 32-bit target: the view's element count is an i32 there,
 * and the chunk cap is 64-bit math, so the count must widen at its load.
 * The LLVM assembler is the check: an i32 operand in @llvm.smin.i64 is
 * invalid IR. */

const helper = join(import.meta.dirname, "../../llvm-linux-x64-gnu/bin/scriptc-llvm-codegen");
const repoRoot = join(import.meta.dirname, "../../..");
const wasm = {
  targetTriple: "wasm32-unknown-wasi",
  wasi: true,
  pointerBits: 32 as const,
} satisfies LlvmTargetOptions;

/** Compiles `source` and returns its LLVM with the WASI target options. */
async function wasmLlvm(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-scan32-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), wasm);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Runs the LLVM assembler for wasm32 over `ll`, throwing on invalid IR. */
function assembleForWasm(ll: string): void {
  const dir = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  try {
    const input = join(dir, "program.ll");
    const output = join(dir, "program.o");
    writeFileSync(input, ll);
    execFileSync(helper, [
      "emit",
      "--input",
      input,
      "--output",
      output,
      "--filetype",
      "obj",
      "--target",
      "wasm32-unknown-wasi",
      "--opt-level",
      "2",
      "--relocation-model",
      "pic",
      "--diagnostic-format",
      "json",
      "--source-path",
      "main.ts",
    ]);
    expect(existsSync(output)).toBe(true);
  } finally {
    execFileSync("rm", ["-rf", dir]);
  }
}

const START_COUNTER = `
function countZeros(b: Uint8Array, start: number): number {
  let count = 0;
  for (let i = start; i < b.length; i++) {
    const v = b[i]!;
    if (v === 0) count++;
  }
  return count;
}
function findZero(b: Uint8Array, start: number): number {
  for (let i = start; i <= b.length; i++) {
    const v = b[i]!;
    if (v === 0) return i;
  }
  return -1;
}
const b = new Uint8Array(64);
console.log(countZeros(b, 3), findZero(b, 2));
`;

test.skipIf(!existsSync(helper))(
  "a counted byte scan with a runtime start is well typed at 32 bits",
  async () => {
    const ll = await wasmLlvm(START_COUNTER);
    expect(ll).toContain("llvm.smin.i64");
    // The header count widens before the cap.
    expect(ll).toMatch(/sext i32 %[A-Za-z0-9_.]+ to i64/);
    assembleForWasm(ll);
  },
  120_000,
);

test.skipIf(!existsSync(helper))(
  "the byte-scan corpus programs are well typed at 32 bits",
  async () => {
    for (const name of ["byte-scan-chunked-loops.ts", "byte-scan-inclusive-bounds.ts"]) {
      const source = readFileSync(join(repoRoot, "tests/corpus", name), "utf8");
      assembleForWasm(await wasmLlvm(source));
    }
  },
  240_000,
);
