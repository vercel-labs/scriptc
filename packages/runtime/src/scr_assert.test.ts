import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

const sources = [
  "scr_assert.test.c",
  "scr_assert.c",
  "scr_number.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_array.c",
  "scr_arena.c",
  "scr_bytes.c",
  "scr_shared.c",
  "scr_bytes_io.c",
  "scr_fs_cp.c",
  "scr_map.c",
  "scr_closure.c",
  "scr_ffi.c",
  "scr_object.c",
  "scr_union.c",
  "scr_exception.c",
  "scr_error.c",
  "scr_console.c",
  "scr_lib.c",
  "scr_hash.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_path.c",
  "scr_json.c",
  "scr_async.c",
  "scr_context.c",
  "scr_child.c",
  "scr_cycle.c",
  "scr_alloc.c",
];

/* The JavaScript object model build stores an element past an array's dense
 * prefix in the array's own property table, which is the sparse shape the
 * cases compare. That build needs the unit that installs the handle-property
 * hooks scr_json.c consults, the dyn-invoke unit the hooks read through, and
 * the async-dyn unit the invoke unit links; dead-section elimination keeps
 * the functions the test never reaches out of the link. */
const objectModelSources = ["scr_dyn_handle_props.c", "scr_dyn_invoke.c", "scr_async_dyn.c"];

const sanitizerOptions = {
  ASAN_OPTIONS: "detect_leaks=0:halt_on_error=1",
  UBSAN_OPTIONS: "halt_on_error=1",
};

/* Compiles `files` with the sanitizers plus the RC audit, runs the binary,
 * and answers its output. */
async function buildAndRun(scratch: string, name: string, files: string[], extraFlags: string[]) {
  const src = import.meta.dirname;
  const binary = join(scratch, name);
  await exec("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-fsanitize=address,undefined",
    "-DSCR_RC_AUDIT",
    ...extraFlags,
    "-I",
    src,
    "-o",
    binary,
    ...files.map((file) => join(src, file)),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
  ]);
  return exec(binary, [], { env: { ...process.env, ...sanitizerOptions } });
}

// The sanitizer build (ASan + UBSan + the RC audit) makes a released dyn
// node a real free, so a stale read of an element a getter released mid-walk
// faults there. The run checks the covered cases; it is not a memory-safety
// proof, and leak detection is disabled (ASAN_OPTIONS=detect_leaks=0).
test("deep comparisons hold Node's verdict when a getter mutates a container", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "scriptc-assert-"));
  try {
    const result = await buildAndRun(scratch, "assert-deep-mutation", sources, []);
    expect(result.stdout).toBe("assert deep-eq mutation checks passed\n");
    expect(result.stderr).toBe("");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

// The same cases in the JavaScript object model build, where an array's
// logical length can sit far past its stored elements. A sparse array with a
// length of 1e9 and two stored elements decides every case at that length,
// and the run holds the verdicts Node answers for the same shape.
test.skipIf(process.platform === "win32")(
  "deep comparisons enumerate a sparse array's stored keys, not its length",
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "scriptc-assert-object-model-"));
    // The object model build's link drops the functions no reachable code
    // calls; the section flags are the ELF and Mach-O spellings of that.
    const deadSections = [
      "-ffunction-sections",
      "-fdata-sections",
      process.platform === "darwin" ? "-Wl,-dead_strip" : "-Wl,--gc-sections",
    ];
    try {
      const result = await buildAndRun(
        scratch,
        "assert-deep-mutation-object-model",
        [...sources, ...objectModelSources],
        ["-DSCR_JS_OBJECT_MODEL", ...deadSections],
      );
      expect(result.stdout).toBe("assert deep-eq mutation checks passed\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
