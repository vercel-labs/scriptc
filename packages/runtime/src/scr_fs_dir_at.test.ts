import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

/* The directory-descriptor operations resolve every child inside a descriptor
 * rather than through a path, so a link at a child's name is refused and a
 * directory replaced after it was opened is no longer the one whose names
 * come back. scr_fs_dir_at.test.c walks both, plus the refusal of "." and
 * "..". Under SCRIPTC_SAN the build is sanitized, which turns a descriptor or
 * a string the checks release twice into a report instead of silent
 * corruption. */
test("directory descriptors resolve children inside the directory they name", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dir-at-"));
  const bin = join(dir, "dir-at");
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
      join(import.meta.dirname, "scr_fs_dir_at.test.c"),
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
