import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);
const srcDir = import.meta.dirname;
const mbedtls = join(srcDir, "../vendor/mbedtls");
const quickjs = join(srcDir, "../vendor/quickjs-ng");
const linux = process.platform === "linux";

/* The units the abort-any fixture reaches, in the same shape scr_http2's
 * build uses: every runtime source except the ones another unit includes, the
 * optional vendor trees, and the Node-island host. scr_fetch.c is the unit
 * that owns AbortSignal.any, and scr_abort.c is its signal-only twin: the two
 * together define the abort surface twice, so the twin stays out. */
const omittedSources = new Set([
  "scr_abort.c",
  "scr_brotli.c",
  "scr_zstd.c",
  "scr_zlib.c",
  "scr_zlib_stream.c",
  "scr_webstream_compress.c",
  "scr_mlkem.c",
  "scr_sqlite.c",
  "scr_wasm.c",
  "scr_fs_flags.c",
]);
const omittedPrefixes = ["scr_intl", "scr_node_island"];

/* Folding signals into one follower one at a time must cost linear storage.
 * The follower used to retain each composite input as well as the roots it
 * flattened, so every intermediate list stayed alive behind it and the cost
 * grew with the square of the fold count. The fixture folds 1500 and reads the
 * process's peak RSS across the loop. */
test.skipIf(process.platform === "win32")(
  "folding signals into one follower keeps its storage linear",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-abort-any-"));
    try {
      const bin = join(dir, "abort-any");
      const runtimeSources = (await readdir(srcDir))
        .filter(
          (name) =>
            name.endsWith(".c") &&
            !name.endsWith(".test.c") &&
            !omittedSources.has(name) &&
            !omittedPrefixes.some((prefix) => name.startsWith(prefix)),
        )
        .sort()
        .map((name) => join(srcDir, name));
      const mbedtlsSources = (await readdir(join(mbedtls, "library")))
        .filter((name) => name.endsWith(".c"))
        .sort()
        .map((name) => join(mbedtls, "library", name));
      await exec(
        "clang",
        [
          "-std=c11",
          "-O1",
          "-g",
          "-Wall",
          "-Wextra",
          "-Wno-missing-field-initializers",
          "-Wno-deprecated-declarations",
          "-DSCR_JS_OBJECT_MODEL",
          "-ffunction-sections",
          "-fdata-sections",
          ...(linux ? ["-D_GNU_SOURCE"] : []),
          "-I",
          srcDir,
          "-I",
          join(mbedtls, "include"),
          "-I",
          join(mbedtls, "library"),
          "-I",
          quickjs,
          "-o",
          bin,
          join(srcDir, "scr_abort_any.test.c"),
          ...runtimeSources,
          ...mbedtlsSources,
          join(quickjs, "libregexp.c"),
          join(quickjs, "libunicode.c"),
          ...(process.platform === "darwin" ? ["-Wl,-dead_strip"] : ["-Wl,--gc-sections"]),
          ...(linux ? ["-lm", "-lz", "-lpthread"] : ["-lz"]),
        ],
        { timeout: 600_000 },
      );
      const result = await exec(bin, [], { timeout: 120_000 });
      expect(result.stdout).not.toContain("FAILED");
      expect(result.stdout.trim().split("\n").pop()).toBe("abort any checks passed");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  600_000,
);
