import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const buildDir = join(testDir, "build");
const bin = join(buildDir, "test_napi_hooks");
const addon = join(buildDir, "napi_hooks_addon.node");

// The units a program that loads an addon links: the runtime's base units,
// the gated units the napi feature selects beside them, and the loader unit
// itself. Same list as napi-lifetime.test.ts.
const RUNTIME_SOURCES = [
  "scr_context.c",
  "scr_shared.c",
  "scr_number.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_grapheme.c",
  "scr_array.c",
  "scr_bytes.c",
  "scr_bytes_io.c",
  "scr_fs_cp.c",
  "scr_map.c",
  "scr_closure.c",
  "scr_ffi.c",
  "scr_object.c",
  "scr_union.c",
  "scr_exception.c",
  "scr_unwind.c",
  "scr_error.c",
  "scr_console.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_path.c",
  "scr_os.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_json.c",
  "scr_node_builtin.c",
  "scr_async.c",
  "scr_crypto_async.c",
  "scr_child.c",
  "scr_cycle.c",
  "scr_publish.c",
  "scr_region.c",
  "scr_arena.c",
  "scr_itable.c",
  "scr_slots.c",
  "scr_parallel.c",
  "scr_alloc.c",
  "scr_cipher_info.c",
  "scr_ieee754.c",
  "scr_glibc_math.c",
  "scr_async_dyn.c",
  "scr_symbol.c",
  "scr_js_wrapper.c",
  "scr_assert.c",
  "scr_dyn_invoke.c",
  "scr_events.c",
  "scr_napi.c",
].map((file) => join(srcDir, file));

const darwin = process.platform === "darwin";

beforeAll(async () => {
  await mkdir(buildDir, { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_napi_hooks.c"), ...RUNTIME_SOURCES],
    flags: [
      "-std=c11",
      "-O0",
      "-Wall",
      "-Wextra",
      "-DSCR_JS_OBJECT_MODEL",
      "-pthread",
      ...(darwin ? [] : ["-D_GNU_SOURCE"]),
      // The addon resolves napi_* from this executable, as in a compiled
      // program whose link plan exports them.
      darwin ? "-Wl,-export_dynamic" : "-Wl,--export-dynamic",
      "-I",
      srcDir,
    ],
    libraries: ["-lm"],
  });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-shared",
    "-fPIC",
    "-pthread",
    ...(darwin ? ["-undefined", "dynamic_lookup"] : []),
    "-o",
    addon,
    join(testDir, "test_napi_hooks_addon.c"),
  ]);
}, 600_000);

/** Loads the addon as Node does, handing it the symbol it cannot create: the
 * driver's half of the contract for Symbol.hasInstance. */
const DRIVER = `
const addon = ${JSON.stringify(addon)};
const module_ = { exports: {} };
module_.exports.hasInstance = Symbol.hasInstance;
process.dlopen(module_, addon);
`;

/** The addon prints one line per observation, so both hosts' stdout can be
 * compared byte for byte: the compiled program's answer to each case must be
 * the one Node gives for the same addon. */
test.skipIf(process.platform === "win32")(
  "instance data, instanceof and new.target answer as Node does",
  async () => {
    const native = await execFileAsync(bin, [addon]);
    const oracle = await execFileAsync(process.execPath, ["-e", DRIVER]);
    const lines = (text: string) => text.trimEnd().split("\n");
    expect(lines(oracle.stdout)).toEqual([
      "p9 idata first=1",
      "p9 idata second=1",
      "p9 instanceof primitive_hook=1 status=0",
      "p9 instanceof object_hook_true=1 status=0",
      "p9 instanceof object_hook_false=0 status=0",
      "p9 instanceof primitive_plain=0 status=0",
      "p9 newtarget constructor=1",
      "p9 newtarget nested=0",
      "p9 idata finalize second",
    ]);
    expect(lines(native.stdout)).toEqual(lines(oracle.stdout));
  },
);
