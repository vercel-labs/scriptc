/* Capture group names are validated while a component's pattern is parsed,
 * before the regex engine rejects the pattern for its capture count, so the
 * fixture's patterns with thousands of groups pass through the duplicate-name
 * check. The fixture prints each attempt's outcome and this test compares
 * them: a repeated name is a TypeError, including one within the capture
 * limit, and the accepted pattern keeps the names it matches by. The check's
 * cost is measured by the runtime's white-box name-set test, which counts the
 * set's work at two sizes; this test runs the pattern path under ASan and the
 * runtime RC audit. */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const run = promisify(execFile);
const fixture = join(import.meta.dirname, "../fixtures/urlpattern-group-name-scaling/main.cjs");

test("large group counts and repeated names are rejected", { timeout: 300_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-urlpattern-group-names-"));
  try {
    const result = await compile(fixture, {
      outDir: dir,
      outPath: join(dir, "main"),
      backend: "llvm",
      sanitize: true,
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await run(result.binaryPath, [], { maxBuffer: 16 * 1024 * 1024 });
    expect(native.stderr).toBe("");
    const lines = native.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(" "));
    const attempts = new Map<string, string>();
    for (const fields of lines) {
      if (fields.length !== 3) continue;
      attempts.set(fields[0] ?? "", `${fields[1]} ${fields[2]}`);
    }
    for (const label of ["named-40000", "auto-40000", "named-100000", "duplicate-40000"]) {
      expect(attempts.get(label), label).toBe("threw TypeError");
    }
    expect(attempts.get("named-5000")).toBe("threw TypeError");
    expect(attempts.get("duplicate-200")).toBe("threw TypeError");
    expect(lines.find((fields) => fields[0] === "accepted-200")).toEqual([
      "accepted-200",
      "true",
      "false",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
