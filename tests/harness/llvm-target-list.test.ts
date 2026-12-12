import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { NATIVE_TARGETS } from "../../packages/compiler/src/backend/targets.js";
import { nativeTargetCmakeArgs } from "../../native/llvm-codegen/targets.mjs";

const repoRoot = new URL("../..", import.meta.url);
const cmake = readFileSync(new URL("native/llvm-codegen/CMakeLists.txt", repoRoot), "utf8");

function allowedTargets(args: readonly string[]): string[] {
  const argument = args.find((arg) => arg.startsWith("-DSCRIPTC_ALLOWED_TARGETS="));
  expect(argument, "targets.mjs passes SCRIPTC_ALLOWED_TARGETS").toBeDefined();
  return argument!.slice("-DSCRIPTC_ALLOWED_TARGETS=".length).split(",");
}

test("the helper is built for every target the compiler can emit", () => {
  const allowed = allowedTargets(nativeTargetCmakeArgs);
  // A target whose triple the helper cannot emit fails only on the first
  // build for it, after the helper ships: this list is the guard.
  for (const target of NATIVE_TARGETS) expect(allowed, target.name).toContain(target.llvmTriple);
});

test("CMake's default allowed-target list matches the one every package build passes", () => {
  const match = /set\(SCRIPTC_ALLOWED_TARGETS "([^"]+)"/.exec(cmake);
  expect(match).not.toBeNull();
  // A build that does not pass the list would otherwise silently accept only
  // the default target, however the packages build theirs.
  expect(match![1]).toBe(allowedTargets(nativeTargetCmakeArgs).join(","));
});

test("the AArch64 case admits COFF, so the Windows ARM64 triple is not refused", () => {
  const source = readFileSync(new URL("native/llvm-codegen/src/target.cpp", repoRoot), "utf8");
  const start = source.indexOf("case Triple::aarch64:");
  const end = source.indexOf("#if defined(SCRIPTC_ENABLE_X86)", start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  // The list says the triple is allowed; supportsTarget also checks the
  // object format its backend was built to emit.
  expect(source.slice(start, end)).toContain("Triple.isOSBinFormatCOFF()");
  expect(allowedTargets(nativeTargetCmakeArgs)).toContain("aarch64-pc-windows-msvc");
});
