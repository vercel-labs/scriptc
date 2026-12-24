import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* scr_string.c links the core runtime units; this is the set its other
 * dependants (scr_assert.test.ts, scr_exception.test.ts) build. */
const sources = [
  "scr_string.test.c",
  "scr_string.c",
  "scr_number.c",
  "scr_bigint.c",
  "scr_array.c",
  "scr_arena.c",
  "scr_bytes.c",
  "scr_shared.c",
  "scr_bytes_io.c",
  "scr_fs_cp.c",
  "scr_map.c",
  "scr_closure.c",
  "scr_object.c",
  "scr_union.c",
  "scr_exception.c",
  "scr_unwind.c",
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
  "scr_cycle.c",
  "scr_alloc.c",
];

// The sanitizer build (ASan + UBSan + the RC audit) makes a wrong retain or
// release fatal and proves the trim fast paths allocate only what they must.
// The cases pin Node's verdicts for trim, trimStart, trimEnd, startsWith and
// endsWith, including the Unicode whitespace set, astral positions and the
// needles that match half of a surrogate pair.
test("trim and from-position checks hold Node's verdicts", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "scriptc-string-"));
  const src = import.meta.dirname;
  const binary = join(scratch, "trim");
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
      ...sources.map((file) => join(src, file)),
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
    ]);
    const result = await exec(binary, [], {
      env: {
        ...process.env,
        ASAN_OPTIONS: "detect_leaks=0:halt_on_error=1",
        UBSAN_OPTIONS: "halt_on_error=1",
      },
    });
    expect(result.stdout).toBe("string trim and from-position checks passed\n");
    expect(result.stderr).toBe("");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
