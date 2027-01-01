import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../../packages/compiler/src/index.js";
import {
  NATIVE_TARGETS,
  WINDOWS_ARM64_MSVC_TARGET,
  nativeCodegenTarget,
  windowsSubsystemLinkerArgs,
} from "../../packages/compiler/src/backend/targets.js";

const repoRoot = join(import.meta.dirname, "../..");
const dir = join(repoRoot, "node_modules/.cache/scriptc-tests/windows-arm64-target");

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env["SCRIPTC_TARGET"];
});

test("both the GNU and MSVC spellings select the Windows ARM64 target", () => {
  for (const triple of ["aarch64-windows-gnu", "aarch64-pc-windows-msvc"]) {
    const target = nativeCodegenTarget({ SCRIPTC_TARGET: triple }, "linux", "x64", "6.0.0", "gnu");
    expect(target?.name, triple).toBe("windows-arm64-msvc");
  }
});

test("the target emits ARM64 COFF and links it with Zig's Windows sysroot", () => {
  expect(WINDOWS_ARM64_MSVC_TARGET.llvmTriple).toBe("aarch64-pc-windows-msvc");
  expect(WINDOWS_ARM64_MSVC_TARGET.objectFormat).toBe("coff");
  expect(WINDOWS_ARM64_MSVC_TARGET.outputSuffixes.exe).toBe(".exe");
  expect(WINDOWS_ARM64_MSVC_TARGET.defaultLinker).toBe("zig");
  expect(WINDOWS_ARM64_MSVC_TARGET.executableLinkerArgs).toContain("aarch64-windows-gnu");
  // GUI programs select the Windows subsystem the same way x64 does.
  expect(windowsSubsystemLinkerArgs("win32", "gui")).toEqual(["-Wl,--subsystem,windows"]);
  // The path is selectable from every supported host (the helper emits the
  // triple; the pack is cross-built), not only from a Windows ARM64 host.
  expect(NATIVE_TARGETS).toContain(WINDOWS_ARM64_MSVC_TARGET);
});

test("the pack that serves the target has no island runtime, and library mode is off", () => {
  expect(WINDOWS_ARM64_MSVC_TARGET.runtimePackPackage).toBe("@scriptc/runtime-win32-arm64-msvc");
  expect(WINDOWS_ARM64_MSVC_TARGET.nodeIslands).toBe(false);
  expect(WINDOWS_ARM64_MSVC_TARGET.supports).toEqual({
    asm: true,
    obj: true,
    exe: true,
    library: false,
  });
});

test("a program that calls into Node is refused at its source, not at the link", async () => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "island.cjs"), 'exports.answer = () => "native";\n');
  const entry = join(dir, "main.ts");
  writeFileSync(
    entry,
    'import { callSync } from "@scriptc/node";\nconsole.log(callSync("./island.cjs", "answer"));\n',
  );
  process.env["SCRIPTC_TARGET"] = "aarch64-windows-gnu";
  const result = await compile(entry, {
    outDir: dir,
    outPath: join(dir, "main.exe"),
    // No pack is needed: the refusal comes before the libnode record is read.
    libnode: join(dir, "absent-pack"),
  });
  if (result.ok) throw new Error("expected the build to fail for a target without islands");
  const diag = result.diagnostics.find((d) => d.code === "SC3002");
  expect(diag?.message).toContain("windows-arm64-msvc target does not support Node islands");
  expect(diag?.hint).toContain("main.ts uses callSync (@scriptc/node)");
  expect(result.diagnostics.some((d) => d.code === "SC8005")).toBe(false);
});
