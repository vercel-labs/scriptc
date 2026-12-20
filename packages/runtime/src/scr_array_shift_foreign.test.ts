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

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-array-shift-foreign-"));
  bin = join(dir, "array-shift-foreign");
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-g",
    "-Wall",
    "-Wextra",
    "-pthread",
    ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    join(import.meta.dirname, "scr_array_shift_foreign.test.c"),
    ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
}, 300000);

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

/* scr_arr_shift_state moves a narrow array's foreign payload out of its
 * dense slot; the payload's out-of-line token has to come back with it. The
 * queue holds eight elements through 400 shifts, so the vector stays bounded
 * by the peak occupancy instead of growing once per shift. Under SCRIPTC_SAN
 * the build is sanitized (ASan/UBSan plus the RC audit), so a payload the
 * shift released early, or one released twice, is a report rather than
 * silent corruption. */
test("shifting foreign elements out of a narrow array recycles their tokens", async () => {
  const result = await execFileAsync(bin, [], { timeout: 120000 });
  expect(result.stdout).not.toContain("FAILED");
  expect(result.stdout).toContain("foreign tokens in flight: 8 of 400 shifts");
  expect(result.stdout.endsWith("array shift foreign checks passed\n")).toBe(true);
  expect(result.stderr).toBe("");
});
