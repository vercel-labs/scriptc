/* The width-copies pass plans record views for the copies a program observes
 * and rewrites them: it holds the copy-helper calls it found in a map, then
 * probes EVERY expression of the program with that map. The probe is an
 * identity lookup, not a claim that the expression is a copy-helper call.
 *
 * That distinction is only observable in the native compiler: a cast of an
 * arbitrary expression to the call arm of the expression union is a checked
 * conversion there, and it throws for every other arm the probe visits —
 * SC3004 on a program the Node-hosted compiler builds (ai-cli's react-compiler
 * typed programs were the report that found it). This test compiles the
 * fixture through the NATIVE compiler, so the probe really runs natively; the
 * CI self-build lane builds one and points SCRIPTC_NATIVE_CLI at it. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../..");
const CLI_CANDIDATES = [
  process.env["SCRIPTC_NATIVE_CLI"],
  join(root, ".scriptc/native-cli/bin/scriptc"),
].filter((path): path is string => path !== undefined && path !== "");
const native = CLI_CANDIDATES.find((path) => existsSync(path));

test.skipIf(native === undefined)(
  "the width-copies probe compiles through the native compiler",
  () => {
    const outDir = mkdtempSync(join(tmpdir(), "view-cast-"));
    try {
      const fixture = join(root, "tests/fixtures/native-compiler/view-cast.ts");
      const out = join(outDir, "view-cast.ll");
      const result = spawnSync(native!, ["build", fixture, "--emit", "llvm", "-o", out], {
        encoding: "utf8",
        timeout: 240_000,
        env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
      });
      const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
      expect(output).not.toContain("SC3004");
      expect(output).not.toContain("not representable in the target union");
      expect(result.status, output).toBe(0);
      expect(existsSync(out)).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  },
);
