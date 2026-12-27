/* A promise key widened at one site keeps one settlement view for the same
 * source promise. The view used to live in a hidden local that the function
 * never released, so every call retained another adapter on the pending
 * promise. This builds without the sanitizer so the assertion measures the
 * program, not the sanitizer's call quarantine. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

test("a widened promise key reuses one view across calls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-promise-key-cache-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `function check(pending: Set<Promise<unknown>>, task: Promise<void>): boolean {
  return pending.has(task)
}
const pending = new Set<Promise<unknown>>()
const task = new Promise<void>(() => {})
pending.add(task)
const before = process.memoryUsage().rss
for (let i = 0; i < 600000; i++) check(pending, task)
const grown = process.memoryUsage().rss - before
console.log(check(pending, task), grown)
`,
    );
    const built = await compile(entry, {
      backend: "llvm",
      sanitize: false,
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, "main"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const run = spawnSync(built.binaryPath, [], { encoding: "utf8", timeout: 120_000 });
    expect(run.status, run.stderr).toBe(0);
    const [ok, grown] = run.stdout.trim().split(" ");
    expect(ok).toBe("true");
    expect(Number(grown)).toBeLessThan(64 * 1024 * 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 240_000);
