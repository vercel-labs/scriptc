import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_brand_methods");

// Six method names for one handle tag: a table that stops growing at four is
// written past its end. Built with ASan so that write is a failure rather
// than quiet corruption. The audit build also counts the table's bytes, so
// the test can check that the thread-exit hook releases it.
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-fsanitize=address",
    "-DSCR_RC_AUDIT",
    "-o",
    bin,
    join(testDir, "test_brand_methods.c"),
    join(testDir, "../src/scr_inspect.c"),
    join(testDir, "../src/scr_util_style.c"),
    join(testDir, "../src/scr_json.c"),
    join(testDir, "../src/scr_bigint.c"),
    join(testDir, "../src/scr_map.c"),
    join(testDir, "../src/scr_union.c"),
    join(testDir, "../src/scr_closure.c"),
    join(testDir, "../src/scr_string.c"),
    join(testDir, "../src/scr_number.c"),
    join(testDir, "../src/scr_array.c"),
    join(testDir, "../src/scr_arena.c"),
    join(testDir, "../src/scr_bytes.c"),
    join(testDir, "../src/scr_shared.c"),
    join(testDir, "../src/scr_lib.c"),
    join(testDir, "../src/scr_hash.c"),
    join(testDir, "../src/scr_console.c"),
    join(testDir, "../src/scr_path.c"),
    join(testDir, "../src/scr_url.c"),
    join(testDir, "../src/scr_url_params.c"),
    join(testDir, "../src/scr_error.c"),
    join(testDir, "../src/scr_exception.c"),
    join(testDir, "../src/scr_object.c"),
    join(testDir, "../src/scr_cycle.c"),
    join(testDir, "../src/scr_alloc.c"),
    join(testDir, "../src/scr_async.c"),
    join(testDir, "../src/scr_context.c"),
    join(testDir, "../src/scr_bytes_io.c"),
    join(testDir, "../src/scr_fs_bytes_write.c"),
    join(testDir, "../src/scr_fs_flags.c"),
    join(testDir, "../src/scr_fs_cp.c"),
    "-DSCR_FS_FLAGS",
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
  ]);
});

test("a brand-method table grows past four entries and the thread exit frees it", async () => {
  const { stdout, stderr } = await execFileAsync(bin, []);
  expect(stderr).toBe("");
  expect(stdout.trimEnd()).toBe("brand methods ok");
});
