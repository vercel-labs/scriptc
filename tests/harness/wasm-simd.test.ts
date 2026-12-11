// @requires-wasi-runtime-pack: needs @scriptc/runtime-wasm32-wasi/runtime-pack.json.
/* A wasm32-wasi module carries the SIMD128 target feature by default, so
 * LLVM lowers vector code to `v128` operations; `--no-wasm-simd`
 * (CompileOptions.wasmSimd === false) emits the same program without it.
 * Each build runs under node:wasi and must print what Node prints, so the
 * feature changes the instructions, never the observable behavior. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

function zigOnPath(): boolean {
  try {
    execFileSync("zig", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function wasmPackInstalled(): boolean {
  return existsSync(join(repoRoot, "packages/runtime-wasm32-wasi/runtime-pack.json"));
}

const WASI_RUNNER = [
  'const fs=require("node:fs")',
  'const {WASI}=require("node:wasi")',
  "const p=process.argv[1]",
  'const wasi=new WASI({version:"preview1",args:[p],env:{...process.env,PWD:"/",HOME:"/",TMPDIR:"/tmp"},preopens:{"/":process.cwd(),"/tmp":"/tmp"},returnOnExit:true})',
  "const mod=new WebAssembly.Module(fs.readFileSync(p))",
  "const instance=new WebAssembly.Instance(mod,wasi.getImportObject())",
  "process.exitCode=wasi.start(instance)",
].join(";");

const SOURCE = `
const samples = new Float64Array(256).map((_, i) => ((i * 7) % 17) * 0.25 - 2);
const scaled = new Float64Array(256);
for (let i = 0; i < scaled.length; i++) scaled[i] = samples[i]! * 1.5 + 0.25;
let sum = 0;
for (let i = 0; i < scaled.length; i++) sum += scaled[i]!;
console.log("sum", sum);

const rgba = new Uint8Array(1024);
for (let i = 0; i < rgba.length; i++) rgba[i] = (i * 37) & 255;
const gray = new Uint8Array(256);
for (let i = 0; i < gray.length; i++) {
  const j = i * 4;
  gray[i] = (rgba[j]! * 77 + rgba[j + 1]! * 150 + rgba[j + 2]! * 29) >> 8;
}
console.log("gray", gray[10], gray[200], gray[255]);

const text = "abc\\"def\\\\ghi\\njkl";
let escapes = 0;
for (let i = 0; i < text.length; i++) {
  const c = text.charCodeAt(i);
  if (c === 34 || c === 92 || c < 32) escapes++;
}
console.log("escapes", escapes);
`;

describe.skipIf(!zigOnPath() || !wasmPackInstalled())("wasm32-wasi SIMD128", () => {
  let directory: string;
  let entry: string;
  let oldCc: string | undefined;
  let oldTarget: string | undefined;

  beforeAll(async () => {
    oldCc = process.env["SCRIPTC_CC"];
    oldTarget = process.env["SCRIPTC_TARGET"];
    process.env["SCRIPTC_CC"] = "zigcc";
    process.env["SCRIPTC_TARGET"] = "wasm32-wasi";
    directory = await mkdtemp(join(tmpdir(), "scriptc-wasm-simd-"));
    entry = join(directory, "main.ts");
    await writeFile(entry, SOURCE);
  }, 120_000);

  afterAll(() => {
    if (oldCc === undefined) delete process.env["SCRIPTC_CC"];
    else process.env["SCRIPTC_CC"] = oldCc;
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
  });

  async function build(name: string, wasmSimd?: boolean): Promise<Uint8Array> {
    const outDir = join(directory, "out");
    const outPath = join(outDir, `${name}.wasm`);
    const result = await compile(entry, {
      outDir,
      outPath,
      ...(wasmSimd === false ? { wasmSimd: false } : {}),
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return readFile(outPath);
  }

  function runWasm(path: string): string {
    return execFileSync(
      process.execPath,
      ["--no-warnings", "--experimental-wasi-unstable-preview1", "-e", WASI_RUNNER, path],
      { encoding: "utf8" },
    );
  }

  test("typed-array maps and byte scans match Node with and without SIMD128", async () => {
    const oracle = execFileSync(process.execPath, ["--no-warnings", entry], {
      encoding: "utf8",
    });
    const simd = join(directory, "out", "simd.wasm");
    const plain = join(directory, "out", "plain.wasm");
    await writeFile(simd, await build("simd"));
    await writeFile(plain, await build("plain", false));
    expect(runWasm(simd)).toBe(oracle);
    expect(runWasm(plain)).toBe(oracle);
    // The feature changes the emitted instructions.
    expect((await readFile(simd)).equals(await readFile(plain))).toBe(false);
  }, 240_000);
});
