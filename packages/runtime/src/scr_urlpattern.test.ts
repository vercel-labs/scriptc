import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const src = import.meta.dirname;
const vendor = join(src, "../vendor/quickjs-ng");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/* The units a program that uses URLPattern links beside it: the regex engine
 * a component pattern is compiled through, with the vendor sources it is
 * built from, and the assert unit that engine reports through with the
 * inspect unit that unit formats with. The white-box fixture includes
 * scr_urlpattern.c itself. */
const SUPPORT_SOURCES = [
  "scr_regex.c",
  "scr_glob.c",
  "scr_path_win32_relative.c",
  "scr_assert.c",
  "scr_inspect.c",
  "scr_console_native.c",
  "scr_util_style.c",
];
const VENDOR_SOURCES = ["libregexp.c", "libunicode.c"];

test("the duplicate-name set's work grows with the number of names", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-urlpattern-names-"));
  const bin = join(dir, "urlpattern-names");
  try {
    await exec("clang", [
      "-std=c11",
      // The sanitized lane builds the whole runtime with ASan/UBSan, where
      // -O1 turned a build that takes seconds into minutes; the test checks
      // the set's counters, not codegen, so every assertion survives -O0.
      sanitize ? "-O0" : "-O1",
      "-Wall",
      "-Wextra",
      "-DSCR_URLPATTERN_TEST_HOOKS",
      ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
      "-I",
      src,
      "-I",
      vendor,
      join(src, "scr_urlpattern.test.c"),
      ...[...EXECUTABLE_RUNTIME_SOURCES, ...SUPPORT_SOURCES]
        .filter((name) => name !== "scr_urlpattern.c")
        .map((name) => join(src, name)),
      ...VENDOR_SOURCES.map((name) => join(vendor, name)),
      ...(process.platform === "linux" ? ["-lm"] : []),
      "-o",
      bin,
    ]);
    const result = await exec(bin, []);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain("FAILED");
    expect(result.stdout).toMatch(/^1000 names: \d+ probes, \d+ moved$/m);
    expect(result.stdout).toMatch(/^4000 names: \d+ probes, \d+ moved$/m);
    expect(result.stdout).toMatch(/^scaling 1000 to 4000: linear$/m);
    expect(result.stdout).toMatch(/^4000 names cost at most 16 per name: yes$/m);
    expect(result.stdout).toMatch(/^repeat of g7 after 200 names: duplicate$/m);
    expect(result.stdout.endsWith("urlpattern name set checks passed\n")).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
