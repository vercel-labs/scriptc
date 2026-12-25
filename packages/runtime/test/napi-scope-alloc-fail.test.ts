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
const bin = join(buildDir, "test_napi_scope_alloc_fail");
const addon = join(buildDir, "napi_scope_alloc_fail_addon.node");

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

// Built with ASan + SCR_RC_AUDIT so a double-release, use-after-free, or
// leaked ScrDyn value on handle-scope growth failure fails the run.
beforeAll(async () => {
  await mkdir(buildDir, { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_napi_scope_alloc_fail.c"), ...RUNTIME_SOURCES],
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
      ...(darwin
        ? [
            "-Wl,-exported_symbol,_napi_*",
            "-Wl,-exported_symbol,_node_api_*",
            "-Wl,-exported_symbol,_scr_test_*",
          ]
        : [
            "-Wl,--export-dynamic-symbol=napi_*",
            "-Wl,--export-dynamic-symbol=node_api_*",
            "-Wl,--export-dynamic-symbol=scr_test_*",
            "-ldl",
            "-lm",
          ]),
    ],
  });
  await execFileAsync("clang", [
    "-std=c11",
    "-O0",
    "-Wall",
    "-Wextra",
    "-shared",
    "-fPIC",
    ...(darwin ? ["-undefined", "dynamic_lookup"] : []),
    "-o",
    addon,
    join(testDir, "test_napi_scope_alloc_fail_addon.c"),
  ]);
});

test("handle-scope growth failure clears out handles, returns napi_generic_failure, and releases once", async () => {
  const { stdout, stderr } = await execFileAsync(bin, [addon]);
  expect(stderr).toBe("");
  expect(stdout.trimEnd()).toBe("scope alloc fail ok");
});
