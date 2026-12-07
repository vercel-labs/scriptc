import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));

function hasZig(): boolean {
  try {
    execFileSync("zig", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/* Array.prototype.join against Node's maximum string length, forced small
 * (-DSCR_STR_MAX_UNITS=64): a result past it throws Node's catchable
 * RangeError "Invalid string length" and returns the empty string, and the
 * typed string-array join counts UTF-16 units so an astral result whose
 * bytes pass the limit still checks its units. Neither traps. */
test.skipIf(process.platform !== "linux" || process.arch !== "x64" || !hasZig())(
  "a join past Node's maximum length throws its RangeError, never a trap",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-join-limit-"));
    try {
      const bin = join(dir, "join-limit");
      await exec("zig", [
        "cc",
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-D_GNU_SOURCE",
        "-DSCR_STR_MAX_UNITS=64",
        ...[
          join(runtime, "scr_array_join_limit.test.c"),
          ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
          join(runtime, "scr_arr_join_str.c"),
        ],
        "-lm",
        "-lunwind",
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], { timeout: 120000 });
      expect(result.stdout).not.toContain("FAILED");
      expect(result.stdout.endsWith("array join limit checks passed\n")).toBe(true);
      expect(result.stderr).toBe("");
      // A second build narrows the byte capacity too, so the elements' own
      // bytes size the result past it while only the unit count is over:
      // the preallocation must not trap before the RangeError.
      const capBin = join(dir, "join-element-cap");
      await exec("zig", [
        "cc",
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-D_GNU_SOURCE",
        "-DSCR_STR_MAX_UNITS=64",
        "-DSCR_STR_MAX_CAP=200",
        "-DSCR_TEST_ELEMENT_CAP",
        ...[
          join(runtime, "scr_array_join_limit.test.c"),
          ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
          join(runtime, "scr_arr_join_str.c"),
        ],
        "-lm",
        "-lunwind",
        "-o",
        capBin,
      ]);
      const capped = await exec(capBin, [], { timeout: 120000 });
      expect(capped.stdout).not.toContain("FAILED");
      expect(capped.stdout).toContain("element capacity over: RangeError");
      expect(capped.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300000,
);
