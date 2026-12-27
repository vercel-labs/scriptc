import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const srcDir = join(testDir, "../src");

// scr_qs.c's link closure: the string, map, array and JSON value runtime it
// parses into, plus the url and path modules scr_lib.c references.
const RUNTIME_SOURCES = [
  "scr_qs.c",
  "scr_string.c",
  "scr_map.c",
  "scr_array.c",
  "scr_context.c",
  "scr_arena.c",
  "scr_json.c",
  "scr_bigint.c",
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
  "scr_path.c",
  "scr_url.c",
  "scr_url_params.c",
].map((f) => join(srcDir, f));

// Compiles and runs the C-side oracle test for parse's sep/eq scan under
// ASan + the RC audit: the scan builds UTF-16 code-unit buffers when a
// separator is not ASCII, so the parsed key/value strings also prove that
// path neither leaks nor double-frees. Node v24 is the oracle for every
// case in test_qs_parse.c: characters sharing a UTF-8 lead byte ('é' C3 A9,
// 'è' C3 A8) stay distinct code units and must not steal each other's
// prefix, a query that ends inside a UTF-8 sequence decodes no byte past it,
// and the ASCII fast path is unchanged. -DSCR_QS_TEST adds the count of the
// units the wide scan decoded, which the pair budget must still bound, and
// its largest unit window, which finished pairs must not grow.
test("querystring.parse scans non-ASCII separators by UTF-16 code units", async () => {
  const buildDir = join(testDir, "build");
  await mkdir(buildDir, { recursive: true });
  const bin = join(buildDir, "test_qs_parse");
  await execFileAsync(
    "clang",
    [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-fsanitize=address",
      "-DSCR_RC_AUDIT",
      "-DSCR_QS_TEST",
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
      "-o",
      bin,
      join(testDir, "test_qs_parse.c"),
      ...RUNTIME_SOURCES,
      ...(process.platform === "linux" ? ["-lm"] : []),
    ],
    { maxBuffer: 64 << 20 },
  );
  const { stdout, stderr } = await execFileAsync(bin, [], { maxBuffer: 16 << 20 });
  expect(stderr.trim()).toBe("");
  expect(stdout.trim()).toBe("21/21 cases passed");
}, 120_000);
