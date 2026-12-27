// `value instanceof choose(false)!?.X509Certificate`: the optional access can
// short-circuit to `undefined` at run time, and Node then throws for a
// non-object right operand after the left value runs. The X509 fast path
// would evaluate the receiver and answer from the left value's tag instead,
// so it answers only a plain member read; the optional spelling is refused.
// The differential programs for the supported spellings are
// tests/corpus/x509-instanceof-receiver.ts.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

const PRELUDE = [
  'import * as crypto from "node:crypto";',
  "function choose(present: boolean): typeof crypto | undefined {",
  "  return present ? crypto : undefined;",
  "}",
  "function left(): unknown {",
  "  return null;",
  "}",
];

async function compileToIr(body: string[]): Promise<{ module: unknown; diagnostics: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-x509-instanceof-optional-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, [...PRELUDE, ...body].join("\n"));
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      return {
        module: null,
        diagnostics: result.diagnostics.map((d) => `${d.code}: ${d.message}`),
      };
    return { module: deserializeModule(await readFile(outPath, "utf8")), diagnostics: [] };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an optional class access does not take the X509 fast path", async () => {
  const compiled = await compileToIr([
    "try {",
    "  console.log(left() instanceof choose(false)!?.X509Certificate);",
    "} catch (error) {",
    "  console.log((error as Error).message);",
    "}",
  ]);
  expect(compiled.module).toBeNull();
  expect(compiled.diagnostics).toEqual([
    "SC1090: 'instanceof' right-hand sides other than classes declared in the program is not supported yet",
  ]);
});

test("a plain member read still answers through the fast path", async () => {
  const compiled = await compileToIr([
    "console.log(left() instanceof choose(true)!.X509Certificate);",
  ]);
  expect(compiled.diagnostics).toEqual([]);
  expect(compiled.module).not.toBeNull();
});
