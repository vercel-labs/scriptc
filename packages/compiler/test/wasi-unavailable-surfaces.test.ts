import { mkdtemp, rm, writeFile } from "node:fs/promises";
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

test("a wasm32-wasi build refuses fsPromises.watch", async () => {
  const diagnostics = await wasiDiagnostics(`
    import { watch } from "node:fs/promises";
    for await (const event of watch(".")) console.log(event.filename);
  `);
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatch(/^SC3002: .*filesystem watching/);
});
