/* A JavaScript generator whose body yields or returns a widened value is
 * driven by for...of like Node, and the reads that cannot be typed are
 * refused by name instead of trapping on the wrong value.
 *
 * `take({ first })` lacks a declared property, so the generator yields and
 * returns whatever Node's body produces (undefined), not the declared
 * string. A for...of consumer reads those values as they are; the first
 * step of a fresh generator (`gen().next()`) is typed from the widened
 * body; but a binding driven step by step, and a spread, reach the
 * IteratorResult through the declared channels, where the widened value
 * would be converted back to a string and throw. Those two shapes are
 * refused by name and the program says which site did not compile. */
import { execFile } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const windows = process.platform === "win32";

const scratch: string[] = [];

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

const HEADER = `// @ts-check
/** @param {{ first: string, second: string }} candidate */
function readMissingTwo(candidate) { return candidate.second }
function* gen() { yield readMissingTwo({ first: "g" }); return readMissingTwo({ first: "r" }) }
function* plain() { yield readMissingTwo({ first: "g" }) }
`;

/** Builds and runs a program in a fresh directory; its build and run. */
async function buildAndRun(
  source: string,
): Promise<{ build: number; run: number; out: string; err: string }> {
  const directory = realpathSync(mkdtempSync(join(windows ? tmpdir() : "/tmp", "scriptc-gen-")));
  scratch.push(directory);
  writeFileSync(join(directory, "main.mjs"), source);
  const out = join(directory, "app");
  const scriptc = (extra: string[]) =>
    execFileAsync(process.execPath, [cli, "build", "main.mjs", "-o", out, ...extra], {
      cwd: directory,
      env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
      maxBuffer: 1 << 24,
    }).then(
      (r) => ({ code: 0, stderr: r.stderr }),
      (error: { code?: number; stderr?: string }) => ({
        code: error.code ?? -1,
        stderr: error.stderr ?? "",
      }),
    );
  const built = await scriptc([]);
  if (built.code !== 0) return { build: built.code, run: -1, out: "", err: built.stderr };
  const ran = await execFileAsync(out, [], { maxBuffer: 1 << 24 }).then(
    (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
    (error: { code?: number; stdout?: string; stderr?: string }) => ({
      code: error.code ?? -1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    }),
  );
  return { build: 0, run: ran.code, out: ran.stdout, err: ran.stderr };
}

describe.skipIf(windows)("a widened JavaScript generator", () => {
  test("for...of and a fresh first step read what Node reads", { timeout: 600_000 }, async () => {
    const result = await buildAndRun(`${HEADER}
for (const value of gen()) console.log("forof", value)
console.log("first", plain().next().value)
console.log("done", plain().next().done)
const early = plain()
console.log("early", early.return().value)
`);
    expect(result.build, result.err).toBe(0);
    expect(result.run, result.err).toBe(0);
    expect(result.out).toBe("forof undefined\nfirst undefined\ndone false\nearly undefined\n");
    expect(result.err).not.toContain("SC1090");
  });

  test(
    "a stored first step of that generator keeps Node's read",
    { timeout: 600_000 },
    async () => {
      const result = await buildAndRun(`${HEADER}const r = gen().next()
console.log("stored", r.value, r.done)
`);
      expect(result.build, result.err).toBe(0);
      expect(result.run, result.err).toBe(0);
      expect(result.out).toBe("stored undefined false\n");
      expect(result.err).not.toContain("SC1090");
    },
  );

  test("a binding driven with .next().value is refused by name", { timeout: 600_000 }, async () => {
    const result = await buildAndRun(`${HEADER}const it = gen()
console.log("first", it.next().value)
`);
    expect(result.build).toBe(0);
    expect(result.run).toBe(1);
    expect(result.err).toContain("SC1090");
    expect(result.err).toContain(
      "whose body returns a value its declared return type does not describe",
    );
  });

  test(
    "a fresh first step of a generator with a widened return is refused",
    { timeout: 600_000 },
    async () => {
      const result = await buildAndRun(`${HEADER}console.log("first", gen().next().value)
`);
      expect(result.build).toBe(0);
      expect(result.run).toBe(1);
      expect(result.err).toContain("SC1090");
      expect(result.err).toContain(
        "whose body returns a value its declared return type does not describe",
      );
    },
  );

  test("spreading the generator is refused by name", { timeout: 600_000 }, async () => {
    const result = await buildAndRun(`${HEADER}console.log("spread", [...gen()])
`);
    expect(result.build).toBe(0);
    expect(result.run).toBe(1);
    expect(result.err).toContain("SC1090");
    expect(result.err).toContain(
      "whose body yields a value its declared yield type does not describe",
    );
  });
});
