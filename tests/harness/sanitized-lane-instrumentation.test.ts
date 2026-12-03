import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

/* The sanitized lane's contract: a build made with `--sanitize` carries
 * AddressSanitizer instrumentation, and a plain build does not. Lanes that
 * spawn the CLI derive the flag from SCRIPTC_SAN=1 (the CLI does not read
 * the environment), and this test proves the flag reaches the executable. */

const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const program = 'const values: number[] = [1, 2, 3];\nconsole.log(values.join(","));\n';

function build(name: string, args: string[]): { dir: string; binary: string } {
  const dir = mkdtempSync(join(tmpdir(), `scriptc-san-${name}-`));
  const entry = join(dir, "main.ts");
  writeFileSync(entry, program);
  const binary = join(dir, "program");
  execFileSync(process.execPath, [cli, "build", entry, "-o", binary, ...args], {
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
  });
  return { dir, binary };
}

function hasAsanSymbols(binary: string): boolean {
  const text = execFileSync("nm", ["-g", binary], { encoding: "utf8" });
  return /__asan_|_asan_init/.test(text);
}

test.skipIf(process.platform === "win32")(
  "a sanitized build carries AddressSanitizer symbols",
  () => {
    const plain = build("plain", []);
    try {
      expect(hasAsanSymbols(plain.binary)).toBe(false);
    } finally {
      rmSync(plain.dir, { recursive: true, force: true });
    }
    if (!sanitize) return;
    const instrumented = build("san", ["--sanitize"]);
    try {
      expect(hasAsanSymbols(instrumented.binary)).toBe(true);
    } finally {
      rmSync(instrumented.dir, { recursive: true, force: true });
    }
  },
);
