import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";
import { buildEnvelope } from "../src/diagnostics/envelope.js";

// The build names each statement that compiles to a throw (SC6015). A
// statement in a module's top-level code runs when the module initializes, so
// its warning says it throws at startup, and the machine-readable envelope
// keeps that flag; one in a function body runs only when that code is called.
async function deferredSites(source: string, file: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-deferred-startup-"));
  try {
    const entry = join(directory, file);
    writeFileSync(entry, source);
    const result = await compile(entry, {
      outDir: directory,
      outPath: join(directory, "program.ir"),
      outputKind: "ir",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const warnings = result.warnings ?? [];
    const envelope = buildEnvelope({
      compilerVersion: "0.0.0",
      entry,
      ok: true,
      artifact: join(directory, "program"),
      diagnostics: [],
      warnings,
      sourceTexts: result.sourceTexts ?? new Map(),
    });
    return {
      warnings: warnings.filter((d) => d.code === "SC6015").map((d) => d.startup),
      envelope: envelope.diagnostics
        .filter((d) => d.code === "SC6015")
        .map((d) => [d.scope, d.startup]),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Intl.DurationFormat has no lowering, so a statement that constructs one
// compiles to a throw. (Intl.Segmenter named this case until #5554 implemented
// it: a supported construct fences nothing, so the warning it once produced
// here is gone by design.)
const DEFERRED_TOP = `const fmt = new Intl.DurationFormat("en");\n`;
const DEFERRED_BODY =
  `function count(): number {\n` +
  `  const fmt = new Intl.DurationFormat("en");\n` +
  `  return 1;\n` +
  `}\nconsole.log(count());\n`;
// `new` through a held primitive constructor: the lowering records the
// statement's SC6015 warning itself.
const HELD_NEW = `const parse: typeof String = String;\n`;

test("a top-level deferred statement a runtime fence names throws at startup", async () => {
  const result = await deferredSites(DEFERRED_TOP, "main.mjs");
  expect(result.warnings).toEqual([true]);
  expect(result.envelope).toEqual([["deferred", true]]);
});

test("a top-level deferred statement the lowering names throws at startup", async () => {
  const result = await deferredSites(
    `${HELD_NEW}const value = new parse("7");\nconsole.log(value);\n`,
    "main.ts",
  );
  expect(result.warnings).toEqual([true]);
  expect(result.envelope).toEqual([["deferred", true]]);
});

test("a deferred statement in a function body runs later, not at startup", async () => {
  const javascript = await deferredSites(DEFERRED_BODY, "main.mjs");
  const typescript = await deferredSites(
    `${HELD_NEW}function build(): String {\n  return new parse("7");\n}\nconsole.log(build());\n`,
    "main.ts",
  );
  expect(javascript.warnings).toEqual([undefined]);
  expect(javascript.envelope).toEqual([["deferred", undefined]]);
  expect(typescript.warnings).toEqual([undefined]);
  expect(typescript.envelope).toEqual([["deferred", undefined]]);
});
