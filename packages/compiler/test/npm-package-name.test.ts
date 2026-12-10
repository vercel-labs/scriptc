/* A file's npm package from its path, which on Windows resolve() gives with
 * backslashes: the same package as the POSIX path, so a relative import
 * inside an --npm-static package stays inside it. */
import { expect, test } from "vitest";
import { npmPackageNameOf } from "../src/frontend/workspace-registry.js";

test("a Windows path names its npm package as a POSIX path does", () => {
  expect(
    npmPackageNameOf("C:\\app\\node_modules\\@tanstack\\query-core\\build\\modern\\index.js"),
  ).toBe("@tanstack/query-core");
  expect(npmPackageNameOf("C:\\app\\node_modules\\a\\node_modules\\b\\index.js")).toBe("b");
  expect(npmPackageNameOf("/app/node_modules/@tanstack/query-core/build/modern/index.js")).toBe(
    "@tanstack/query-core",
  );
});
