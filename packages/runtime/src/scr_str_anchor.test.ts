import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* The sparse UTF-16 index and the mixed concatenation live in scr_string.c.
 * The head crosses the index threshold without a gigabyte of bytes, so the
 * case proves the head-seam purge cheaply. */
test.skipIf(process.platform === "win32")(
  "a head-seam fusion in an in-place mixed concat drops the stale index anchors",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-anchor-"));
    try {
      const bin = join(dir, "str-anchor");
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
        join(import.meta.dirname, "scr_str_anchor.test.c"),
        join(import.meta.dirname, "scr_string.c"),
        "-o",
        bin,
      ]);
      const result = await exec(bin, []);
      expect(result.stdout).toBe("head-seam append: length 32770, unit 32769 -> 0xdc00\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
