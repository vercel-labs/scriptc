import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { compile, deserializeModule, type IrModule } from "../src/index.js";
import { emitLlvmModule, type LlvmTargetOptions } from "../src/backend/llvm/emitter.js";

const program = `
function scale(a: Float64Array, k: number): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! * k;
}
function gray(rgba: Uint8Array, out: Uint8Array): void {
  for (let i = 0; i < out.length; i++) {
    const j = i * 4;
    out[i] = (rgba[j]! * 77 + rgba[j + 1]! * 150 + rgba[j + 2]! * 29) >> 8;
  }
}
function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
const values = new Float64Array(64).map((_, i) => i * 0.5);
scale(values, 1.25);
console.log(dot(new Float32Array(8).fill(2), new Float32Array(8).fill(3)), values[3]);
`;

const wasm = { targetTriple: "wasm32-wasi", wasi: true, pointerBits: 32 } as const;
const helper = join(import.meta.dirname, "../../llvm-linux-x64-gnu/bin/scriptc-llvm-codegen");

let mod: IrModule;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-wasm-simd-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, program);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    mod = deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);

function emit(options: LlvmTargetOptions): string {
  return emitLlvmModule(mod, options);
}

test("a WASI module carries +simd128 unless the build turns it off", () => {
  const ll = emit(wasm);
  expect(ll).toMatch(/^attributes #0 = \{ sanitize_address "target-features"="\+simd128" \}$/m);
  expect(emit({ ...wasm, wasmSimd: true })).toBe(ll);
  const off = emit({ ...wasm, wasmSimd: false });
  expect(off).toMatch(/^attributes #0 = \{ sanitize_address \}$/m);
  expect(off).not.toContain("simd128");
  // Not a native feature: a native target never carries it.
  expect(emit({ targetTriple: "x86_64-unknown-linux-gnu", wasmSimd: true })).not.toContain(
    "simd128",
  );
});

test.skipIf(!existsSync(helper))(
  "a store lane plan assembles for wasm32: the i32 induction index widens to i64",
  async () => {
    // Store lane plans carry the induction index as a 64-bit lane index. On
    // wasm32 the index local is an i32, so it must widen at its load before
    // the splat; an i32 operand in an <N x i64> expression is invalid IR.
    const previous = process.env["SCRIPTC_LANES_PLAN"];
    process.env["SCRIPTC_LANES_PLAN"] = "store";
    try {
      const ll = emit(wasm);
      expect(ll).toContain("lane.b");
      expect(ll).toMatch(/sext i32 %t\d+ to i64/);
      expect(ll).toContain("simd128");
      const dir = await mkdtemp(join(tmpdir(), "scriptc-wasm-lanes-asm-"));
      try {
        const input = join(dir, "lanes.ll");
        const output = join(dir, "lanes.s");
        writeFileSync(input, ll);
        execFileSync(helper, [
          "emit",
          "--input",
          input,
          "--output",
          output,
          "--filetype",
          "asm",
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
        expect(readFileSync(output, "utf8")).toMatch(/\b(?:v128|f64x2|f32x4|i8x16|i16x8|i32x4)\./);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    } finally {
      if (previous === undefined) delete process.env["SCRIPTC_LANES_PLAN"];
      else process.env["SCRIPTC_LANES_PLAN"] = previous;
    }
  },
  120_000,
);

test.skipIf(!existsSync(helper))(
  "the WebAssembly assembly uses v128 with the feature and none without it",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-wasm-simd-asm-"));
    try {
      const assemble = (name: string, ll: string): string => {
        const input = join(dir, `${name}.ll`);
        const output = join(dir, `${name}.s`);
        writeFileSync(input, ll);
        execFileSync(helper, [
          "emit",
          "--input",
          input,
          "--output",
          output,
          "--filetype",
          "asm",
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
        return readFileSync(output, "utf8");
      };
      const simd = assemble("simd", emit(wasm));
      const plain = assemble("plain", emit({ ...wasm, wasmSimd: false }));
      expect(simd).toMatch(/\b(?:v128|f64x2|f32x4|i8x16|i16x8|i32x4)\./);
      expect(plain).not.toMatch(/\b(?:v128|f64x2|f32x4|i8x16|i16x8|i32x4)\./);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  120_000,
);
