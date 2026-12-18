/* Provenance for a file of a workspace package registered as an npm-static
 * package. The registry knows the package's real root, so a nested
 * package.json that only marks a build format (a `dist/esm/package.json`
 * holding `{"type": "module"}`) must not become the package root: the
 * origin keeps the package's real version and the path relative to the
 * package directory, which is what the type-patch suggestion names. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { packageFileOf, resetDeclOriginVersions } from "../src/frontend/lowering/decl-origin.js";
import { setNpmStaticPackages } from "../src/frontend/npm-static.js";
import {
  clearWorkspacePackages,
  registerWorkspacePackage,
} from "../src/frontend/workspace-registry.js";

afterEach(() => {
  clearWorkspacePackages();
  setNpmStaticPackages([]);
  resetDeclOriginVersions();
});

/** A workspace package whose declarations live under a nested build-format
 * package.json, as a dual-format build ships them. */
function nestedBuildFormatPackage(): { decl: string; pkgDir: string } {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-decl-origin-ws-"));
  const pkgDir = join(dir, "sdk");
  mkdirSync(join(pkgDir, "dist", "esm"), { recursive: true });
  writeFileSync(
    join(pkgDir, "package.json"),
    JSON.stringify({
      name: "sdk-pkg",
      version: "2.3.4",
      main: "dist/esm/index.js",
      types: "dist/esm/index.d.ts",
    }),
  );
  writeFileSync(join(pkgDir, "dist", "esm", "package.json"), JSON.stringify({ type: "module" }));
  const decl = join(pkgDir, "dist", "esm", "index.d.ts");
  writeFileSync(decl, "export declare const items: unknown[];\n");
  return { decl, pkgDir };
}

test("a nested build-format package.json keeps the workspace package's version and path", () => {
  const { decl, pkgDir } = nestedBuildFormatPackage();
  registerWorkspacePackage("sdk-pkg", pkgDir);
  setNpmStaticPackages(["sdk-pkg"]);
  expect(packageFileOf(decl)).toEqual({
    pkg: "sdk-pkg",
    version: "2.3.4",
    rel: "dist/esm/index.d.ts",
  });
});

test("the package root itself answers the same way", () => {
  const { pkgDir } = nestedBuildFormatPackage();
  registerWorkspacePackage("sdk-pkg", pkgDir);
  setNpmStaticPackages(["sdk-pkg"]);
  const rootDecl = join(pkgDir, "dist", "index.d.ts");
  writeFileSync(rootDecl, "export declare const items: unknown[];\n");
  expect(packageFileOf(rootDecl)).toEqual({
    pkg: "sdk-pkg",
    version: "2.3.4",
    rel: "dist/index.d.ts",
  });
});
