/* The declaration text a shimmed package's entry reads as for the checker
 * (packageShimDeclarationText): the shim's exports, then the installed
 * declarations' types through a copy of the entry beside it (#5478).
 *
 * The copy keeps the entry's extension and module kind, so its specifier is
 * the entry's own name with the matching JavaScript extension: `.js` for a
 * `.d.ts` entry, `.mjs` for `.d.mts` and `.cjs` for `.d.cts`. A package whose
 * entry is a subpath's `.d.mts` (hono-node-server's serve-static) is the case
 * the extensions exist for.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { isShimInstalledTypesCopy, packageShimDeclarationText } from "./package-shims.js";

const scratch = mkdtempSync(join(tmpdir(), "scriptc-shim-installed-types-unit-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** An installed package of `name` at `version` holding `files`, each path and
 * its text. */
function installedPackage(name: string, version: string, files: Record<string, string>): string {
  const dir = join(scratch, "node_modules", name);
  writeFileSync(join(scratch, "package.json"), '{ "type": "module" }\n');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test("a .d.mts subpath entry copies the entry beside it and re-exports its types", () => {
  const dir = installedPackage("@hono/node-server", "2.1.11", {
    "dist/serve-static.d.mts": "export type ServeStaticOptions = { root?: string };\n",
  });
  const entry = join(dir, "dist/serve-static.d.mts");
  const text = packageShimDeclarationText(entry);
  expect(text).toBeDefined();
  expect(text).toContain('export type * from "./serve-static.scriptc-installed.mjs";\n');
  const copy = join(dir, "dist/serve-static.scriptc-installed.d.mts");
  expect(isShimInstalledTypesCopy(copy)).toBe(true);
  expect(packageShimDeclarationText(copy)).toBe(
    "export type ServeStaticOptions = { root?: string };\n",
  );
});

test("an index.d.ts entry re-exports its installed types through a .js copy", () => {
  const dir = installedPackage("undici", "8.12.4", {
    "index.d.ts": "export * from './types/index.js';\n",
    "types/index.d.ts": "export interface InstalledOnly { n: number }\n",
  });
  const entry = join(dir, "index.d.ts");
  const text = packageShimDeclarationText(entry);
  // The shim's exports come first, so a name both declare keeps the shim's
  // type; the installed types follow, type-only.
  expect(text).toMatch(/^\/\/ scriptc: this package compiles from its built-in implementation\.\n/);
  expect(text).toContain("export * from ");
  expect(text?.endsWith('export type * from "./index.scriptc-installed.js";\n')).toBe(true);
  const copy = join(dir, "index.scriptc-installed.d.ts");
  expect(isShimInstalledTypesCopy(copy)).toBe(true);
  expect(packageShimDeclarationText(copy)).toBe("export * from './types/index.js';\n");
});

test("a copy beside a package the registry does not serve is no copy", () => {
  const dir = installedPackage("left-pad", "1.3.0", {
    "index.d.ts": "export declare function leftPad(text: string): string;\n",
  });
  const copy = join(dir, "index.scriptc-installed.d.ts");
  expect(isShimInstalledTypesCopy(copy)).toBe(false);
  expect(packageShimDeclarationText(copy)).toBeUndefined();
  expect(packageShimDeclarationText(join(dir, "index.d.ts"))).toBeUndefined();
});
