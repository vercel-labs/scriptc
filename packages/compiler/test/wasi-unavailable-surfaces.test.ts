import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

/** The diagnostics a wasm32-wasi build of `source` reports. */
async function wasiDiagnostics(source: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-wasi-surface-"));
  const oldTarget = process.env["SCRIPTC_TARGET"];
  try {
    process.env["SCRIPTC_TARGET"] = "wasm32-wasi";
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    if (result.ok) throw new Error("the wasm32-wasi build compiled");
    return result.diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`);
  } finally {
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
    await rm(dir, { recursive: true, force: true });
  }
}

test("a wasm32-wasi build refuses the WebSocket client", async () => {
  const diagnostics = await wasiDiagnostics(`
    const socket = new WebSocket("ws://example.com");
    console.log(socket.readyState);
  `);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatch(/^SC3002: .*network sockets/);
});

test("a wasm32-wasi build refuses WebAssembly's stack switching", async () => {
  const diagnostics = await wasiDiagnostics(`
    const suspending = new WebAssembly.Suspending(() => Promise.resolve(1));
    const promising = WebAssembly.promising(() => 1);
    const value = WebAssembly.promising;
    console.log(suspending, promising, value);
  `);
  expect(diagnostics.length).toBeGreaterThan(0);
  for (const diagnostic of diagnostics) expect(diagnostic).toMatch(/^SC3002: .*WebAssembly API/);
});

test("a wasm32-wasi build refuses fsPromises.watch", async () => {
  const diagnostics = await wasiDiagnostics(`
    import { watch } from "node:fs/promises";
    for await (const event of watch(".")) console.log(event.filename);
  `);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatch(/^SC3002: .*filesystem watching/);
});

test("a wasm32-wasi build accepts an FFI manifest and uses 32-bit span lengths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-wasi-ffi-"));
  const oldTarget = process.env["SCRIPTC_TARGET"];
  try {
    process.env["SCRIPTC_TARGET"] = "wasm32-wasi";
    const entry = join(dir, "main.ts");
    const archive = join(dir, "libnative.a");
    const manifest = join(dir, "ffi.json");
    await writeFile(archive, "");
    await writeFile(
      entry,
      `declare function text_length(text: string): number;
declare function bytes_sum(data: Uint8Array): number;
console.log(text_length("hello"), bytes_sum(new Uint8Array(3)));
`,
    );
    await writeFile(
      manifest,
      JSON.stringify({
        ffi_format: 1,
        functions: [
          { name: "text_length", symbol: "text_length", params: ["string"], returns: "f64" },
          { name: "bytes_sum", symbol: "bytes_sum", params: ["bytes"], returns: "f64" },
        ],
        libraries: [archive],
      }),
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ll"),
      outputKind: "llvm",
      ffiProfilePath: manifest,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const llvm = await readFile(result.artifact.path, "utf8");
    expect(llvm).toMatch(/declare double @text_length\(ptr, i32\)/);
    expect(llvm).toMatch(/declare double @bytes_sum\(ptr, i32\)/);
  } finally {
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a wasm32-wasi build refuses FFI system libraries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-wasi-ffi-sys-"));
  const oldTarget = process.env["SCRIPTC_TARGET"];
  try {
    process.env["SCRIPTC_TARGET"] = "wasm32-wasi";
    const entry = join(dir, "main.ts");
    const archive = join(dir, "libnative.a");
    const manifest = join(dir, "ffi.json");
    await writeFile(archive, "");
    await writeFile(entry, `declare function f(x: number): number;\nconsole.log(f(1));\n`);
    await writeFile(
      manifest,
      JSON.stringify({
        ffi_format: 1,
        functions: [{ name: "f", symbol: "f", params: ["f64"], returns: "f64" }],
        libraries: [archive],
        system_libraries: ["m"],
      }),
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
      ffiProfilePath: manifest,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics[0]?.code).toBe("SC3002");
      expect(result.diagnostics[0]?.message).toContain("system libraries or frameworks");
    }
  } finally {
    if (oldTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = oldTarget;
    await rm(dir, { recursive: true, force: true });
  }
});
