import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "..", "src");
const bin = join(testDir, "build", "test_napi_buffers");

// The test includes scr_napi.c itself so it can create an env without a
// shared object. ASan and the RC audit prove the external memory detach
// leaves behind is never freed and every finalizer runs once.
const SOURCES = [
  join(testDir, "test_napi_buffers.c"),
  ...[
    "scr_alloc.c",
    "scr_arena.c",
    "scr_array.c",
    "scr_arr_join_str.c",
    "scr_assert.c",
    "scr_async.c",
    "scr_async_dyn.c",
    "scr_bigint.c",
    "scr_bytes.c",
    "scr_bytes_io.c",
    "scr_child.c",
    "scr_cipher_info.c",
    "scr_closure.c",
    "scr_console.c",
    "scr_context.c",
    "scr_copying.c",
    "scr_crypto_async.c",
    "scr_cycle.c",
    "scr_dyn_array_iter.c",
    "scr_dyn_handle.c",
    "scr_dyn_invoke.c",
    "scr_error.c",
    "scr_events_emitter.c",
    "scr_exception.c",
    "scr_ffi.c",
    "scr_file_handle.c",
    "scr_fs_blob.c",
    "scr_fs_bytes_write.c",
    "scr_fs_cp.c",
    "scr_fs_exists_dyn.c",
    "scr_fs_flags.c",
    "scr_fs_path_value.c",
    "scr_fs_stream.c",
    "scr_fs_stream_fh.c",
    "scr_fs_utf8_stream.c",
    "scr_glibc_math.c",
    "scr_grapheme.c",
    "scr_hash.c",
    "scr_ieee754.c",
    "scr_inspect.c",
    "scr_itable.c",
    "scr_js_buffers.c",
    "scr_js_wrapper.c",
    "scr_json.c",
    "scr_lib.c",
    "scr_map.c",
    "scr_node_builtin.c",
    "scr_number.c",
    "scr_object.c",
    "scr_os.c",
    "scr_parallel.c",
    "scr_path.c",
    "scr_publish.c",
    "scr_region.c",
    "scr_shared.c",
    "scr_slots.c",
    "scr_stream.c",
    "scr_stream_defaults.c",
    "scr_string.c",
    "scr_symbol.c",
    "scr_union.c",
    "scr_unwind.c",
    "scr_url.c",
    "scr_url_params.c",
    "scr_zlib.c",
  ].map((name) => join(srcDir, name)),
];

// The ASan and RC-audit build compiles the runtime closure, which takes
// several minutes on a single-core host. The timeout only bounds that build.
// The run below is instant and checks every case.
test("Node-API element and buffer views", async () => {
  await rm(join(testDir, "build"), { recursive: true, force: true });
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: SOURCES,
    flags: [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-ffunction-sections",
      "-fdata-sections",
      "-fsanitize=address,undefined",
      "-DSCR_RC_AUDIT",
      "-DSCR_JS_OBJECT_MODEL",
      "-pthread",
      "-I",
      srcDir,
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
      "-Wno-deprecated-declarations",
      "-Wl,--gc-sections",
    ],
    libraries: ["-lz", ...(process.platform === "linux" ? ["-lm"] : [])],
  });
  const { stderr } = await execFileAsync(bin, [], {
    env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
  });
  expect(stderr.trim().split("\n").pop()).toMatch(/^(\d+)\/\1 cases passed$/);
}, 900_000);
