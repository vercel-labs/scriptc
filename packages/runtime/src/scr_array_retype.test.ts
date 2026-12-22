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
  dir = await mkdtemp(join(tmpdir(), "scriptc-array-retype-"));
  bin = join(dir, "array-retype");
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-g",
    "-Wall",
    "-Wextra",
    "-pthread",
    ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
    ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
    join(import.meta.dirname, "scr_array_retype.test.c"),
    ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
    ...(process.platform === "linux" ? ["-lm"] : []),
    "-o",
    bin,
  ]);
}, 300000);

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

/* scr_arr_retype_ops keeps the array's storage flags: push-past-capacity
 * followed by a retype and further pushes/reads, and the same where the new
 * element ops spill to the array's extended form. Under SCRIPTC_SAN the
 * build is sanitized (ASan/UBSan plus the RC audit), so a dropped
 * SCR_ARR_HAS_EXT is a report instead of silent corruption. */
test("retyping an array keeps its storage flags through further pushes and reads", async () => {
  const result = await execFileAsync(bin, [], { timeout: 120000 });
  expect(result.stdout).not.toContain("FAILED");
  expect(result.stdout.endsWith("array retype checks passed\n")).toBe(true);
  expect(result.stderr).toBe("");
});
