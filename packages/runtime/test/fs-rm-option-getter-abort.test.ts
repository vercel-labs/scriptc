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
const bin = join(testDir, "build", "test_fs_rm_option_getter_abort");
let scratch: string;

/* fs.rm's callback entry point reads option members through the object model,
 * so the fixture links the units the runtime pack's base list names plus the fs
 * spellings the callback surface may reach. Function sections
 * and --gc-sections keep the units a case never calls out of the link, which is
 * what lets the fixture build without the vendored archives. */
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
  scratch = await mkdtemp(join(tmpdir(), "scriptc-fs-rm-option-getter-"));
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_fs_rm_option_getter_abort.c"), ...SOURCES],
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
      "-Wl,--gc-sections",
    ],
    libraries: ["-lm", "-lpthread"],
  });
});

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

test.runIf(process.platform === "linux")(
  "fs.rm reads and validates every option before the path is removed",
  async () => {
    const { stdout } = await execFileAsync(bin, [scratch]);
    expect(stdout.trim().split("\n")).toEqual([
      // rm copies the enumerable members in the record's own order before
      // validating, and stops at the first throw.
      "rm snapshot order reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "rm recursive reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // A truthy non-boolean force fails validateBoolean synchronously.
      "rm force non-boolean reads=1 delivery=threw callback=0 error=The \"options.force\" property must be of type boolean. Received type string ('yes') contents=kept ok",
      // With both booleans invalid behind different getters, the error names
      // options.recursive: Node validates it before force.
      "rm validation order force-reads=1 recursive-reads=1 delivery=threw callback=0 error=The \"options.recursive\" property must be of type boolean. Received type string ('no') contents=kept ok",
      // validateRmdirOptions rejects a non-object options value before its
      // spread, so the file is never removed.
      "rm string options reads=0 delivery=threw callback=0 error=The \"options\" argument must be of type object. Received type string ('utf8') contents=kept ok",
      // The retrying removal itself refuses to run with an exception pending.
      "rm guard reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // A throwing getter on any rm member stops the call before the removal.
      "rm recursive getter reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "rm force getter reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "rm maxRetries getter reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "rm retryDelay getter reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // Valid options, and the two-argument form, still remove the file.
      "rm valid options delivery=callback callback=1 error=- contents=removed ok",
      "rm without options delivery=callback callback=1 error=- contents=removed ok",
      // Each member behind its own getter and counter: the copy reads every
      // member once, in the record's own key order, not the validation order.
      "rm own-key order log=maxRetries,force,retryDelay,recursive recursive-reads=1 force-reads=1 maxRetries-reads=1 retryDelay-reads=1 delivery=callback callback=1 error=- contents=removed ok",
      // A throw stops the copy: members after the throwing one are never read.
      "rm own-key throw log=retryDelay,force recursive-reads=0 force-reads=1 maxRetries-reads=0 retryDelay-reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // The copied members are validated as Node does: ranges, and an own
      // member that is undefined.
      'rm maxRetries range delivery=threw callback=0 error=The value of "options.maxRetries" is out of range. It must be >= 0 && <= 4294967295. Received -1 contents=kept ok',
      'rm undefined force delivery=threw callback=0 error=The "options.force" property must be of type boolean. Received undefined contents=kept ok',
      "fs rm option getter abort checks passed",
    ]);
  },
);
