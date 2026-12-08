import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

/* The seam-aware width accounting and the fused write live in scr_string.h
 * and scr_string.c; only the WTF-8 helpers are reachable, so unused
 * sections are dropped and the link needs nothing else from the runtime.
 * The limits are a few bytes, so the case proves the fused width and the
 * exact clamp without allocating a gigabyte. */
test.skipIf(process.platform === "win32")(
  "a surrogate seam costs the pair's four bytes, so the width check admits a fused result at the cap",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cap-"));
    try {
      const bin = join(dir, "str-cap");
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
        join(import.meta.dirname, "scr_str_cap.test.c"),
        join(import.meta.dirname, "scr_string.c"),
        "-o",
        bin,
      ]);
      const result = await exec(bin, []);
      expect(result.stdout).toBe(
        "seam width: high+low takes 4 bytes, not 6; a limit of the fused width admits it\n" +
          "fused write: the pair is U+10000 (4 bytes)\n",
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
