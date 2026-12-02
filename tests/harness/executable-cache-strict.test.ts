/* --strict sees SC6107 whether or not an ordinary build filled the cache.
 *
 * SC6107 names every function a program compiles to the dynamic tier, untyped
 * npm package code included; only --strict reports it (an ordinary build
 * filters it while printing, `diagnostics/build-warnings.ts`). A build's
 * warnings are stored with its executable cache entry, and the entry is shared
 * between the two modes because the lowered program is the same: an ordinary
 * build that stored only the warnings it printed left a following --strict
 * build with a cache hit that had no SC6107, so --strict succeeded where it
 * has to fail. The entry now keeps the finding and the result, and the
 * command, drop it for an ordinary build. */
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
// The untyped npm-static package `termctx` in this fixture is what a strict
// build names.
const fixture = join(repoRoot, "tests/fixtures/type-patches");
const windows = process.platform === "win32";

const scratch: string[] = [];

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** A fresh scratch project with its own cache directory. */
function project(): { directory: string; cache: string } {
  const root = realpathSync(
    mkdtempSync(join(windows ? tmpdir() : "/tmp", "scriptc-cache-strict-")),
  );
  scratch.push(root);
  const directory = join(root, "project");
  cpSync(fixture, directory, { recursive: true });
  return { directory, cache: join(root, "cache") };
}

/** Runs the CLI in a scratch project; its exit code and output. */
async function scriptc(
  directory: string,
  cache: string,
  ...args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cli, ...args], {
      cwd: directory,
      env: { ...process.env, SCRIPTC_CACHE_DIR: cache },
      maxBuffer: 1 << 24,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

const ORDINARY = ["build", "jsdoc.ts", "--npm-static", "termctx", "-o", "app"] as const;
const STRICT = [...ORDINARY, "--strict"] as const;

describe.skipIf(windows)("strict mode and the executable cache", () => {
  test(
    "an ordinary build's cache entry does not answer --strict without SC6107",
    { timeout: 600_000 },
    async () => {
      const { directory, cache } = project();
      const ordinary = await scriptc(directory, cache, ...ORDINARY);
      expect(ordinary.code, ordinary.stderr).toBe(0);
      expect(existsSync(join(directory, "app"))).toBe(true);
      expect(ordinary.stderr).not.toContain("SC6107");
      // The same program, now --strict: a hit on the ordinary entry must
      // still fail on the finding.
      const strict = await scriptc(directory, cache, ...STRICT);
      expect(strict.code, strict.stdout).toBe(1);
      expect(strict.stderr).toContain("SC6107");
    },
  );

  test(
    "a --strict build's cache entry still compiles the ordinary build",
    { timeout: 600_000 },
    async () => {
      const { directory, cache } = project();
      const strict = await scriptc(directory, cache, ...STRICT);
      expect(strict.code, strict.stdout).toBe(1);
      expect(strict.stderr).toContain("SC6107");
      // The entry the strict build filled answers the ordinary build, which
      // drops the finding.
      const ordinary = await scriptc(directory, cache, ...ORDINARY);
      expect(ordinary.code, ordinary.stderr).toBe(0);
      expect(ordinary.stderr).not.toContain("SC6107");
      expect(existsSync(join(directory, "app"))).toBe(true);
    },
  );
});
