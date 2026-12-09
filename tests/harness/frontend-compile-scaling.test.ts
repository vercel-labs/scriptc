/* Compile-time bound for the declaration-twin export table. A project JS
 * module beside a .d.ts with N exported functions, each called once with an
 * argument that fits the declaration but not the implementation, used to
 * rebuild the runtime export table (a full statement scan plus a per-export
 * local-declaration rescan) for every call argument; the run below sits past
 * where that repeated work could finish inside the timeout. */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cli = join(repoRoot, "packages/cli/dist/main.js");

async function emitLlvm(entry: string, out: string): Promise<void> {
  await execFileAsync(process.execPath, [cli, "build", entry, "--emit", "llvm", "-o", out], {
    env: { ...process.env, SCRIPTC_NO_CACHE: "1" },
    timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

test(
  "a declaration twin's export table is built once per module",
  { timeout: 45_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-twin-table-"));
    try {
      const count = 1600;
      const declarations = ["// impl"];
      const implementation = ["// impl"];
      for (let i = 0; i < count; i++) {
        declarations.push(`export declare function f${i}(o: { a: number }): void;`);
        implementation.push(`function f${i}(o) {}`);
      }
      implementation.push(
        `export { ${Array.from({ length: count }, (_, i) => `f${i}`).join(", ")} };`,
      );
      writeFileSync(join(dir, "impl.d.ts"), declarations.join("\n") + "\n");
      writeFileSync(join(dir, "impl.js"), implementation.join("\n") + "\n");
      const calls: string[] = [];
      for (let i = 0; i < count; i++) calls.push(`f${i}({ a: ${i} });`);
      const entry = join(dir, "main.ts");
      writeFileSync(
        entry,
        `import { ${Array.from({ length: count }, (_, i) => `f${i}`).join(", ")} } from "./impl.js";\n` +
          calls.join("\n") +
          '\nconsole.log("ok");\n',
      );
      const out = join(dir, "main.ll");
      await emitLlvm(entry, out);
      expect(existsSync(out)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
