import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_zlib_decode_strings_option");

/* ZlibBase copies the options bag only for a truthy encoding, objectMode or
 * writableObjectMode, and the copy does not touch decodeStrings. The zlib
 * stream's option guard is what refuses the unsupported `decodeStrings: false`
 * (Node v24.22 hands the string chunk to the native write, which aborts), so
 * the copy must leave decodeStrings where the guard reads it, and no
 * condition load may run its getter. The fixture links the stream units the
 * record needs plus zlib. */
const SOURCES = [
  "scr_context.c",
  "scr_shared.c",
  "scr_number.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_grapheme.c",
  "scr_array.c",
  "scr_bytes.c",
  "scr_bytes_io.c",
  "scr_map.c",
  "scr_closure.c",
  "scr_ffi.c",
  "scr_object.c",
  "scr_union.c",
  "scr_exception.c",
  "scr_unwind.c",
  "scr_error.c",
  "scr_console.c",
  // scr_async_dyn.c's assert.rejects judge calls scr_assert.c's
  // scr_assert_expects_error_dyn and scr_assert_message_clear.
  "scr_assert.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_path.c",
  "scr_os.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_json.c",
  "scr_node_builtin.c",
  "scr_async.c",
  "scr_async_dyn.c",
  "scr_crypto_async.c",
  "scr_child.c",
  "scr_cycle.c",
  "scr_symbol.c",
  "scr_util_style.c",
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
  "scr_stream.c",
  "scr_stream_defaults.c",
  "scr_events_emitter.c",
  "scr_dyn_handle.c",
  "scr_dyn_invoke.c",
  "scr_dyn_builtin_class.c",
  "scr_dyn_builtin_stream.c",
  "scr_zlib.c",
  "scr_zlib_stream.c",
  "scr_inspect.c",
  "scr_loop_epoll.c",
].map((file) => join(srcDir, file));

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_zlib_decode_strings_option.c"), ...SOURCES],
    flags: [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-g",
      "-fsanitize=address,undefined",
      "-fno-sanitize-recover=undefined",
      "-fno-omit-frame-pointer",
      "-ffunction-sections",
      "-fdata-sections",
      "-D_GNU_SOURCE",
      "-DSCR_WORKERS",
      "-pthread",
      "-I",
      srcDir,
      "-Wno-deprecated-declarations",
      "-Wl,--gc-sections",
    ],
    libraries: ["-lm", "-lpthread", "-lz"],
  });
});

const REFUSAL = "decodeStrings: false is not supported yet (chunks always decode to Buffers)";

test.runIf(process.platform === "linux")(
  "the zlib stream option guard keeps refusing decodeStrings: false",
  async () => {
    const { stdout } = await execFileAsync(bin, []);
    expect(stdout.trim().split("\n")).toEqual([
      `data-false ok built=0 code=SC2020 message=${REFUSAL}`,
      `encoding-copy ok built=0 code=SC2020 message=${REFUSAL}`,
      "enumerable-accessor ok reads=1 built=0 code=SC2020",
      "accessor-true ok reads=1 built=1 code=-",
      "non-enumerable-accessor ok reads=0 built=1 code=-",
      "data-true ok built=1 code=-",
      "zlib decodeStrings option checks passed",
    ]);
  },
);
