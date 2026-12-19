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
const bin = join(buildDir, "test_napi_lifetime");
const addon = join(buildDir, "napi_lifetime_addon.node");

// The units a program that loads an addon links: the runtime's base units,
// the gated units the napi feature selects beside them (compiler's
// backend/native/executable.ts and runtime-pack-matrix.mjs), and the loader
// unit itself.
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

// Built once with ASan + the RC audit: a value that outlives the reference
// that was handed over shows up as a use after free, and a handle freed
// while the addon still owns it does too.
beforeAll(async () => {
  await mkdir(buildDir, { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_napi_lifetime.c"), ...RUNTIME_SOURCES],
    flags: [
      "-std=c11",
      "-O0",
      "-Wall",
      "-Wextra",
      "-fsanitize=address",
      "-DSCR_RC_AUDIT",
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
    join(testDir, "test_napi_lifetime_addon.c"),
  ]);
}, 600_000);

function runAddon(mode: string) {
  return execFileAsync(bin, [addon], {
    env: { ...process.env, NAPI_LIFETIME_MODE: mode },
  });
}

test.skipIf(process.platform === "win32")(
  "a deferred resolution keeps the value after its handle scope closes",
  async () => {
    const { stdout } = await runAddon("deferred");
    expect(stdout.trimEnd()).toBe("resolved scope-owned");
  },
);

test.skipIf(process.platform === "win32")(
  "an invoked async cleanup hook keeps its handle until the addon removes it",
  async () => {
    const { stdout } = await runAddon("cleanup");
    expect(stdout.trimEnd().split("\n")).toEqual([
      "exports cleanup-registered",
      "cleanup removed one handle",
    ]);
  },
);

// The addon's helper still reads the instance data's state when teardown
// starts, and only its remove call says the cleanup finished: the instance
// data's finalizer has to wait for that, not free the state under the helper.
test.skipIf(process.platform === "win32")(
  "instance data outlives an async cleanup the addon has not finished",
  async () => {
    const { stdout } = await runAddon("cleanup-order");
    expect(stdout.trimEnd().split("\n")).toEqual([
      "exports order-registered",
      "helper read id=7",
      "helper removed the handle",
      "instance data finalized id=7 after cleanup=1",
    ]);
  },
);

// A hook's callback may register another hook, which moves the list head past
// the invoking handle: teardown then detaches an inner node, and the list has
// to stay walkable after the addon completes the original handle.
test.skipIf(process.platform === "win32")(
  "a cleanup hook that registers another keeps the list walkable",
  async () => {
    const { stdout } = await runAddon("cleanup-chain");
    expect(stdout.trimEnd().split("\n")).toEqual([
      "exports chain-registered",
      "p14 a ran",
      "p14 b ran",
      "p14 a completed",
    ]);
  },
);
