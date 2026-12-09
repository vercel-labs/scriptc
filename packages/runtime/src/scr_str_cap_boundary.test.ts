import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));

/* A reduced SCR_STR_MAX_CAP=200 keeps the boundary case small: 196 ASCII
 * bytes, a lone high surrogate and a lone low surrogate fuse to exactly the
 * cap. Both scr_str_replace_bytes and the JSON buffer's scr_jb_write must
 * count that fused width before refusing the append. */
test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "a surrogate seam at the reduced cap is fused instead of refused",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cap-boundary-"));
    try {
      const bin = join(dir, "str-cap-boundary");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-D_GNU_SOURCE",
        "-DSCR_STR_MAX_CAP=200",
        ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
        join(runtime, "scr_arr_join_str.c"),
        join(runtime, "scr_str_cap_boundary.test.c"),
        "-lm",
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], { timeout: 120000 });
      expect(result.stdout).toBe(
        "replace bytes fused at cap: ok\n" +
          "replace bytes over cap throws: ok\n" +
          "json write fused at cap: ok\n" +
          "json finish keeps fused pair: ok\n" +
          "json write over cap throws: ok\n" +
          "string cap boundary checks passed\n",
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300000,
);
