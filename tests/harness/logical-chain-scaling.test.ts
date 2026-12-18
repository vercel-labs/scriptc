/* Folding a pair on the checker's literal type proves the operand's value by
 * walking its initializer, and a const that references the previous one twice
 * shares that initializer between both references. Without one answer per
 * declaration the walk doubled at every link, so a chain of const copies made
 * compile time exponential. This 40-link chain is far past where the doubling
 * was survivable. The corpus program `logical-deep-const-chain` compares the
 * same chain's output with Node's. */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");

test("a 40-deep chain of const copies compiles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-logical-chain-"));
  try {
    const entry = join(dir, "chain.ts");
    const out = join(dir, "chain.ll");
    let source = "const c0 = 0;\n";
    for (let i = 1; i <= 40; i++) source += `const c${i} = c${i - 1} && c${i - 1};\n`;
    source += 'console.log("chain", c40 && "yes");\n';
    writeFileSync(entry, source);
    await execFileAsync(process.execPath, [cli, "build", entry, "--emit", "llvm", "-o", out], {
      env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
      timeout: 60_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(existsSync(out)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
