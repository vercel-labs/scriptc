/* A CommonJS module whose evaluation throws leaves Node's require cache
 * without it, so the next require() evaluates the module again. Without the
 * engine's module-graph metadata the compiled initializer has no runtime
 * module record to fail through, so the initializer itself must clear its
 * run-once guard while the error propagates. A standalone entry is called
 * once from %main and keeps its guard-only body. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

interface IrFunction {
  name: string;
  body: { kind: string; catchBody?: IrStmt[] }[];
}
interface IrStmt {
  kind: string;
  localId?: string;
  value?: { kind: string; value?: boolean };
}

const FILES: Record<string, string> = {
  "state.cjs": `'use strict';\nmodule.exports = { n: 0 };\n`,
  "throws.cjs": `'use strict';\nconst state = require('./state.cjs');\nstate.n += 1;\nthrow new Error('boom ' + state.n);\n`,
  "main.cjs": `'use strict';\nconst state = require('./state.cjs');\nfunction attempt() {\n  try {\n    require('./throws.cjs');\n  } catch (error) {\n    if (error instanceof Error) console.log('caught', error.message);\n  }\n}\nattempt();\nattempt();\nconsole.log('attempts', state.n);\n`,
};

async function initFunctions(files: Record<string, string>): Promise<IrFunction[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-cjs-init-retry-"));
  try {
    await mkdir(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(join(dir, "main.cjs"), {
      outDir: dir,
      outPath,
      outputKind: "ir",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const module = deserializeModule(await readFile(outPath, "utf8")) as {
      functions: IrFunction[];
    };
    return module.functions.filter((fn) => fn.name.startsWith("%init."));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every top-level catch that clears a run-once guard. */
function guardResets(fn: IrFunction): number {
  return fn.body.filter(
    (stmt) =>
      stmt.kind === "tryCatch" &&
      (stmt.catchBody ?? []).some(
        (inner) =>
          inner.kind === "assign" &&
          inner.value?.kind === "boolLit" &&
          inner.value.value === false &&
          inner.localId?.endsWith("%loaded") === true,
      ),
  ).length;
}

test("a required CommonJS initializer clears its guard when evaluation throws", async () => {
  const inits = await initFunctions(FILES);
  const dependency = inits.filter((fn) => fn.name !== "%init.0");
  expect(dependency).toHaveLength(2);
  for (const fn of dependency) expect(guardResets(fn)).toBe(1);
});

test("the standalone entry keeps its guard-only body", async () => {
  const inits = await initFunctions(FILES);
  const entry = inits.find((fn) => fn.name === "%init.0");
  expect(entry).toBeDefined();
  expect(guardResets(entry!)).toBe(0);
  expect(entry!.body.some((stmt) => stmt.kind === "tryCatch")).toBe(false);
});
