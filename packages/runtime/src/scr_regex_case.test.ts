import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native/runtime-inputs.js";
import { buildCFixture } from "../test/build-c.js";

const exec = promisify(execFile);
const runtime = fileURLToPath(new URL(".", import.meta.url));
const vendor = fileURLToPath(new URL("../vendor/quickjs-ng/", import.meta.url));

function hasClang(): boolean {
  try {
    execFileSync("clang", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/* The failing-first sanitized repro for the security finding: a raw-byte
 * string ending in a truncated UTF-8 lead reaches toUpperCase/toLowerCase.
 * The plain lane pins the semantics (a non-scalar decodes as its lead byte);
 * the AddressSanitizer lane proves the decoder never reads past the string. */
for (const lane of [
  { name: "semantics", flags: [] },
  { name: "sanitized", flags: ["-fsanitize=address"] },
]) {
  test.skipIf(!hasClang())(
    `case mapping on raw-byte strings stays in bounds (${lane.name})`,
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "scriptc-regex-case-"));
      try {
        const bin = join(dir, "regex-case");
        await buildCFixture({
          output: bin,
          flags: [
            "-std=c11",
            "-O1",
            "-g",
            "-D_GNU_SOURCE",
            "-I",
            runtime,
            "-I",
            vendor,
            ...lane.flags,
          ],
          sources: [
            join(runtime, "scr_regex_case.test.c"),
            join(runtime, "scr_regex.c"),
            join(runtime, "scr_str_cp.c"),
            join(runtime, "scr_assert.c"),
            ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
            join(vendor, "libregexp.c"),
            join(vendor, "libunicode.c"),
          ],
          libraries: ["-lm", "-lunwind"],
        });
        const result = await exec(bin, [], {
          timeout: 120000,
          env: { ...process.env, ASAN_OPTIONS: "detect_leaks=0" },
        });
        expect(result.stdout).not.toContain("FAILED");
        expect(result.stdout.endsWith("case mapping checks passed\n")).toBe(true);
        expect(result.stderr).not.toContain("AddressSanitizer");
        expect(result.stderr).toBe("");
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    180000,
  );
}
