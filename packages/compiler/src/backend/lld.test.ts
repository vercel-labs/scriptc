import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  driverFindsLld,
  inputsWithoutLld,
  lldFallbackWarning,
  lldLayoutFailure,
  lldLinkerArgs,
  resolvedLldFile,
} from "./lld.js";

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function tool(path: string): string {
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "scriptc-lld-"));
  directories.push(root);
  const llvm = join(root, "llvm", "bin");
  const usr = join(root, "usr", "bin");
  const other = join(root, "other");
  for (const directory of [llvm, usr, other]) mkdirSync(directory, { recursive: true });
  return { root, llvm, usr, other };
}

test.skipIf(process.platform === "win32")(
  "a driver finds ld.lld beside itself, beside its real executable, or on PATH",
  () => {
    const f = fixture();
    const clang = tool(join(f.llvm, "clang"));
    // Without ld.lld anywhere.
    expect(driverFindsLld(clang, { PATH: f.other })).toBe(false);
    expect(resolvedLldFile(clang, { PATH: f.other })).toBeNull();
    // Beside the driver.
    tool(join(f.llvm, "ld.lld"));
    expect(driverFindsLld(clang, { PATH: f.other })).toBe(true);
    expect(resolvedLldFile(clang, { PATH: f.other })).toBe(join(f.llvm, "ld.lld"));
    // A PATH entry that links to the driver: clang looks beside its real executable.
    symlinkSync(clang, join(f.usr, "clang"));
    expect(driverFindsLld("clang", { PATH: f.usr })).toBe(true);
    // A driver elsewhere finds ld.lld on PATH, and not otherwise.
    const gcc = tool(join(f.other, "gcc"));
    expect(driverFindsLld(gcc, { PATH: f.other })).toBe(false);
    expect(driverFindsLld(gcc, { PATH: [f.other, f.llvm].join(":") })).toBe(true);
    expect(driverFindsLld("missing-driver", { PATH: f.llvm })).toBe(false);
  },
);

test.skipIf(process.platform === "win32")(
  "Linux links with the default driver use lld when the driver finds it",
  () => {
    const f = fixture();
    const clang = tool(join(f.llvm, "clang"));
    tool(join(f.llvm, "ld.lld"));
    const env = { PATH: f.other };
    expect(lldLinkerArgs("linux", clang, env)).toEqual(["-fuse-ld=lld"]);
    expect(lldLinkerArgs("darwin", clang, env)).toEqual([]);
    expect(lldLinkerArgs("windows", clang, env)).toEqual([]);
    expect(lldLinkerArgs("linux", clang, { ...env, SCRIPTC_LINKER: clang })).toEqual([]);
    // A distribution's own ld.lld runs by path, from the argument or from
    // SCRIPTC_LLD.
    const bundled = tool(join(f.other, "distribution-ld.lld"));
    expect(lldLinkerArgs("linux", clang, env, bundled)).toEqual([`-fuse-ld=${bundled}`]);
    expect(lldLinkerArgs("linux", clang, { ...env, SCRIPTC_LLD: bundled })).toEqual([
      `-fuse-ld=${bundled}`,
    ]);
    expect(lldLinkerArgs("linux", clang, { ...env, SCRIPTC_LINKER: clang }, bundled)).toEqual([]);
  },
);

test("the fallback warning names the failure and the fix", () => {
  expect(lldFallbackWarning("ld.lld failed (cannot open libxml2.so.2)")).toBe(
    "scriptc: warning: ld.lld failed (cannot open libxml2.so.2); linking with the driver's default linker makes the executable much larger (install lld or set SCRIPTC_LINKER)\n",
  );
});

test("a link that carries the profile's layout cannot fall back to another linker", () => {
  // Without a layout a failed lld keeps the ordinary fallback and its warning;
  // with one the link stops, because the fallback's own order would no longer
  // match the profile and the profile check would blame the wrong failure.
  expect(lldLayoutFailure("embedded ld.lld failed (cannot open libxml2.so.2)", false)).toBeNull();
  const message = lldLayoutFailure(
    "embedded ld.lld failed (unsupported linker arg: --symbol-ordering-file)",
    true,
  );
  expect(message).toContain("unsupported linker arg: --symbol-ordering-file");
  expect(message).toContain("function layout");
  expect(message).toContain("SCRIPTC_NATIVE_PROFILE_USE");
  expect(message).not.toContain("warning:");
});

test("glibc links without lld leave out the glibc math unit", () => {
  const inputs = ["/pack/scr_lib.o", "/pack/scr_glibc_math.o", "/tmp/program.o"];
  const target = (platform: string, name: string) => ({ platform, name });
  expect(inputsWithoutLld(target("linux", "linux-x64-gnu"), inputs)).toEqual([
    "/pack/scr_lib.o",
    "/tmp/program.o",
  ]);
  expect(inputsWithoutLld(target("linux", "linux-x64-musl"), inputs)).toEqual(inputs);
  expect(inputsWithoutLld(target("linux", "linux-arm64-musl"), inputs)).toEqual(inputs);
  expect(inputsWithoutLld(target("darwin", "darwin-arm64"), inputs)).toEqual(inputs);
  expect(inputsWithoutLld(target("windows", "win32-x64-msvc"), inputs)).toEqual(inputs);
});
