// The Windows console input modes process.stdin.setRawMode assigns, checked
// on any host: Node's setRawMode(true) is libuv's UV_TTY_MODE_RAW_VT
// (ENABLE_WINDOW_INPUT | ENABLE_VIRTUAL_TERMINAL_INPUT, retried without the
// VT flag on consoles that reject it), and setRawMode(false) is
// UV_TTY_MODE_NORMAL (the cooked trio). The value constants are wincon.h's;
// scr_lib.c's Windows arm asserts them against the SDK's names at build time.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const exec = promisify(execFile);

test("setRawMode assigns Node's Windows console input modes", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "scriptc-stdin-mode-"));
  try {
    const binary = join(scratch, "stdin-mode");
    await exec("clang", [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-Werror",
      join(import.meta.dirname, "scr_stdin_mode.test.c"),
      "-o",
      binary,
    ]);
    const result = await exec(binary);
    expect(result.stdout).toBe("stdin console mode checks passed\n");
    expect(result.stderr).toBe("");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
