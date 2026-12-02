/* A failing encoding coercion (a value whose toString throws) must not keep
 * the typed options record the realpath call materialized: the record is
 * released on that path, so the next call is unaffected and the sanitized
 * lane's audit reports nothing. Native-only: the program deliberately hits a
 * coercion path whose message differs from Node's validation. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const sanitize = process.env["SCRIPTC_SAN"] === "1";
const fixture = join(import.meta.dirname, "..", "fixtures", "fs-realpath-options-coerce-fail.ts");

test("a failing encoding coercion leaves no retained options record", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-rp-coerce-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, readFileSync(fixture, "utf8"));
  const result = await compile(entry, {
    backend: "llvm",
    sanitize,
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  try {
    const out = spawnSync(result.binaryPath, [], { encoding: "utf8" });
    expect(out.status).toBe(0);
    expect(out.stdout.trim().split("\n")).toEqual(["threw 10000", "after true"]);
    if (sanitize) expect(out.stderr).not.toContain("RC AUDIT FAILED");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
