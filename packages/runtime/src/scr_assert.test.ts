import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

// The sanitizer build (ASan + UBSan + the RC audit) makes a released dyn
// node a real free, so a stale read of an element a getter released mid-walk
// faults there. The run checks the covered cases; it is not a memory-safety
// proof, and leak detection is disabled (ASAN_OPTIONS=detect_leaks=0).
test("deep comparisons hold Node's verdict when a getter mutates a container", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "scriptc-assert-"));
  const src = import.meta.dirname;
  const binary = join(scratch, "assert-deep-mutation");
  try {
    await exec("clang", [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-fsanitize=address,undefined",
      "-DSCR_RC_AUDIT",
      "-I",
      src,
      "-o",
      binary,
      ...[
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
      ].map((file) => join(src, file)),
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
    ]);
    const result = await exec(binary, [], {
      env: {
        ...process.env,
        ASAN_OPTIONS: "detect_leaks=0:halt_on_error=1",
        UBSAN_OPTIONS: "halt_on_error=1",
      },
    });
    expect(result.stdout).toBe("assert deep-eq mutation checks passed\n");
    expect(result.stderr).toBe("");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
