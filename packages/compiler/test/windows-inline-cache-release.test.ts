import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

/** A worker program with a dynamic-tier property read: MessageChannel makes
 * the executable allocate one inline-cache table per source file on the
 * heap, behind a thread_local pointer. */
const source = `
import { MessageChannel } from "node:worker_threads";
function collect(objs: any[]): number {
  return objs[0].a + objs[1].b;
}
const c = new MessageChannel();
console.log("ok", typeof collect, typeof c);
`;

async function emitWindows(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-windows-ic-"));
  try {
    const entry = join(dir, "main.ts");
    const output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return emitLlvmModule(deserializeModule(await readFile(output, "utf8")), {
      targetTriple: "x86_64-pc-windows-msvc",
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a Windows worker frees its per-file inline-cache tables when the thread exits", async () => {
  const llvm = await emitWindows();
  // The tables are allocated per context thread; Windows has no pthread key
  // destructor, so the worker's exit path must free the thread's list.
  expect(llvm).toMatch(/@sc_ic_head = internal thread_local global ptr null/);
  expect(llvm).toMatch(/define internal void @sc_ic_release_thread\(\)/);
  const worker = /^define [^\n]*@sc_worker_entry\([^]*?^}/m.exec(llvm)?.[0] ?? "";
  expect(worker).toMatch(/call void @sc_ic_release_thread\(\)/);
  // Windows keeps no pthread registration; the release above replaces it.
  expect(llvm).not.toMatch(/@pthread_key_create/);
});
