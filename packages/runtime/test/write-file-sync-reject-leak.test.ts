import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_write_file_sync_reject_leak");

/* writeFileSync converts the payload (a string to bytes, a Buffer to a
 * retained view) before it validates the path, the descriptor, the flag and
 * the mode. Every rejected call must release that conversion on its way out:
 * the fixture loops rejected calls of each kind under the runtime's RC audit
 * and compares the live byte count before and after. */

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

let scratch: string;

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "scriptc-write-reject-"));
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_write_file_sync_reject_leak.c"), ...SOURCES],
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

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

test("a rejected writeFileSync releases the converted payload", async () => {
  const { stdout, stderr } = await execFileAsync(bin, [scratch], { encoding: "utf8" });
  expect(stderr).toBe("");
  expect(stdout.trim()).toBe("ok");
});
