import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/* A descriptor-relative operation names one entry of the directory it was
 * given. A name carrying a separator or walking up ("../outside.txt") is
 * resolved by openat against the descriptor, so the call would reach outside
 * the directory; scr_fs_dir_escape.test.c checks that the name is refused
 * before the kernel sees it, and that an ordinary child still opens. */
test("a descriptor-relative path cannot walk out of its directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dir-escape-"));
  const bin = join(dir, "dir-escape");
  try {
    await execFileAsync("clang", [
      "-std=c11",
      "-O1",
      "-g",
      "-Wall",
      "-Wextra",
      "-pthread",
      ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
      ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
      join(import.meta.dirname, "scr_fs_dir_escape.test.c"),
      join(import.meta.dirname, "scr_fs_dir_at.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
      ...(process.platform === "linux" ? ["-lm"] : []),
      "-o",
      bin,
    ]);
    const result = await execFileAsync(bin, []);
    expect(result.stdout.trim()).toBe("ok");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 300000);
