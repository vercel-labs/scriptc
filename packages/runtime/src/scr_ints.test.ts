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

/* Native i64/u64 payload access and radix formatting (scr_ints.c): raw slot
 * bits survive box, union and array round trips, and the decimal/radix
 * output matches the exact 64-bit value. The unit is optional, so this
 * build names it explicitly beside the base executable sources. */
test("native integer payloads and formatting keep their exact bits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ints-"));
  try {
    const bin = join(dir, "ints");
    await exec("zig", [
      "cc",
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-D_GNU_SOURCE",
      join(runtime, "scr_ints.test.c"),
      join(runtime, "scr_ints.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
      "-lm",
      "-lunwind",
      "-o",
      bin,
    ]);
    const result = await exec(bin, [], { timeout: 120000 });
    expect(result.stdout).not.toContain("FAILED");
    expect(result.stdout.endsWith("ints checks passed\n")).toBe(true);
    expect(result.stderr).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 180000);
