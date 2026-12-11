/* White-box checks for the WebAssembly runtime's per-stack execution state
 * (scr_wasm_fiber_state.test.c). The unit is compiled from source with the
 * SCR_WASM_FIBER_STATE build, which is what a program that compiles
 * WebAssembly links; every other program keeps the unit without the binding.
 * SCRIPTC_SAN=1 runs the checks under AddressSanitizer and the runtime's RC
 * audit, where a record or keep array that is not freed is reported. */
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const linux = process.platform === "linux";
// The dead-stripping that drops references into the units this link leaves
// out is an ELF/Mach-O idiom; win32 skips the checks.
const skip = process.platform === "win32";

let dir = "";
let bin = "";

beforeAll(async () => {
  if (skip) return;
  dir = await mkdtemp(join(tmpdir(), "scriptc-wasm-fiber-state-"));
  bin = join(dir, "wasm-fiber-state");
  await execFileAsync(
    "clang",
    [
      "-std=c11",
      "-O1",
      "-g",
      "-Wall",
      "-Wextra",
      "-Wno-deprecated-declarations",
      "-Wno-missing-field-initializers",
      "-pthread",
      ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
      ...(linux ? ["-D_GNU_SOURCE"] : []),
      // The build a program that compiles WebAssembly links.
      "-DSCR_WASM_FIBER_STATE",
      "-ffunction-sections",
      "-fdata-sections",
      "-I",
      import.meta.dirname,
      join(import.meta.dirname, "scr_wasm_fiber_state.test.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((name) => join(import.meta.dirname, name)),
      ...(process.platform === "darwin" ? ["-Wl,-dead_strip"] : ["-Wl,--gc-sections"]),
      ...(linux ? ["-lm", "-lpthread"] : []),
      "-o",
      bin,
    ],
    { timeout: 600_000 },
  );
}, 600_000);

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test.skipIf(skip)("WebAssembly execution state stays per stack", async () => {
  const { stdout, stderr } = await execFileAsync(bin, [], {
    env: {
      ...process.env,
      ASAN_OPTIONS: "detect_leaks=1",
      UBSAN_OPTIONS: "halt_on_error=1",
    },
    timeout: 120_000,
  });
  expect(stderr).toBe("");
  expect(stdout.trim()).toBe(
    "wasm state stays per stack, each call frees its keeps, and each fiber keeps its own call chain",
  );
});
