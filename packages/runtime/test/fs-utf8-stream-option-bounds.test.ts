import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_fs_utf8_stream_option_bounds");

/* The constructor links the object model, the fs spellings it opens through
 * and the stream machinery. Function sections and --gc-sections keep the
 * units a case never calls out of the link. */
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
  "scr_async_dyn.c",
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
  "scr_fs_flags.c",
  "scr_fs_bytes_write.c",
  "scr_file_handle.c",
  "scr_fs_exists_dyn.c",
  "scr_fs_path_value.c",
  "scr_fs_blob.c",
  "scr_fs_utf8_stream.c",
  "scr_fs_stream.c",
  "scr_fs_stream_fh.c",
  "scr_stream.c",
  "scr_stream_defaults.c",
  "scr_events_emitter.c",
  "scr_dyn_handle.c",
  "scr_dyn_invoke.c",
  "scr_inspect.c",
  "scr_loop_epoll.c",
].map((f) => join(srcDir, f));

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_fs_utf8_stream_option_bounds.c"), ...SOURCES],
    flags: [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-ffunction-sections",
      "-fdata-sections",
      "-D_GNU_SOURCE",
      "-DSCR_WORKERS",
      "-DSCR_FS_FLAGS",
      "-pthread",
      "-I",
      srcDir,
      "-Wno-deprecated-declarations",
      /* float-cast-overflow catches the size_t cast a rejected value used to
       * reach; the other UB checks keep the fixture's own arithmetic honest. */
      "-fsanitize=address,undefined",
      "-fno-sanitize-recover=all",
      "-Wl,--gc-sections",
    ],
    libraries: ["-lm", "-lpthread"],
  });
});

afterAll(async () => {
  await rm(bin, { force: true });
});

test.runIf(process.platform === "linux")(
  "minLength, maxLength and periodicFlush are validated as Node validates them, after the getter pass",
  async () => {
    const { stdout } = await execFileAsync(bin, []);
    expect(stdout.trim().split("\n")).toEqual([
      'minLength=-1 threw RangeError ERR_OUT_OF_RANGE The value of "options.minLength" is out of range. It must be >= 0 && <= 4294967295. Received -1 ok',
      'minLength=1.5 threw RangeError ERR_OUT_OF_RANGE The value of "options.minLength" is out of range. It must be an integer. Received 1.5 ok',
      'minLength=4294967296 threw RangeError ERR_OUT_OF_RANGE The value of "options.hwm" is out of range. It must be >= 0 && <= 4294967295. Received 4294967296 ok',
      'minLength=Infinity threw RangeError ERR_OUT_OF_RANGE The value of "options.hwm" is out of range. It must be an integer. Received Infinity ok',
      "minLength=NaN constructed minLength=0 ok",
      "minLength=null constructed minLength=0 ok",
      "minLength=16383 constructed minLength=16383 ok",
      'minLength="abc" threw RangeError ERR_OUT_OF_RANGE The value of "options.hwm" is out of range. It must be an integer. Received NaN ok',
      'minLength="5" threw TypeError ERR_INVALID_ARG_TYPE The "options.minLength" property must be of type number. Received type string (\'5\') ok',
      'maxLength=-1 threw RangeError ERR_OUT_OF_RANGE The value of "options.maxLength" is out of range. It must be >= 0 && <= 4294967295. Received -1 ok',
      'maxLength=1.5 threw RangeError ERR_OUT_OF_RANGE The value of "options.maxLength" is out of range. It must be an integer. Received 1.5 ok',
      'maxLength=4294967296 threw RangeError ERR_OUT_OF_RANGE The value of "options.maxLength" is out of range. It must be >= 0 && <= 4294967295. Received 4294967296 ok',
      'maxLength=Infinity threw RangeError ERR_OUT_OF_RANGE The value of "options.maxLength" is out of range. It must be an integer. Received Infinity ok',
      'maxLength="abc" threw TypeError ERR_INVALID_ARG_TYPE The "options.maxLength" property must be of type number. Received type string (\'abc\') ok',
      "maxLength=NaN constructed maxLength=0 ok",
      'periodicFlush=-1 threw RangeError ERR_OUT_OF_RANGE The value of "options.periodicFlush" is out of range. It must be >= 0 && <= 4294967295. Received -1 ok',
      'periodicFlush=1.5 threw RangeError ERR_OUT_OF_RANGE The value of "options.periodicFlush" is out of range. It must be an integer. Received 1.5 ok',
      'periodicFlush="abc" threw TypeError ERR_INVALID_ARG_TYPE The "options.periodicFlush" property must be of type number. Received type string (\'abc\') ok',
      "periodicFlush=false constructed periodicFlush=0 ok",
      "periodicFlush=NaN constructed periodicFlush=0 ok",
      "minLength=1.5+modeGetter threw Error - mode getter threw calls=1 ok",
      'minLength="abc"+modeGetter threw Error - mode getter threw calls=1 ok',
      "maxLength=1.5+modeGetter threw Error - mode getter threw calls=1 ok",
      "periodicFlush=1.5+modeGetter threw Error - mode getter threw calls=1 ok",
      "skippedOptions+fsGetter threw Error - fs getter threw fs=1 valueOf=0 order=WRTF ok",
      'fs=null+minLengthValueOf threw TypeError ERR_INVALID_ARG_TYPE The "options.fs" property must be of type object. Received null valueOf=0 ok',
      'fs=[]+minLengthValueOf threw TypeError ERR_INVALID_ARG_TYPE The "options.fs" property must be of type object. Received an instance of Array valueOf=0 ok',
      'fs="x"+minLengthValueOf threw TypeError ERR_INVALID_ARG_TYPE The "options.fs" property must be of type object. Received type string (\'x\') valueOf=0 ok',
      'fs={}+minLengthValueOf threw RangeError ERR_OUT_OF_RANGE The value of "options.hwm" is out of range. It must be an integer. Received NaN valueOf=1 ok',
      "utf8 stream option bounds: ok",
    ]);
  },
);
