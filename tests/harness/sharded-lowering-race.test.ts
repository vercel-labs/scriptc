/* The sharded lowering gate writes IR files that the compiler opens with a
 * truncating write. When --out names a shared or pre-created directory, a
 * local user could replace one of those predictable paths with a symlink
 * while a compile runs and have the compiler write through it. The gate now
 * keeps every compiler-written path in a private mkdtemp directory inside
 * --out, so the shared directory has no path the run ever opens. This test
 * races the old predictable path: the planted symlink must stay untouched
 * and the victim file must keep its contents. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { expect, test } from "vitest";

const repoRoot = join(import.meta.dirname, "../..");
const script = join(repoRoot, "scripts/sharded-lowering.mjs");

/** The IR path the gate used to write directly into --out. */
function oldIrPath(out: string, entry: string): string {
  const name = `${entry
    .replace(/[\\/]+/g, "__")
    .replace(
      /[^A-Za-z0-9._-]/g,
      "_",
    )}-${createHash("sha256").update(entry).digest("hex").slice(0, 12)}`;
  return join(out, `${name}.plain.ir.json`);
}

test.skipIf(process.platform === "win32")(
  "a symlink planted in a shared --out is never opened",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-sharded-race-"));
    const out = join(root, "out");
    mkdirSync(out, { recursive: true, mode: 0o777 });
    const entry = join(root, "entry.ts");
    // Enough functions that the compile leaves a wide window for the race.
    let source = "";
    for (let i = 0; i < 3000; i++)
      source += `function f${i}(a: number): number { return a + ${i}; }\n`;
    source += "console.log(f0(1) + f2999(2));\n";
    writeFileSync(entry, source);
    const victim = join(root, "victim.txt");
    writeFileSync(victim, "secret\n");
    const planted = oldIrPath(out, entry);

    // Keep the old predictable path a symlink to the victim for the whole
    // run: the gate unlinks it before spawning, so plant it again at once.
    const timer = setInterval(() => {
      try {
        if (!existsSync(planted)) symlinkSync(victim, planted);
      } catch {
        // Another tick or the gate won this instant; the next tick retries.
      }
    }, 1);
    let stdout = "";
    let stderr = "";
    try {
      const proc = spawn(
        process.execPath,
        [script, "--entry", entry, "--out", out, "--shards", "2", "--jobs", "1"],
        { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
      );
      proc.stdout.on("data", (chunk) => (stdout += chunk));
      proc.stderr.on("data", (chunk) => (stderr += chunk));
      const code = await new Promise<number | null>((done) => proc.on("close", done));
      expect(code, stderr).toBe(0);
    } finally {
      clearInterval(timer);
    }
    expect(readFileSync(victim, "utf8")).toBe("secret\n");
    expect(lstatSync(planted).isSymbolicLink()).toBe(true);

    // The run's results live in a private directory inside --out.
    const match = /^results: (.+)$/m.exec(stdout);
    expect(match, stdout).not.toBeNull();
    const results = match![1]!;
    expect(existsSync(results)).toBe(true);
    const runDir = join(results, "..");
    const dir = statSync(join(results, ".."));
    expect(dir.isDirectory()).toBe(true);
    expect(results.startsWith(out + sep)).toBe(true);
    expect(runDir).not.toBe(out);
    expect(dir.mode & 0o777).toBe(0o700);
    rmSync(root, { recursive: true, force: true });
  },
  180_000,
);
