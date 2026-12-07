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
  readdirSync,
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

/** Runs the gate on one entry, collecting its output. */
function runGate(
  entry: string,
  out: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const proc = spawn(
      process.execPath,
      [script, "--entry", entry, "--out", out, "--shards", "2", "--jobs", "1"],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => (stdout += chunk));
    proc.stderr.on("data", (chunk) => (stderr += chunk));
    proc.on("close", (code) => done({ code, stdout, stderr }));
  });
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
    // run: a gate that opens it unlinks and reopens it, so plant it again at
    // once; the fixed gate never touches the path.
    const timer = setInterval(() => {
      try {
        if (!existsSync(planted)) symlinkSync(victim, planted);
      } catch {
        // Another tick or the gate won this instant; the next tick retries.
      }
    }, 1);
    // The IR files are removed when the texts match, so watch the run's
    // private directory for one: the gate must really have compiled, not
    // exited 0 without a compiler write. A 3000-function entry leaves about
    // a second and a half between the first write and the cleanup.
    let wroteIr = false;
    const watcher = setInterval(() => {
      try {
        for (const name of readdirSync(out)) {
          if (!name.startsWith("scriptc-sharded-")) continue;
          try {
            if (readdirSync(join(out, name)).some((file) => file.endsWith(".ir.json"))) {
              wroteIr = true;
              return;
            }
          } catch {
            // The run directory vanished or is not ours; retry next tick.
          }
        }
      } catch {
        // The out directory is being written; retry next tick.
      }
    }, 5);
    const { code, stdout, stderr } = await runGate(entry, out);
    try {
      expect(code, stderr).toBe(0);
    } finally {
      clearInterval(timer);
      clearInterval(watcher);
    }
    expect(wroteIr).toBe(true);
    expect(readFileSync(victim, "utf8")).toBe("secret\n");
    expect(lstatSync(planted).isSymbolicLink()).toBe(true);

    // The run's results live in a private directory inside --out, and they
    // record that both modes built.
    const match = /^results: (.+)$/m.exec(stdout);
    expect(match, stdout).not.toBeNull();
    const resultsPath = match![1]!;
    expect(existsSync(resultsPath)).toBe(true);
    const dir = statSync(join(resultsPath, ".."));
    expect(dir.isDirectory()).toBe(true);
    expect(resultsPath.startsWith(out + sep)).toBe(true);
    expect(join(resultsPath, "..")).not.toBe(out);
    expect(dir.mode & 0o777).toBe(0o700);
    const report = JSON.parse(readFileSync(resultsPath, "utf8")) as {
      entry: string;
      plain: boolean;
      shards: Record<string, boolean>;
      same: boolean;
      stats: Record<string, { units: number } | null>;
      error: string | undefined;
    }[];
    expect(report).toHaveLength(1);
    expect(report[0]!.entry).toBe(entry);
    expect(report[0]!.plain).toBe(true);
    expect(report[0]!.shards["2"]).toBe(true);
    expect(report[0]!.same).toBe(true);
    expect(report[0]!.stats["2"]?.units ?? 0).toBeGreaterThan(0);
    rmSync(root, { recursive: true, force: true });
  },
  180_000,
);

test.skipIf(process.platform === "win32")(
  "a program that fails to compile in every mode fails the gate",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-sharded-failed-"));
    const entry = join(root, "broken.ts");
    // A type error: every compiler child refuses it, so no IR is written.
    writeFileSync(entry, 'const count: number = "three";\nconsole.log(count);\n');
    try {
      const { code, stdout, stderr } = await runGate(entry, root);
      expect(code, stdout + stderr).not.toBe(0);
      expect(stdout).toContain(`failed to build: ${entry}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  180_000,
);
