// @requires-wasi-runtime-pack: needs @scriptc/runtime-wasm32-wasi/runtime-pack.json.
/* Native FFI manifests on wasm32-wasi are an integration lane: the C
 * library is compiled to a wasm archive and linked into the same module, so
 * Node has no static-link surface to compare against. Each program runs
 * under node:wasi and prints the values the library computed: scalar
 * arguments, string and bytes spans whose length ABI is the target's
 * pointer width (i32 on wasm32), a call-scoped callback with its context
 * entry, and a retained callback invoked by a later call. A manifest whose
 * system_libraries ask for a name the wasm link cannot resolve is refused
 * before linking. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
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

const NATIVE_C = `
#include <stddef.h>
#include <stdint.h>

double add(double a, double b) { return a + b; }

double text_length(const uint8_t *text, size_t length) { (void)text; return (double)length; }
double text_sum(const uint8_t *text, size_t length) {
  double sum = 0;
  for (size_t i = 0; i < length; i++) sum += text[i];
  return sum;
}

double bytes_length(const uint8_t *data, size_t length) { (void)data; return (double)length; }
double bytes_sum(const uint8_t *data, size_t length) {
  double sum = 0;
  for (size_t i = 0; i < length; i++) sum += data[i];
  return sum;
}

typedef double (*map_callback)(double value, void *context);
double native_map(map_callback callback, double value, void *context) {
  return callback(value, context);
}

typedef double (*stored_callback)(double value, void *context);
static stored_callback stored;
static void *stored_context;
void set_cb(stored_callback callback, void *context) { stored = callback; stored_context = context; }
double invoke_cb(double value) { return stored ? stored(value, stored_context) : -1; }
`;

const SPANS_MAIN = `
declare function add(a: number, b: number): number;
declare function text_length(text: string): number;
declare function text_sum(text: string): number;
declare function bytes_length(data: Uint8Array): number;
declare function bytes_sum(data: Uint8Array): number;

const data = new Uint8Array([1, 2, 3, 4, 5]);
console.log("add", add(2, 3));
console.log("text_length", text_length("hello"));
console.log("text_sum", text_sum("hello"));
console.log("bytes_length", bytes_length(data));
console.log("bytes_sum", bytes_sum(data));
`;

const CALLBACK_MAIN = `
declare function nativeMap(callback: (value: number) => number, value: number): number;
const offset = 7;
console.log("map", nativeMap((value) => value + offset, 5));
`;

const RETAINED_MAIN = `
declare function setCb(callback: (value: number) => number): void;
declare function invokeCb(value: number): number;
const offset = 3;
setCb((value) => value + offset);
console.log("retained", invokeCb(10));
`;

const FUNCTIONS = [
  { name: "add", symbol: "add", params: ["f64", "f64"], returns: "f64" },
  { name: "text_length", symbol: "text_length", params: ["string"], returns: "f64" },
  { name: "text_sum", symbol: "text_sum", params: ["string"], returns: "f64" },
  { name: "bytes_length", symbol: "bytes_length", params: ["bytes"], returns: "f64" },
  { name: "bytes_sum", symbol: "bytes_sum", params: ["bytes"], returns: "f64" },
  {
    name: "nativeMap",
    symbol: "native_map",
    params: [
      {
        callback: {
          id: "map",
          params: ["f64", { context: "map" }],
          returns: "f64",
          lifetime: "call",
        },
      },
      "f64",
      { context: "map" },
    ],
    returns: "f64",
  },
  {
    name: "setCb",
    symbol: "set_cb",
    params: [
      {
        callback: {
          id: "stored",
          params: ["f64", { context: "stored" }],
          returns: "f64",
          lifetime: "retained",
        },
      },
      { context: "stored" },
    ],
    returns: "void",
  },
  { name: "invokeCb", symbol: "invoke_cb", params: ["f64"], returns: "f64" },
];

describe.skipIf(!zigOnPath() || !wasmPackInstalled())("wasm32-wasi native FFI", () => {
  let directory: string;
  let oldCc: string | undefined;
  let oldTarget: string | undefined;

  beforeAll(async () => {
    oldCc = process.env["SCRIPTC_CC"];
    oldTarget = process.env["SCRIPTC_TARGET"];
    process.env["SCRIPTC_CC"] = "zigcc";
    process.env["SCRIPTC_TARGET"] = "wasm32-wasi";
    directory = await mkdtemp(join(tmpdir(), "scriptc-ffi-wasi-"));
    const source = join(directory, "native.c");
    const object = join(directory, "native.o");
    await writeFile(source, NATIVE_C);
    execFileSync("zig", ["cc", "-target", "wasm32-wasi", "-O2", "-c", source, "-o", object]);
    execFileSync("zig", ["ar", "rcs", join(directory, "libnative.a"), object]);
  });

  afterAll(() => {
    if (oldCc === undefined) delete process.env["SCRIPTC_CC"];
    else process.env["SCRIPTC_CC"] = oldCc;
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
  });

  async function run(name: string, source: string, manifest: object): Promise<string> {
    const entry = join(directory, `${name}.ts`);
    const manifestPath = join(directory, `${name}.json`);
    await writeFile(entry, source);
    await writeFile(manifestPath, JSON.stringify(manifest));
    const outDir = join(directory, "out");
    const outPath = join(outDir, `${name}.wasm`);
    const result = await compile(entry, { outDir, outPath, ffiProfilePath: manifestPath });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const wasm = execFileSync(
      process.execPath,
      ["--no-warnings", "--experimental-wasi-unstable-preview1", "-e", WASI_RUNNER, outPath],
      { encoding: "utf8" },
    );
    return wasm;
  }

  const manifest = () => ({
    ffi_format: 4,
    functions: FUNCTIONS,
    libraries: [join(directory, "libnative.a")],
  });

  test("scalars, strings and bytes cross the 32-bit length ABI", async () => {
    expect(await run("spans", SPANS_MAIN, manifest())).toBe(
      "add 5\ntext_length 5\ntext_sum 532\nbytes_length 5\nbytes_sum 15\n",
    );
  });

  test("a call-scoped callback receives its context entry", async () => {
    expect(await run("callback", CALLBACK_MAIN, manifest())).toBe("map 12\n");
  });

  test("a retained callback is invoked by a later FFI call", async () => {
    expect(await run("retained", RETAINED_MAIN, manifest())).toBe("retained 13\n");
  });

  test("a system library in the manifest is refused on wasm32-wasi", async () => {
    const entry = join(directory, "system.ts");
    await writeFile(entry, SPANS_MAIN);
    const manifestPath = join(directory, "system.json");
    await writeFile(manifestPath, JSON.stringify({ ...manifest(), system_libraries: ["m"] }));
    const result = await compile(entry, {
      outDir: join(directory, "out"),
      outPath: join(directory, "out", "system.wasm"),
      ffiProfilePath: manifestPath,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics[0]?.code).toBe("SC3002");
      expect(result.diagnostics[0]?.message).toContain("system libraries or frameworks");
    }
  });
});
