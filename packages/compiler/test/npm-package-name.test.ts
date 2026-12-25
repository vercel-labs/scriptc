/* npmPackageNameOf names the package a file belongs to from its path. A
 * bare specifier always spells its separators as '/', but a path under
 * node_modules comes from resolve()/realpath() and carries the platform's
 * own separator, so a Windows path splits into one segment unless the
 * helper normalizes it first. Every neighbouring path helper in
 * workspace-registry.ts does, and package attribution (which package
 * declared this symbol, which package a diagnostic belongs to, is this
 * file inside the --npm-static opt-in) must name the same package on every
 * platform. */
import { afterEach, expect, test } from "vitest";
import {
  clearWorkspacePackages,
  npmPackageNameOf,
  registerWorkspacePackage,
} from "../src/frontend/workspace-registry.js";

afterEach(() => {
  clearWorkspacePackages();
});

test("a Windows path names a scoped package like a POSIX path", () => {
  expect(npmPackageNameOf("C:\\work\\app\\node_modules\\@scope\\pkg\\dist\\index.d.ts")).toBe(
    "@scope/pkg",
  );
  expect(npmPackageNameOf("/work/app/node_modules/@scope/pkg/dist/index.d.ts")).toBe("@scope/pkg");
});

test("a nested Windows install names the innermost package", () => {
  expect(npmPackageNameOf("C:\\work\\app\\node_modules\\a\\node_modules\\b\\index.d.ts")).toBe("b");
});

test("a Windows path outside node_modules answers its workspace package", () => {
  registerWorkspacePackage("sdk-pkg", "C:\\repo\\packages\\sdk");
  expect(npmPackageNameOf("C:\\repo\\packages\\sdk\\dist\\index.d.ts")).toBe("sdk-pkg");
});
