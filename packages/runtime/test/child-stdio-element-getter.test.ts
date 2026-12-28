import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_child_stdio_element_getter");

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
  // scr_async_dyn.c's assert calls (scr_assert_dyn_get, the rejects
  // judge) come with the unit.
  "scr_assert.c",
  "scr_child.c",
  "scr_cycle.c",
  "scr_publish.c",
  "scr_region.c",
  "scr_arena.c",
  "scr_itable.c",
  "scr_slots.c",
  "scr_parallel.c",
  "scr_alloc.c",
  "scr_ieee754.c",
  "scr_glibc_math.c",
  "scr_dyn_handle.c",
  "scr_dyn_invoke.c",
  "scr_inspect.c",
  "scr_loop_epoll.c",
].map((f) => join(srcDir, f));

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_child_stdio_element_getter.c"), ...SOURCES],
    flags: [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-fsanitize=address,undefined",
      "-ffunction-sections",
      "-fdata-sections",
      "-D_GNU_SOURCE",
      "-DSCR_WORKERS",
      "-DSCR_CHILD_CP_OPTIONS",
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
  "a throwing stdio element propagates its exception instead of crashing",
  async () => {
    const { stdout } = await execFileAsync(bin, []);
    expect(stdout.trim().split("\n")).toEqual(["child stdio element getter: 12 checks, 0 failed"]);
  },
);
