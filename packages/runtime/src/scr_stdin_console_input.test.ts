// The Windows console raw-input translation, checked on any host: key-down
// characters, the VT sequences libuv emits for keys with no character,
// modifier prefixes, repeats, UTF-16 surrogate handling, and the records
// that must produce no bytes (key-up, unmapped keys, Alt-code compose).
// scr_events.c asserts the virtual-key and control-key constants against
// the Windows SDK at build time.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

test("Windows console records translate to Node's raw stdin bytes", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "scriptc-console-input-"));
  try {
    const binary = join(scratch, "console-input");
    await exec("clang", [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-Werror",
      join(import.meta.dirname, "scr_stdin_console_input.test.c"),
      "-o",
      binary,
    ]);
    const result = await exec(binary);
    expect(result.stdout).toBe("stdin console input checks passed\n");
    expect(result.stderr).toBe("");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
