/* fs/promises writeFile snapshots a byte payload before allocating the
 * operation's promise: an async_hooks init callback can transfer the source
 * view during that allocation, and the worker must not read freed storage. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

test("writeFile copies its payload before the async_hooks init can move it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-fsp-wuaf-"));
  const source = join(dir, "main.ts");
  writeFileSync(
    source,
    `
import { createHook } from "node:async_hooks";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Select the mutable-buffer/object-model runtime so the hook can move a view.
const trigger = new ArrayBuffer(8, { maxByteLength: 16 });
trigger.resize(8);

let victim: Uint8Array | null = null;
createHook({
  init() {
    if (victim) {
      const moving: any = victim.buffer;
      victim = null;
      moving.transfer();
    }
  },
}).enable();

async function main(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-fsp-wuaf-run-"));
  const path = join(dir, "x.bin");
  victim = new Uint8Array([1, 2, 3, 4]);
  await writeFile(path, victim);
  const back = await readFile(path);
  console.log(\`len:\${back.length} first:\${back[0]} last:\${back[back.length - 1]}\`);
  await rm(path);
  await rm(dir, { recursive: true });
}
void main();
`,
  );
  const result = await compile(source, {
    outPath: join(dir, "program"),
    outDir: dir,
    backend: "llvm",
    sanitize: true,
  });
  if (!result.ok) {
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  }
  const run = spawnSync(result.binaryPath, [], { encoding: "utf8", timeout: 120_000 });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(run.stdout).toBe("len:4 first:1 last:4\n");
});
