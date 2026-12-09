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

/* The optional code-point unit against CPython's str behaviour and Go's
 * utf8.DecodeRuneInString, including astral characters and invalid bytes. */
test("code-point and byte string operations match the reference semantics", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-str-cp-"));
  try {
    const bin = join(dir, "strcp");
    await exec("zig", [
      "cc",
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-D_GNU_SOURCE",
      join(runtime, "scr_str_cp.test.c"),
      join(runtime, "scr_str_cp.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
      "-lm",
      "-lunwind",
      "-o",
      bin,
    ]);
    const result = await exec(bin, [], { timeout: 120000 });
    expect(result.stdout).not.toContain("FAILED");
    expect(result.stdout.endsWith("string code-point checks passed\n")).toBe(true);
    expect(result.stderr).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 180000);
