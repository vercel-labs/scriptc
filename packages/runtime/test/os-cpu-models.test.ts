import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_os_cpu_models");

// The os.cpus() model table keeps each distinct model in its own slot and
// never indexes past the last one; ASan catches a scan that steps out.
beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await execFileAsync("clang", [
    "-std=c11",
    "-O1",
    "-Wall",
    "-Wextra",
    "-fsanitize=address,undefined",
    "-I",
    join(testDir, "../src"),
    "-o",
    bin,
    join(testDir, "test_os_cpu_models.c"),
    join(testDir, "../src/scr_os.test.c"),
  ]);
});

test("os.cpus model slots stay distinct and inside the table", async () => {
  const { stdout } = await execFileAsync(bin, [], {
    env: { ...process.env, UBSAN_OPTIONS: "halt_on_error=1" },
  });
  expect(stdout).toBe("os cpu model checks passed\n");
});
