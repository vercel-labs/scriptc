import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { buildCFixture } from "./build-c.js";

const execFileAsync = promisify(execFile);
const testDir = import.meta.dirname;
const bin = join(testDir, "build", "test_intl_icu_package");

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  await buildCFixture({
    output: bin,
    sources: [join(testDir, "test_intl_icu_package.c")],
    flags: ["-std=c11", "-O1", "-Wall", "-Wextra", "-Werror", "-I", join(testDir, "../src")],
  });
});

test("the darwin pack refuses a crafted entry that starts at the file's end", async () => {
  const { stdout } = await execFileAsync(bin, []);
  expect(stdout.trim()).toBe("intl icu package checks passed");
});
