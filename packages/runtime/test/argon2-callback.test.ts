import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_argon2_callback");

const runtimeSources = [
  "scr_json.c",
  "scr_dyn_class_test.c",
  "scr_bigint.c",
  "scr_string.c",
  "scr_array.c",
  "scr_context.c",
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
  "scr_url.c",
  "scr_url_params.c",
  "scr_path.c",
  "scr_bytes.c",
  "scr_shared.c",
  "scr_inspect.c",
  "scr_util_style.c",
  // The unit under test, built with the derive-entry hook the test reads.
  "scr_argon2.c",
];

// Compiled once with ASan + the RC audit: a clean exit also proves the
// refused callback path releases the owned plan buffers it never hashes.
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-Wno-missing-field-initializers",
    "-fsanitize=address,undefined",
    "-DSCR_RC_AUDIT",
    "-DSCR_ARGON2_TEST_HOOKS",
    "-I",
    join(testDir, "../src"),
    "-o",
    bin,
    join(testDir, "test_argon2_callback.c"),
    ...runtimeSources.map((source) => join(testDir, "../src", source)),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
  ]);
}, 300_000);

test("argon2 callback: a non-function callback is refused before the derivation", async () => {
  const { stderr } = await execFileAsync(bin, [], {
    env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
  });
  expect(stderr.trim().split("\n").pop()).toMatch(/^(\d+)\/\1 cases passed$/);
});
