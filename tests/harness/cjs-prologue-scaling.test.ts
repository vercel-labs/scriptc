/* Compiling a generated CommonJS module stays linear in its top-level
 * statements: the prologue walk classifies each statement and each file-level
 * export fact once, instead of rescanning every statement from every prefix
 * position. Four times the statements should cost about four times the
 * lowering work. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/** The lowering phase's milliseconds for a module of `pairs` interleaved
 * `var` declarations and export assignments. */
async function lowerMs(dir: string, pairs: number): Promise<number> {
  const entry = join(dir, `mega-${pairs}.cjs`);
  let source = "";
  for (let i = 0; i < pairs; i++)
    source += `var v${i} = ${i};\nexports.f${i} = function f${i}() { return v${i}; };\n`;
  writeFileSync(entry, source);
  const { stderr } = await execFileAsync(
    process.execPath,
    [cli, "build", entry, "--emit=ir", "--node-islands=off", "-o", join(dir, `mega-${pairs}.json`)],
    {
      env: { ...process.env, SCRIPTC_TIMING: "1", SCRIPTC_NO_CACHE: "1" },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  for (const line of stderr.split("\n")) {
    if (!line.startsWith("scriptc timing ")) continue;
    const timing = JSON.parse(line.slice("scriptc timing ".length)) as {
      phase: string;
      phase_ms: number;
    };
    if (timing.phase === "lower") return timing.phase_ms;
  }
  throw new Error(`no lowering timing in the build output:\n${stderr}`);
}

test.skipIf(sanitize)(
  "CommonJS prologue analysis stays linear in the number of top-level statements",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-cjs-prologue-"));
    try {
      const small = await lowerMs(dir, 1000);
      const large = await lowerMs(dir, 4000);
      // Four times the statements. A pass that rescans the file from every
      // prefix position grows about 9x at these sizes; one pass stays near 4x
      // with the fixed part.
      expect(large).toBeLessThan(small * 6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  180_000,
);
