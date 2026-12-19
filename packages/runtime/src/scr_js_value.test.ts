import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

let dir = "";
let bin = "";

/* Both lanes build with the reference-count audit: an append that loses a
 * reference on its throw path, or that appends to a string it does not own
 * alone, shows up as a count the audit cannot reclaim. Under SCRIPTC_SAN the
 * build adds ASan and UBSan, which also catch a use of the head after the
 * move consumed it. */
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-js-value-"));
  bin = join(dir, "js-value");
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-g",
    "-Wall",
    "-Wextra",
    "-pthread",
    "-DSCR_RC_AUDIT",
    ...(sanitize ? ["-fsanitize=address,undefined"] : []),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    join(import.meta.dirname, "scr_js_value.test.c"),
    ...[...EXECUTABLE_RUNTIME_SOURCES, "scr_js_value.c", "scr_symbol.c", "scr_assert.c"].map(
      (name) => join(import.meta.dirname, name),
    ),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
}, 600000);

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

const cases = [
  "object-value-of",
  "object-to-string",
  "bigint-suffix",
  "symbol-suffix",
  "value-of-throws",
  "primitive-suffixes",
  "append-in-place",
  "adopt-unboxes",
  "box-append-in-place",
  "box-shared-copies",
  "box-general",
  "box-self-append",
  "box-shared-short-strings",
  "box-surrogate-seam",
];

test.skipIf(process.platform === "win32").each(cases)(
  "%s appends the suffix and keeps every reference owned",
  async (name) => {
    const result = await execFileAsync(bin, [name], { timeout: 120000 });
    expect(result.stdout).toBe(`${name} ok\n`);
    expect(result.stderr).toBe("");
  },
);
