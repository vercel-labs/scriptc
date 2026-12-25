import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_concat_spreadable");

/* concat's IsConcatSpreadable reads @@isConcatSpreadable with the value as the
 * receiver. A live array capsule is not the snapshot its view materializes,
 * so a getter that decides on its receiver ran against the wrong object: the
 * capsule answered with the view, and a getter comparing `this` to the array
 * the program holds could take the other branch. The fixture installs the
 * symbol as an accessor on a capsule and reports the receiver, plus the
 * decisions a getter's answer, its throw, an absent symbol and a plain object
 * take. Function sections and --gc-sections keep out the units a case never
 * calls. */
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
  "scr_dyn_array_like.c",
  "scr_inspect.c",
  "scr_loop_epoll.c",
].map((file) => join(srcDir, file));

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_concat_spreadable.c"), ...SOURCES],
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
      "-DSCR_RC_AUDIT",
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
  "concat reads @@isConcatSpreadable with the live array capsule as receiver",
  async () => {
    const { stdout, stderr } = await execFileAsync(bin, []);
    expect(stderr).toBe("");
    expect(stdout.trim().split("\n")).toEqual([
      // The report describes the receiver each getter ran with.
      "live-array getter-true receiver=capsule spread=1",
      "live-array no-symbol receiver=- spread=1",
      "live-array getter-false receiver=capsule spread=0",
      "live-array data-true receiver=- spread=1",
      "live-array getter-throws receiver=capsule spread=0",
      "live-array getter-throws pending=1",
      "object-capsule no-symbol receiver=- spread=0",
      "array-like data-true receiver=- spread=1",
      "number receiver=- spread=0",
      "concat spreadable checks passed",
    ]);
  },
);
