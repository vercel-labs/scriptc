/* Classifying JSON.stringify's array replacers stays linear in the number of
 * replacers. Each distinct replacer binding asked whether its binding is
 * ever assigned; the first version answered by walking every source file per
 * binding, so N replacer bindings paid N walks of the whole program (the
 * reported DoS). One walk now collects every written binding, and each
 * replacer is a set lookup. This test bounds how the lowering time grows
 * between three generated sizes; behavior of replacers is pinned by the
 * corpus. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
// Sanitized builds compile the runtime with each uncached build, which
// dwarfs the frontend; the growth this test bounds is the same in every lane.
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/** `n` distinct array-replacer bindings, each used by its own
 * JSON.stringify call, in functions of 50 replacers (a single module body
 * that long trips the control-flow-analysis size limit), plus the value the
 * program prints. */
function program(n: number): { source: string; expected: string } {
  const groupSize = 50;
  const lines = [`const record = { a: 1, b: 2, c: 3, d: 4 };`, `let grand = 0;`];
  const groups: number[] = [];
  for (let start = 0; start < n; start += groupSize) {
    const group = start / groupSize;
    groups.push(group);
    lines.push(`function group${group}(): number {`, `  let total = 0;`);
    for (let i = start; i < Math.min(n, start + groupSize); i++) {
      const keys = i % 2 === 0 ? `["a", "b"]` : `["c", "d"]`;
      lines.push(`  const keys${i} = ${keys};`);
      lines.push(`  total += JSON.stringify(record, keys${i}).length;`);
    }
    lines.push(`  return total;`, `}`);
  }
  for (const group of groups) lines.push(`grand += group${group}();`);
  lines.push(`console.log(grand);`);
  const perCall = `{"a":1,"b":2}`.length; // both key lists select two fields
  return { source: lines.join("\n") + "\n", expected: `${n * perCall}\n` };
}

/** The lowering phase's milliseconds (SCRIPTC_TIMING): the replacer
 * classification runs there, without process start, the LTO cache check,
 * LLVM emission, native code generation or the link. */
async function lowerTime(dir: string, n: number): Promise<number> {
  const { source, expected } = program(n);
  const entry = join(dir, `replacers${n}.ts`);
  const binary = join(dir, `replacers${n}`);
  writeFileSync(entry, source);
  const { stderr } = await execFileAsync(
    process.execPath,
    [join(repoRoot, "packages/cli/dist/main.js"), "build", entry, "-o", binary],
    {
      env: { ...process.env, SCRIPTC_TIMING: "1", SCRIPTC_NO_CACHE: "1" },
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const phases = new Map<string, number>();
  for (const line of stderr.split("\n")) {
    if (!line.startsWith("scriptc timing ")) continue;
    const { phase, phase_ms } = JSON.parse(line.slice("scriptc timing ".length)) as {
      phase: string;
      phase_ms: number;
    };
    phases.set(phase, phase_ms);
  }
  const lowering = phases.get("lower");
  if (lowering === undefined) throw new Error(stderr);
  const run = await execFileAsync(binary, [], { encoding: "utf8" });
  expect(run.stdout).toBe(expected);
  return lowering;
}

test.skipIf(sanitize)(
  "array-replacer classification is linear in the number of replacers",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-replacer-scaling-"));
    try {
      const small = await lowerTime(dir, 500);
      const middle = await lowerTime(dir, 2000);
      const large = await lowerTime(dir, 4000);
      // Eight times the replacers. The one walk measured 1.1/3.0/5.1 s of
      // lowering here; the per-binding walk measured 1.2/8.0/18.7 s (15x
      // for 8x the bindings, and every doubling beyond adds 4x), which this
      // bound separates from linear growth with room for machine noise.
      expect(
        large / small,
        `500: ${small.toFixed(0)} ms, 2000: ${middle.toFixed(0)} ms, 4000: ${large.toFixed(0)} ms`,
      ).toBeLessThan(10);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  300_000,
);
