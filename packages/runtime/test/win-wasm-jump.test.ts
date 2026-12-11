import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

// Windows only: a WebAssembly trap resumes through the runtime's own jump
// pair, and every Win64 nonvolatile register must come back as it was. The C
// side pins RSI and RDI, records the jump, zeroes them and jumps back.
test.skipIf(process.platform !== "win32")("the jump pair restores RSI and RDI", async () => {
  const testDir = import.meta.dirname;
  const buildDir = join(testDir, "build");
  const configuredCompiler = process.env["SCRIPTC_CC"];
  const compiler = configuredCompiler === "zigcc" ? "zig" : (configuredCompiler ?? "clang");
  const compilerArgs = configuredCompiler === "zigcc" ? ["cc"] : [];
  await mkdir(buildDir, { recursive: true });
  const bin = join(buildDir, "test_win_wasm_jump.exe");
  await execFileAsync(compiler, [
    ...compilerArgs,
    "-std=c11",
    "-O2",
    "-Wall",
    "-Wextra",
    "-o",
    bin,
    join(testDir, "test_win_wasm_jump.c"),
  ]);
  const { stdout, stderr } = await execFileAsync(bin);
  expect(stdout).toMatch(/^\d+ checks, 0 failures\r?\n$/);
  expect(stderr).toBe("");
});

// Windows only: a sanitized build selects the compiler's builtin jump pair,
// so the wasm unit must compile without also taking the runtime's Win64 jump
// header, whose ScrWasmJmp buffer is a different type. Compile the unit as a
// sanitized Windows build does.
test.skipIf(process.platform !== "win32")(
  "the wasm unit compiles for a sanitized build",
  async () => {
    const srcDir = join(import.meta.dirname, "..", "src");
    const configuredCompiler = process.env["SCRIPTC_CC"];
    const compiler = configuredCompiler === "zigcc" ? "zig" : (configuredCompiler ?? "clang");
    const compilerArgs = configuredCompiler === "zigcc" ? ["cc"] : [];
    await execFileAsync(compiler, [
      ...compilerArgs,
      "-std=c11",
      "-fsyntax-only",
      "-DSCR_WASM_ASAN",
      "-I",
      srcDir,
      join(srcDir, "scr_wasm.c"),
    ]);
  },
);
