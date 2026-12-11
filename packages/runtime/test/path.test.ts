import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_path");
const vendorDir = join(testDir, "../vendor/quickjs-ng");

// Compiles the C-side oracle test once. Built with ASan + the RC audit so
// the oracle run also proves the win32 path functions neither leak nor
// double-free across ~38k calls.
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
    vendorDir,
    "-o",
    bin,
    join(testDir, "test_path.c"),
    join(testDir, "../src/scr_path.c"),
    // win32.relative lowercases through the regex unit's case mapping; the
    // regex unit brings scr_assert.c and the vendored engine (regex.test.ts).
    join(testDir, "../src/scr_path_win32_relative.c"),
    join(testDir, "../src/scr_regex.c"),
    join(testDir, "../src/scr_assert.c"),
    join(vendorDir, "libregexp.c"),
    join(vendorDir, "libunicode.c"),
    // join/resolve take a packed string[]; the array module and its own
    // dependencies join the link (the array.test.ts set).
    join(testDir, "../src/scr_string.c"),
    join(testDir, "../src/scr_number.c"),
    join(testDir, "../src/scr_array.c"),
    join(testDir, "../src/scr_context.c"),
    join(testDir, "../src/scr_arena.c"),
    // Checked-value collection equality shares the native JSON value runtime.
    join(testDir, "../src/scr_json.c"),
    join(testDir, "../src/scr_map.c"),
    join(testDir, "../src/scr_union.c"),
    join(testDir, "../src/scr_bigint.c"),
    join(testDir, "../src/scr_closure.c"),
    join(testDir, "../src/scr_bytes.c"),
    join(testDir, "../src/scr_shared.c"),
    join(testDir, "../src/scr_lib.c"),
    join(testDir, "../src/scr_hash.c"),
    join(testDir, "../src/scr_console.c"),
    join(testDir, "../src/scr_url.c"),
    join(testDir, "../src/scr_url_params.c"),
    join(testDir, "../src/scr_error.c"),
    join(testDir, "../src/scr_exception.c"),
    join(testDir, "../src/scr_object.c"),
    join(testDir, "../src/scr_cycle.c"),
    join(testDir, "../src/scr_alloc.c"),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE", "-lm"] : []),
  ]);
});

// Runs against the committed case file (generated once from Node v24's
// path.win32 via gen-path-cases.mjs — see that file to regenerate).
// Covers normalize/join/resolve/relative/dirname/basename/extname/
// isAbsolute/toNamespacedPath over drive-letter roots, UNC and \\?\ / \\.\
// device paths, the Windows reserved device names, mixed separators, and
// a seeded fuzz corpus; the file pins Node's byte-exact answers.
test("path.win32 functions match Node on committed oracle cases", async () => {
  const { stderr } = await execFileAsync(bin, [join(testDir, "path-cases.txt")]);
  expect(stderr.trim()).toMatch(/^(\d+)\/\1 cases passed$/);
});
