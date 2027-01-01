import { execFile } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_tls_connect_cleanup");
const srcDir = join(testDir, "../src");
const mbedtls = join(testDir, "../vendor/mbedtls");
const quickjs = join(testDir, "../vendor/quickjs-ng");
const crlFixture = join(testDir, "../../../tests/fixtures/server/certs/crl-clean.pem");
const certFixture = join(testDir, "../../../tests/fixtures/server/certs/localhost.pem");
const keyFixture = join(testDir, "../../../tests/fixtures/server/certs/localhost-key.pem");
const encryptedKeyFixture = join(
  testDir,
  "../../../tests/fixtures/server/certs/client-key-encrypted.pem",
);

const linux = process.platform === "linux";

/* The unit test includes scr_tls.c itself and drives its option walks over
 * the objects, strings, byte buffers and handle dispatch the runtime's own
 * units provide. The units it never reaches are left out of the link: the
 * optional vendor trees (Brotli, zstd, zlib streams, ML-KEM, SQLite) whose
 * scalars need their vendored sources, the Node-island host, and the ICU
 * units whose data sources are not part of a plain checkout. The walk under
 * test reads no Intl, compression, wasm or island path, so none of their
 * symbols is reachable — the same dead-strip idiom
 * tests/harness/library-multi.test.ts uses for its inspect probe. */
const omittedSources = new Set([
  "scr_tls.c", // included by test_tls_connect_cleanup.c
  "scr_dyn_proxy.c", // the Proxy build's alternative to scr_json.c (both define its symbols)
  "scr_tls_hybrid.c", // the option walks reach no key exchange; the test answers its entry points
  "scr_abort.c", // compiles scr_fetch.c's abort surface with it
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

// Compiled once with ASan + the RC audit. test_tls_connect_cleanup.c
// includes scr_tls.c, repeats every failing tls.connect / tls.createServer /
// tls.createSecureContext option walk (a client certificate with no key, a
// dial port the connect layer refuses, an unconnectable options.socket, an
// unsupported cipher selector, an empty ALPN protocol) and requires the live
// byte/buffer, dyn, net-socket, secure-context and closure counters to come
// back to their baseline after each one, so a missed release on any exit
// fails the case even where a leak sanitizer only reports it at exit.
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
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
      "-ffunction-sections",
      "-fdata-sections",
      ...(linux ? ["-D_GNU_SOURCE"] : []),
      "-I",
      join(testDir, "../src"),
      "-I",
      join(mbedtls, "include"),
      "-I",
      join(mbedtls, "library"),
      "-I",
      quickjs,
      "-o",
      bin,
      join(testDir, "test_tls_connect_cleanup.c"),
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

test.skipIf(process.platform === "win32")(
  "tls option walks release every retained resource on their failure exits",
  async () => {
    // The unit prints its pass summary to stdout and its per-check failures to
    // stderr; a failing check also exits non-zero, which execFile rejects.
    const { stdout, stderr } = await execFileAsync(
      bin,
      [crlFixture, certFixture, keyFixture, encryptedKeyFixture],
      {
        env: {
          ...process.env,
          ASAN_OPTIONS: process.platform === "linux" ? "detect_leaks=1" : "detect_leaks=0",
          UBSAN_OPTIONS: "halt_on_error=1",
        },
        timeout: 120_000,
      },
    );
    expect(stderr).not.toContain("FAIL:");
    expect(stdout.trim().split("\n").pop()).toMatch(/^(\d+)\/\1 cases passed$/);
  },
);
