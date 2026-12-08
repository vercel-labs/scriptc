import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* The growth policy and the range check live in scr_string.h and
 * scr_string.c; only those two are reachable, so unused sections are dropped
 * and the link needs nothing else from the runtime. The limits are a few
 * dozen bytes, so the case proves the exact clamp and the catchable
 * RangeError without allocating a gigabyte. */
test.skipIf(process.platform === "win32")(
  "the builder growth policy clamps at SCR_STR_MAX_CAP and throws a catchable RangeError past it",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-grow-"));
    try {
      const bin = join(dir, "str-grow");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-Wno-unused-parameter",
        "-ffunction-sections",
        "-fdata-sections",
        ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
        process.platform === "darwin" ? "-Wl,-dead_strip" : "-Wl,--gc-sections",
        join(import.meta.dirname, "scr_str_grow.test.c"),
        join(import.meta.dirname, "scr_string.c"),
        "-o",
        bin,
      ]);
      const result = await exec(bin, []);
      expect(result.stdout).toBe(
        "near the cap: 0x40000000 + 1 -> 0x40000001, 0x3fffffff -> 0x7fffffff\n" +
          'past the cap: RangeError "Invalid string length"\n',
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
