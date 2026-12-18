import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compileLibrary } from "@scriptc/compiler";
import { nmDefined } from "./nm-defined.js";

const fixture = join(import.meta.dirname, "../library-mode/primitive-wrapper");
const nativeTest = process.env["SCRIPTC_PORTABLE_ONLY"] === "1" ? test.skip : test;

nativeTest.each([false, true])(
  "a library links Object coercion (sanitize=%s)",
  async (sanitize) => {
    const outDir = mkdtempSync(join(tmpdir(), "scriptc-library-wrapper-"));
    try {
      const result = await compileLibrary({
        profilePath: join(fixture, "profile.json"),
        outDir,
        sanitize,
      });
      if (!result.ok) {
        throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      }
      expect(nmDefined(result.archivePath)).toContain("scr_js_wrapper_to_object");
      const probe = join(outDir, "probe");
      execFileSync("clang", [
        "-std=c11",
        ...(sanitize ? ["-fsanitize=address"] : []),
        join(fixture, "probe.c"),
        result.archivePath,
        "-lm",
        "-o",
        probe,
      ]);
      const node = execFileSync(process.execPath, [join(fixture, "oracle.mjs")], {
        encoding: "utf8",
      });
      expect(execFileSync(probe, [], { encoding: "utf8" })).toBe(node);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
  300_000,
);
