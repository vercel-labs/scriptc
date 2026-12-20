import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import { emitLlvmModule } from "./emitter.js";

/** Compile `source` and emit its LLVM module for a 64-bit target. */
async function llvmFor(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-wasm-suspending-reader-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((item) => `${item.code}: ${item.message}`).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), {
      pointerBits: 64,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a Suspending constructor read as a value registers the class-thenable reader", async () => {
  // Built from the constructor value there is no call site to carry a reader,
  // so the program registers one once at startup: the promise an import
  // returns must still adopt a class instance's inherited `then`.
  const ir = await llvmFor(`
class Rejecting {
  then(_resolve: (value: number) => void, reject: (reason: Error) => void): void {
    reject(new Error("rejected then"));
  }
}
const Suspending = WebAssembly.Suspending;
const wrapped: unknown = new Suspending((): Rejecting => new Rejecting());
console.log(wrapped);
`);
  expect(ir).toContain("@scr_wasm_set_suspending_reader");
});

test("a Suspending read through a stored namespace still registers the reader", async () => {
  // The namespace in a local makes the member read a dynamic one, so the
  // lowering cannot recognize the constructor at the site: the registration
  // belongs to the program's two facts (it uses WebAssembly, and its classes
  // can define `then`), not to a spelling.
  const ir = await llvmFor(`
class Rejecting {
  then(_resolve: (value: number) => void, reject: (reason: Error) => void): void {
    reject(new Error("rejected then"));
  }
}
const namespace = WebAssembly;
const Suspending = namespace.Suspending;
const wrapped: unknown = new Suspending((): Rejecting => new Rejecting());
console.log(wrapped);
`);
  expect(ir).toContain("@scr_wasm_set_suspending_reader");
});

test("a Suspending read as a value registers once per thread, the worker's startup included", async () => {
  // The reader lives in the running thread's slot, so a Worker that builds a
  // wrapper from the constructor value needs the registration its own startup
  // runs: one call for the main thread's program prologue and one for the
  // worker branch, which is all a thread that skipped it gets.
  const ir = await llvmFor(`
import { Worker } from "node:worker_threads";
class Rejecting {
  then(_resolve: (value: number) => void, reject: (reason: Error) => void): void {
    reject(new Error("rejected then"));
  }
}
const Suspending = WebAssembly.Suspending;
const wrapped: unknown = new Suspending((): Rejecting => new Rejecting());
console.log(wrapped);
new Worker(new URL(import.meta.url));
`);
  expect(ir.match(/call void @scr_wasm_set_suspending_reader/g)?.length).toBe(2);
});

test("a direct new WebAssembly.Suspending call carries its own reader", async () => {
  // The call site passes the reader itself, so nothing is registered at
  // startup and programs that never read the constructor as a value keep
  // their emitted code.
  const ir = await llvmFor(`
const wrapped: unknown = new WebAssembly.Suspending((): Promise<number> => Promise.resolve(1));
console.log(wrapped);
`);
  expect(ir).not.toContain("@scr_wasm_set_suspending_reader");
});
