import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_intl_keyword");

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_intl_keyword.c")],
    // AddressSanitizer proves the boundary cases write nothing past the
    // buffer: the pre-fix code terminated a value of exactly the buffer's
    // capacity at index capacity.
    flags: [
      "-std=c11",
      "-O1",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-fsanitize=address",
      "-I",
      join(testDir, "../src"),
    ],
  });
});

test("a keyword value at or over the buffer capacity is never terminated or read", async () => {
  const { stdout } = await execFileAsync(bin, []);
  expect(stdout.trim()).toBe("intl keyword buffer checks passed");
});
