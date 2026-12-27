import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

test("jsval relational comparison keeps primitive operands unboxed", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "scriptc-js-compare-"));
  const testDir = import.meta.dirname;
  const runtimeSrc = join(testDir, "../src");
  const binary = join(scratch, "js-compare");
  const sources = [
    "scr_js_value.c",
    "scr_json.c",
    "scr_record_source_get.c",
    "scr_string.c",
    "scr_array.c",
    "scr_arena.c",
    "scr_map.c",
    "scr_exception.c",
    "scr_error.c",
    "scr_number.c",
    "scr_console.c",
    "scr_closure.c",
    "scr_object.c",
    "scr_union.c",
    "scr_cycle.c",
    "scr_alloc.c",
    "scr_context.c",
    "scr_lib.c",
    "scr_hash.c",
    "scr_bytes.c",
    "scr_shared.c",
    "scr_bigint.c",
    "scr_url.c",
    "scr_url_params.c",
    "scr_path.c",
  ];
  try {
    await exec(
      "clang",
      [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-fsanitize=address,undefined",
        "-DSCR_RC_AUDIT",
        "-I",
        runtimeSrc,
        "-o",
        binary,
        join(testDir, "test_js_compare.c"),
        ...sources.map((file) => join(runtimeSrc, file)),
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
      ],
      { maxBuffer: 64 << 20 },
    );
    const { stdout, stderr } = await exec(binary, [], {
      env: {
        ...process.env,
        // Darwin has no LSan, so leak detection is a Linux-only check.
        ASAN_OPTIONS: `detect_leaks=${process.platform === "linux" ? "1" : "0"}:halt_on_error=1`,
        UBSAN_OPTIONS: "halt_on_error=1",
      },
    });
    expect(stderr).toBe("");
    expect(stdout.trim()).toMatch(/^(\d+)\/\1 cases passed$/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
