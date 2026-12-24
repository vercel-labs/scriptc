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
const bin = join(testDir, "build", "test_fs_option_getter_abort");
let scratch: string;

/* The callback filesystem surface reads option members through the object
 * model, so the fixture links the units the runtime pack's base list names plus
 * the fs write and stream spellings the request may reach. Function sections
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
  /* scr_async_dyn.c's assert.rejects judge calls scr_assert.c and a build
   * without --gc-sections keeps that call, so the unit must be in the link
   * for the sanitizer runs. */
  "scr_assert.c",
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
  scratch = await mkdtemp(join(tmpdir(), "scriptc-fs-option-getter-"));
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_fs_option_getter_abort.c"), ...SOURCES],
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
      /* The readdir case counts live strings to prove the retained encoding
       * string is released on every exit; the audit lane makes the count
       * exact by disabling the release caches. */
      "-DSCR_RC_AUDIT",
      "-pthread",
      "-I",
      srcDir,
      "-Wno-deprecated-declarations",
      "-Wl,--gc-sections",
      /* SCRIPTC_FIXTURE_ASAN=1 builds the ownership cases under the sanitizer:
       * the cached flag value's single owner and the four release paths. */
      ...(process.env.SCRIPTC_FIXTURE_ASAN
        ? ["-fsanitize=address", "-fno-omit-frame-pointer", "-DSCR_ASAN_CASES"]
        : []),
    ],
    libraries: process.env.SCRIPTC_FIXTURE_ASAN
      ? ["-lm", "-lpthread", "-fsanitize=address"]
      : ["-lm", "-lpthread"],
  });
});

afterAll(async () => {
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

test.runIf(process.platform === "linux")(
  "a throwing option getter aborts the request before the path is touched",
  async () => {
    const { stdout } = await execFileAsync(bin, [scratch]);
    expect(stdout.trim().split("\n")).toEqual([
      // A Buffer payload reads the encoding only in getOptions and writes
      // its own bytes.
      "writeFile reads=2 delivery=callback callback=1 error=- contents=written ok",
      // A string payload reads it again for Buffer.from; that throw is
      // synchronous and leaves the file alone.
      "writeFile reads=3 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "writeFile reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // A truthy non-string third read is not an error for Buffer.from: the
      // string is written with the UTF-8 fallback.
      "writeFile third encoding number reads=3 delivery=callback callback=1 error=- contents=written ok",
      // appendFile copies the enumerable members before writeFile runs, so a
      // Buffer payload reaches a third read and throws synchronously.
      "appendFile reads=3 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "appendFile reads=3 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // writeFile's own getOptions validates the copied encoding even for a
      // byte payload, so a changed third read fails synchronously.
      "appendFile changed encoding reads=3 delivery=threw callback=0 error=The argument 'encoding' is invalid encoding. Received 'bogus' contents=kept ok",
      // Only the first encoding read exempts 'buffer'; a second read that
      // answers it fails assertEncoding after two reads, before copyObject.
      "appendFile second buffer reads=2 delivery=threw callback=0 error=The argument 'encoding' is invalid encoding. Received 'buffer' contents=kept ok",
      "writeFile flag reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // writeFile reads the flag before the flush check and data conversion
      // even for a descriptor, and then ignores its value.
      "writeFile fd flag reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "writeFile fd flag value reads=1 delivery=callback callback=1 error=- contents=written ok",
      // appendFile copies the members once and never rereads the original.
      "appendFile copies options reads=4 delivery=callback callback=1 error=- contents=appended ok",
      // A wider sliced view writes its raw bytes, not one narrowed byte per
      // element.
      "writeFile wide sliced view delivery=callback callback=1 bytes=raw ok",
      // The sync-write and write-stream guards: the option read already
      // threw, and the open must not truncate.
      "writeFileSync guard reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "writeFileFlagsBytes guard reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      "WriteStream guard reads=1 delivery=threw callback=0 error=option getter threw contents=kept ok",
      // rm snapshots the enumerable members in the record's own order before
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
      "rm string options reads=1 delivery=threw callback=0 error=The \"options\" argument must be of type object. Received type string ('utf8') contents=kept ok",
      // readdir reads the encoding twice and releases the retained string on
      // every throwing exit (delta equals the matching control throw's).
      "readdir withFileTypes encoding=latin1 reads=2 delivery=threw callback=0 error=option getter threw strings=released delta=2 control=2 ok",
      "readdir recursive encoding=latin1 reads=2 delivery=threw callback=0 error=option getter threw strings=released delta=2 control=2 ok",
      "readdir withFileTypes encoding=bogus reads=2 delivery=threw callback=0 error=The argument 'encoding' is invalid encoding. Received 'bogus' strings=released delta=3 control=3 ok",
      // The second encoding read answers bogus, so assertEncoding throws
      // before the withFileTypes getter is read.
      "readdir two reads reads=2 withFileTypes-reads=0 delivery=threw callback=0 error=The argument 'encoding' is invalid encoding. Received 'bogus' ok",
      // The request's own encoding read decides the decode: the third answer
      // 'hex' reports a file named A as "41", and a throw there ends the call.
      "readdir third encoding reads=3 delivery=callback callback=1 names=1 first=41 ok",
      "readdir third throw reads=3 delivery=threw callback=0 error=option getter threw ok",
      // Node reads recursive before withFileTypes, so the stateful getter that
      // switches the codec only after the recursive flag is marked leaves the
      // request decoding a file named U+00E9 as hex "c3a9".
      "readdir stateful codec encoding-reads=3 recursive-reads=1 withFileTypes-reads=2 delivery=callback callback=1 names=1 first=c3a9 ok",
      "fs option getter abort checks passed",
    ]);
  },
);
