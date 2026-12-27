import { execFile } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_weakmap_websocket_key");
const mbedtls = join(testDir, "../vendor/mbedtls");
const quickjs = join(testDir, "../vendor/quickjs-ng");
const linux = process.platform === "linux";

/* A WeakMap keyed by a WebSocket stores and reads back the value, as it does
 * in Node. The fixture builds the socket with the runtime's own constructor,
 * puts it in a WeakMap, and asks has/get for it: before the fix, set threw
 * "Weak collection keys of this native reference type have no weak lifetime
 * lowering [SC2020]" because the weak table listed the native handle kinds it
 * tracks and the WebSocket was not among them. Its object is a collector node
 * that frees through scr_cyc_free, so the entries end with the socket, like a
 * net.Socket's. */
const omittedSources = new Set([
  "scr_abort.c", // compiles scr_fetch.c's abort surface with it
  // The handleProps unit's hook slot lives only in the SCR_JS_OBJECT_MODEL
  // build of scr_json.c, and this fixture links no own-property path of a
  // handle, so the unit and its flavor stay out.
  "scr_dyn_handle_props.c",
  // The Proxy build of the dynamic runtime: it includes scr_json.c with
  // SCR_NATIVE_PROXY and is linked in its place only by nativeProxy
  // programs. This fixture is not one, so the base scr_json.c above is the
  // single definition.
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

// Compiled once with ASan + the RC audit: the socket's box, its map entry and
// the dial the constructor schedules are all accounted, so a missed release on
// the path under test fails the run at exit as well as at the assertion.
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
      srcDir,
      "-I",
      join(mbedtls, "include"),
      "-I",
      join(mbedtls, "library"),
      "-I",
      quickjs,
      "-o",
      bin,
      join(testDir, "test_weakmap_websocket_key.c"),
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
  "a WeakMap keyed by a WebSocket stores and reads back the value",
  async () => {
    const { stdout, stderr } = await execFileAsync(bin, [], {
      env: {
        ...process.env,
        ASAN_OPTIONS: `detect_leaks=${linux ? "1" : "0"}:halt_on_error=1`,
        UBSAN_OPTIONS: "halt_on_error=1",
      },
      timeout: 120_000,
    });
    expect(stderr).toBe("");
    expect(stdout.trim().split("\n")).toEqual([
      "websocket-key ok set=ok",
      "websocket-has ok has=true",
      "websocket-get ok get=controller",
      "websocket-missing ok missing=undefined",
      "websocket-released ok controller-refs=1",
      "weak map websocket key checks passed",
    ]);
  },
);
