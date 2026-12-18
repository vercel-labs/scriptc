import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");
const bin = join(testDir, "build", "test_mime");

const RUNTIME_SOURCES = [
  "scr_mime.c",
  "scr_json.c",
  "scr_dyn_handle.c",
  "scr_dyn_handle_class.c",
  "scr_bigint.c",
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
  "scr_lib.c",
  "scr_hash.c",
  "scr_bytes.c",
  "scr_shared.c",
  "scr_url.c",
  "scr_url_params.c",
  "scr_path.c",
  "scr_context.c",
].map((f) => join(srcDir, f));

// Compiled with ASan + the RC audit: a clean exit also covers the parsed
// MIMEType/MIMEParams handle ownership.
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-fsanitize=address",
    "-DSCR_RC_AUDIT",
    "-I",
    srcDir,
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    "-o",
    bin,
    join(testDir, "test_mime.c"),
    ...RUNTIME_SOURCES,
    ...(process.platform === "linux" ? ["-lm"] : []),
  ]);
});

test("mime params parse ignores text after a quoted value up to the next ';'", async () => {
  const { stdout } = await execFileAsync(bin);
  expect(stdout).toBe("6/6 checks passed\n");
});
