import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* The character append and its range check live in scr_string.c. Only that
 * translation unit is linked, so unused sections are dropped and the case
 * proves the pending RangeError without allocating a huge head. */
test.skipIf(process.platform === "win32")(
  "a character append past SCR_STR_MAX_CAP raises the catchable RangeError",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-char-code-"));
    try {
      const bin = join(dir, "str-char-code");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-Wno-unused-parameter",
        "-ffunction-sections",
        "-fdata-sections",
        // The audit lane compiles the runtime with the system allocator, so
        // the small-allocator's units (scr_alloc.c) stay out of this link.
        "-DSCR_RC_AUDIT",
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        process.platform === "darwin" ? "-Wl,-dead_strip" : "-Wl,--gc-sections",
        join(import.meta.dirname, "scr_str_char_code.test.c"),
        join(import.meta.dirname, "scr_string.c"),
        "-o",
        bin,
      ]);
      const result = await exec(bin, []);
      expect(result.stdout).toBe(
        'char-code append past the cap: RangeError "Invalid string length"\n',
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
