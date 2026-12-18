import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeWithFrontend } from "../../../packages/compiler/src/frontend/analysis.js";
import { runNativeFrontend } from "../../../packages/compiler/src/frontend/pipeline-native.js";

// A package whose declaration types a value through an inline call signature
// (`export declare const parse: { (text: string): number }`). The origin of an
// island value it types is named by what holds the signature, so the naming
// walk in decl-origin.ts visits declarations of kinds that are neither a
// function nor a variable. Reading those fields must go through the AST's own
// accessors: a native build of this fixture aborted on the narrowing checks
// the assertions behind that walk emitted (#4171).
const executable = process.argv[2]!;
const directory = mkdtempSync(join(tmpdir(), "scriptc-island-origin-"));
try {
  const kit = join(directory, "node_modules", "islandkit");
  mkdirSync(kit, { recursive: true });
  writeFileSync(
    join(kit, "package.json"),
    JSON.stringify({ name: "islandkit", version: "1.0.0", main: "index.js", types: "index.d.ts" }),
  );
  writeFileSync(
    join(kit, "index.js"),
    '"use strict";\nexports.parse = function parse(text) { return text.length; };\n',
  );
  writeFileSync(join(kit, "index.d.ts"), "export declare const parse: { (text: string): number };\n");
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "island-origin", private: true, type: "module" }),
  );
  const entry = join(directory, "main.ts");
  writeFileSync(
    entry,
    'import { parse } from "islandkit";\n\nconst count: number = parse("value");\nconsole.log(count);\n',
  );
  const { coverage } = analyzeWithFrontend(
    entry,
    { nodeIslands: { mode: "explicit", islands: ["islandkit"] } },
    process.platform,
    (entryPath, npmStatic, externalTypes, libraryNpmStatic, options) =>
      runNativeFrontend(
        entryPath,
        executable,
        npmStatic,
        externalTypes,
        undefined,
        libraryNpmStatic,
        options,
      ),
  );
  console.log(
    JSON.stringify({
      preflightFailed: coverage.preflightFailed,
      diagnostics: coverage.diagnostics.length,
      stats: coverage.stats,
    }),
  );
  for (const claim of coverage.typeClaims ?? [])
    console.log(claim.kind, claim.claimed, claim.origin?.split("\u001f").join("|") ?? "none");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
