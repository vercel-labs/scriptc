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

/* With SCR_STR_MAX_CAP=200, two 190-byte replacements overflow the result.
 * The second append leaves the RangeError pending; the third match's
 * callback must not run, and the error must not be replaced. */
test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "a regex replacer callback stops on the cap instead of running later side effects",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-regex-callback-cap-"));
    try {
      const bin = join(dir, "regex-callback-cap");
      await exec("clang", [
        "-std=c11",
        "-O1",
        "-Wall",
        "-Wextra",
        "-D_GNU_SOURCE",
        "-DSCR_STR_MAX_CAP=200",
        "-I",
        join(runtime, "..", "vendor", "quickjs-ng"),
        ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
        join(runtime, "scr_arr_join_str.c"),
        join(runtime, "scr_regex.c"),
        join(runtime, "scr_assert.c"),
        join(runtime, "..", "vendor", "quickjs-ng", "libregexp.c"),
        join(runtime, "..", "vendor", "quickjs-ng", "libunicode.c"),
        join(runtime, "scr_regex_callback_cap.test.c"),
        "-lm",
        "-o",
        bin,
      ]);
      const result = await exec(bin, [], { timeout: 120000 });
      expect(result.stdout).toBe("callback runs: 2\ncallback stopped on cap: ok\n");
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  300000,
);
