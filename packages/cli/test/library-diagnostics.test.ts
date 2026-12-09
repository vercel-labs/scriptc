import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const repoRoot = join(import.meta.dirname, "../../..");
const cliEntry = join(repoRoot, "packages/cli/src/main.ts");
const tsxLoader = join(dirname(require.resolve("tsx/package.json")), "dist/loader.mjs");

test("a failing library build writes the diagnostics envelope with source spans", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-library-diagnostics-"));
  const cacheRoot = join(dir, "cache");
  const profilePath = join(dir, "profile.json");
  const entryPath = join(dir, "lib.ts");
  try {
    await writeFile(
      entryPath,
      ["export async function boot(): Promise<number> {", "  return 1;", "}", ""].join("\n"),
    );
    await writeFile(
      profilePath,
      `${JSON.stringify(
        {
          profile_format: 1,
          name: "library-diagnostics",
          entry: "lib.ts",
          emission: "llvm",
          abi: {
            prefix: "ld_",
            init_symbol: "ld_init",
            sink_register_symbol: "ld_set_panic_sink",
            collect_symbol: null,
            result_reset_symbol: null,
          },
          exports: [{ export: "boot", symbol: "ld_boot", params: [], returns: "f64" }],
        },
        null,
        2,
      )}\n`,
    );

    let failure: { code?: number; stdout?: string; stderr?: string } | null = null;
    try {
      await execFileAsync(
        process.execPath,
        [
          "--import",
          tsxLoader,
          cliEntry,
          "build",
          "--lib",
          "--profile",
          profilePath,
          "--print=diagnostics",
          "--no-keep-llvm",
        ],
        {
          env: {
            ...process.env,
            SCRIPTC_CACHE_DIR: cacheRoot,
          },
          maxBuffer: 1024 * 1024,
        },
      );
    } catch (error) {
      failure = error as { code?: number; stdout?: string; stderr?: string };
    }
    expect(failure).not.toBeNull();
    expect(failure!.code).toBe(1);
    expect(failure!.stderr).toBe("");
    const envelope = JSON.parse(failure!.stdout ?? "") as Record<string, unknown>;
    expect(envelope).toMatchObject({
      schema: "scriptc-diagnostics",
      schemaVersion: 1,
      command: "build",
      entry: profilePath,
      success: false,
      phase: "compile",
    });
    expect(envelope["diagnostics"]).toEqual([
      expect.objectContaining({
        code: "SC4004",
        file: entryPath,
        line: 1,
        column: 1,
        endLine: 3,
        endColumn: 2,
      }),
    ]);
    expect(envelope["artifact"]).toBeUndefined();
    expect(envelope["sidecar"]).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("library builds still refuse print kinds other than diagnostics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-library-diagnostics-"));
  const profilePath = join(dir, "profile.json");
  try {
    await writeFile(profilePath, "{}\n");
    let failure: { code?: number; stderr?: string } | null = null;
    try {
      await execFileAsync(
        process.execPath,
        [
          "--import",
          tsxLoader,
          cliEntry,
          "build",
          "--lib",
          "--profile",
          profilePath,
          "--print=native-link-info",
        ],
        { maxBuffer: 1024 * 1024 },
      );
    } catch (error) {
      failure = error as { code?: number; stderr?: string };
    }
    expect(failure).not.toBeNull();
    expect(failure!.code).toBe(1);
    expect(failure!.stderr).toContain(
      'unknown print kind "native-link-info" for a library build (supported: diagnostics)',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
