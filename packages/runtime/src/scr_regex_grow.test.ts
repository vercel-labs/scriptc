import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* The reservation lives in scr_regex.c and the string block it grows in
 * scr_string.c; unused sections are dropped, so the check manipulates the
 * cap with a few bytes instead of allocating a gigabyte. */
test.skipIf(process.platform === "win32")(
  "the regex replacer reservation rejects only actual result bytes past SCR_STR_MAX_CAP",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-regex-grow-"));
    try {
      const bin = join(dir, "regex-grow");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-Wno-unused-parameter",
        "-Wno-missing-field-initializers",
        "-ffunction-sections",
        "-fdata-sections",
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        "-I",
        import.meta.dirname,
        "-I",
        join(import.meta.dirname, "..", "vendor", "quickjs-ng"),
        process.platform === "darwin" ? "-Wl,-dead_strip" : "-Wl,--gc-sections",
        join(import.meta.dirname, "scr_regex_grow.test.c"),
        join(import.meta.dirname, "scr_regex.c"),
        join(import.meta.dirname, "scr_string.c"),
        join(import.meta.dirname, "scr_alloc.c"),
        "-lm",
        "-o",
        bin,
      ]);
      const result = await exec(bin, []);
      expect(result.stdout).toBe('regex reserve: lost=1, RangeError "Invalid string length"\n');
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
