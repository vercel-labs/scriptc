import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_to_primitive_kinds");

// Compiles the C-side oracle test once. Built with ASan so the conversion
// paths are checked for use-after-free and double-free; the RC audit is left
// out because the call path interns the call name and the symbol's text for
// the process (see the fixture's header comment).
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-fsanitize=address",
    "-I",
    join(testDir, "../src"),
    "-o",
    bin,
    join(testDir, "test_to_primitive_kinds.c"),
    join(testDir, "../src/scr_json.c"),
    // scr_json's dynamic-value release goes through the consumer-ops hook
    // #4914 added, whose default lives in scr_context.c.
    join(testDir, "../src/scr_context.c"),
    join(testDir, "../src/scr_dyn_class_test.c"),
    join(testDir, "../src/scr_bigint.c"),
    join(testDir, "../src/scr_string.c"),
    join(testDir, "../src/scr_array.c"),
    join(testDir, "../src/scr_arena.c"),
    join(testDir, "../src/scr_map.c"),
    join(testDir, "../src/scr_exception.c"),
    join(testDir, "../src/scr_error.c"),
    join(testDir, "../src/scr_number.c"),
    join(testDir, "../src/scr_console.c"),
    join(testDir, "../src/scr_closure.c"),
    join(testDir, "../src/scr_object.c"),
    join(testDir, "../src/scr_union.c"),
    join(testDir, "../src/scr_cycle.c"),
    join(testDir, "../src/scr_alloc.c"),
    join(testDir, "../src/scr_lib.c"),
    join(testDir, "../src/scr_hash.c"),
    join(testDir, "../src/scr_url.c"),
    join(testDir, "../src/scr_url_params.c"),
    join(testDir, "../src/scr_path.c"),
    join(testDir, "../src/scr_bytes.c"),
    join(testDir, "../src/scr_shared.c"),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
  ]);
});

// ToPrimitive reads Symbol.toPrimitive once for every object-like kind the
// checked-dynamic tree holds — plain objects, arrays, byte views, functions
// and native handles — and the ordinary rendering follows when it is absent.
test("ToPrimitive consults Symbol.toPrimitive across every object-like kind", async () => {
  const { stdout, stderr } = await execFileAsync(bin, [], { maxBuffer: 16 << 20 });
  expect(stdout).not.toContain("FAIL ");
  expect(stdout.trim().endsWith("checks passed")).toBe(true);
  expect(stderr).toBe("");
});
