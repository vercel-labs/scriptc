import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_stream_final_flush_accessor");

/* The completion that runs a Transform's `_flush` after `_final` answers reads
 * the property once and calls what it answered. The fixture drives that
 * dispatcher through a constructor-function Transform whose `_flush` is an
 * accessor: one answers the flush function on the two reads before the
 * dispatcher calls it, the other answers once and raises. A third read left the
 * dispatcher calling NULL and dereferencing it; the throwing accessor's second
 * read raised inside the frame the receiver's `_final` ran in, where a
 * swallowing `_final` dropped it. The sanitized build pins both cases: the
 * flush runs after exactly one read for the call, and the raising read ends the
 * flush with its error. A third case has `_final` answer an error instead: the
 * completion must not read `_flush` again, must not touch the exception cell,
 * and must pass that error on. */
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
  "scr_inspect.c",
  "scr_loop_epoll.c",
].map((file) => join(srcDir, file));

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_stream_final_flush_accessor.c"), ...SOURCES],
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
    libraries: ["-lm", "-lpthread"],
  });
});

test.runIf(process.platform === "linux")(
  "a Transform's _final completion reads _flush once and reports a throwing accessor",
  async () => {
    const { stdout } = await execFileAsync(bin, []);
    expect(stdout.trim().split("\n")).toEqual([
      "stateful ok reads=2 flush=1 final=1 finish=1 error=-",
      "throwing ok reads=2 flush=0 final=1 finish=0 error=flush getter threw",
      "final-error ok reads=1 flush=0 final=1 finish=0 error=final failed",
      "stream final flush accessor checks passed",
    ]);
  },
);
