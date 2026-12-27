import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const vendorRoot = join(testDir, "../vendor");
const bin = join(testDir, "build", "test_zstd_option_reads");

/* zstd's option ladder reads params, dictionary, pledgedSrcSize and
 * rejectGarbageAfterEnd through ordinary property loads: an own getter runs,
 * a member inherited from the prototype answers, a Proxy's get trap answers,
 * and Object.keys of params leaves non-enumerable keys out. The reads also
 * keep Node's order: pledgedSrcSize, then rejectGarbageAfterEnd, and only then
 * the pledge's validation, with the dictionary's bytes read after both. The
 * fixture links the zstd codec, the vendored zstd translation units the
 * runtime packs use (runtime-pack-common/scripts/zstd-inputs.mjs), and the
 * runtime units their one-shot path needs. */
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
  "scr_lib.c",
  "scr_hash.c",
  "scr_path.c",
  "scr_os.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_json.c",
  "scr_dyn_proxy_ops.c",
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
  "scr_zstd.c",
  "scr_inspect.c",
  "scr_loop_epoll.c",
].map((file) => join(srcDir, file));

/* The vendored zstd units, defines and flags of zstd-inputs.mjs for a GNU
 * Linux host. */
const ZSTD_DEFINES = ["XXH_NAMESPACE=ZSTD_", "ZSTD_MULTITHREAD", "ZSTD_DISABLE_ASM"];
const ZSTD_SOURCES = [
  "common/debug.c",
  "common/entropy_common.c",
  "common/error_private.c",
  "common/fse_decompress.c",
  "common/pool.c",
  "common/threading.c",
  "common/xxhash.c",
  "common/zstd_common.c",
  "compress/fse_compress.c",
  "compress/hist.c",
  "compress/huf_compress.c",
  "compress/zstd_compress.c",
  "compress/zstd_compress_literals.c",
  "compress/zstd_compress_sequences.c",
  "compress/zstd_compress_superblock.c",
  "compress/zstd_double_fast.c",
  "compress/zstd_fast.c",
  "compress/zstd_lazy.c",
  "compress/zstd_ldm.c",
  "compress/zstd_opt.c",
  "compress/zstd_preSplit.c",
  "compress/zstdmt_compress.c",
  "decompress/huf_decompress.c",
  "decompress/zstd_ddict.c",
  "decompress/zstd_decompress.c",
  "decompress/zstd_decompress_block.c",
].map((file) => join(vendorRoot, "zstd", "lib", file));

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_zstd_option_reads.c"), ...SOURCES, ...ZSTD_SOURCES],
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
      ...ZSTD_DEFINES.map((define) => `-D${define}`),
      "-I",
      srcDir,
      "-I",
      join(vendorRoot, "zstd", "lib"),
      "-Wno-deprecated-declarations",
      "-Wl,--gc-sections",
    ],
    libraries: ["-lm", "-lpthread", "-lz"],
  });
});

test.runIf(process.platform === "linux")(
  "zstd options are read through ordinary property loads",
  async () => {
    const { stdout } = await execFileAsync(bin, []);
    expect(stdout.trim().split("\n")).toEqual([
      "inherited-pledged ok produced=0 code=ZSTD_error_srcSize_wrong message=Src size is incorrect",
      "params-getter ok produced=0 code=- message=boom-params",
      "dictionary-getter ok produced=0 code=- message=boom-dictionary",
      "pledge-before-reject ok reads=1 produced=0 code=ERR_INVALID_ARG_TYPE message=pledgedSrcSize must be a number",
      "proxy ok produced=1 params-read=4",
      "proxy-invalid-param ok produced=0 code=ERR_ZSTD_INVALID_PARAM message=99999 is not a valid zstd parameter",
      "non-enumerable-param ok produced=1 code=-",
      "dictionary-mutation-pledged ok original=30 mutated=68 observed=68 changed=1 matched=1",
      "dictionary-mutation-reject ok original=30 mutated=68 observed=68 changed=1 matched=1",
      "zstd option read checks passed",
    ]);
  },
);
