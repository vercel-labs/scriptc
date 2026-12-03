import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

/* A pre-declared for-of target assigns the existing binding through the
 * iterable's own analysis; it must not demote the whole loop to the generic
 * checked-dynamic iterator, which pulls the dynamic generator and class
 * dispatch helpers into programs whose declared loops never need them. */

const repoRoot = join(import.meta.dirname, "../../..");

for (const name of ["4568-for-of-hole-elements.ts", "for-of-array-union.ts"]) {
  test(`${name} keeps the checked-dynamic for-of helpers out of a pre-declared loop`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-forof-tier-"));
    try {
      const entry = join(repoRoot, "tests/corpus", name);
      const output = join(dir, "main.ir.json");
      const lowered = await compile(entry, { outputKind: "ir", outDir: dir, outPath: output });
      if (!lowered.ok) throw new Error(JSON.stringify(lowered.diagnostics));
      const module = deserializeModule(readFileSync(output, "utf8"));
      const llvm = emitLlvmModule(module, { pointerBits: 64 });
      expect(llvm).not.toMatch(/%dyn\.generator\./);
      expect(llvm).not.toMatch(/%dyn\.class\./);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
