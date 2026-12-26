import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const srcDir = import.meta.dirname;
const mbedtls = join(srcDir, "../vendor/mbedtls");
const quickjs = join(srcDir, "../vendor/quickjs-ng");
const linux = process.platform === "linux";

let dir = "";
let bin = "";

/* The unit includes scr_http2.c itself and drives a session's close path and
 * emit sweep on one stack, so it never needs a loop, a descriptor or a timer.
 * The units it never reaches are left out of the link: the optional vendor
 * trees (Brotli, zstd, zlib streams, ML-KEM, SQLite) whose scalars need their
 * vendored sources, the Node-island host, and the ICU units whose data sources
 * are not part of a plain checkout. */
const omittedSources = new Set([
  "scr_http2.c", // included by scr_http2.test.c
  "scr_net.c", // included by scr_http2.test.c
  "scr_abort.c", // compiles scr_fetch.c's abort surface with it
  "scr_dyn_proxy.c",
  "scr_brotli.c",
  "scr_zstd.c",
  "scr_zlib.c",
  "scr_zlib_stream.c",
  "scr_webstream_compress.c",
  "scr_mlkem.c",
  "scr_sqlite.c",
  "scr_wasm.c", // its registry is emitted into a compiled program
  "scr_fs_flags.c", // copyFile's mode form needs the SCR_FS_FLAGS scr_fs_cp.c build
]);

const omittedPrefixes = ["scr_intl", "scr_node_island"];

// Compiled with ASan + UBSan + the RC audit. scr_http2.test.c builds the graph
// a request's Set of its session's socket makes (snapshot -> Set -> socket ->
// native reader context -> session -> snapshot), closes the session, drops the
// store, and requires the live snapshot, net-socket and HTTP/2 session counters
// to come back to their baseline: a session that kept its captured snapshot
// would pin the whole cycle and fail the case even where a leak sanitizer only
// reports at exit. SCR_JS_OBJECT_MODEL is the full-runtime build the collector
// and handle own-property units are compiled with.
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-h2-als-"));
  bin = join(dir, "http2-als-release");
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
  await execFileAsync(
    "clang",
    [
      "-std=c11",
      "-O0",
      "-g",
      "-Wall",
      "-Wextra",
      "-Wno-missing-field-initializers",
      "-Wno-deprecated-declarations",
      "-fsanitize=address,undefined",
      "-DSCR_RC_AUDIT",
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
      join(srcDir, "scr_http2.test.c"),
      ...runtimeSources,
      ...mbedtlsSources,
      join(quickjs, "libregexp.c"),
      join(quickjs, "libunicode.c"),
      // Dead-stripping deliberately unresolved references from the omitted
      // units is an ELF/Mach-O link idiom; win32 skips this test.
      ...(process.platform === "darwin" ? ["-Wl,-dead_strip"] : ["-Wl,--gc-sections"]),
      ...(linux ? ["-lm", "-lz", "-lpthread"] : ["-lz"]),
    ],
    { timeout: 600_000 },
  );
}, 600_000);

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test.skipIf(process.platform === "win32")(
  "a closed HTTP/2 session releases its AsyncLocalStorage snapshot",
  async () => {
    const { stdout, stderr } = await execFileAsync(bin, [], {
      env: {
        ...process.env,
        ASAN_OPTIONS: linux ? "detect_leaks=1" : "detect_leaks=0",
        UBSAN_OPTIONS: "halt_on_error=1",
      },
      timeout: 120_000,
    });
    expect(stderr).not.toContain("FAIL:");
    expect(stdout.trim().split("\n").pop()).toMatch(/^1\/1 cases passed$/);
  },
);
