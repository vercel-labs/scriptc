import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);

// Windows only: a Windows fiber runs on a stack of its own, and the guard
// the compiled entry checks read must follow it. The C side
// creates a fiber with the Win32 Fibers API and checks
// scr_stack_guard_follow_current_stack names that fiber's extent, which is
// what scr_async.c calls on every switch and on a fresh fiber.
test.skipIf(process.platform !== "win32")(
  "the stack guard follows a Windows fiber's own stack",
  async () => {
    const testDir = import.meta.dirname;
    const srcDir = join(testDir, "../src");
    const buildDir = join(testDir, "build");
    const configuredCompiler = process.env["SCRIPTC_CC"];
    const compiler = configuredCompiler === "zigcc" ? "zig" : (configuredCompiler ?? "clang");
    const compilerArgs = configuredCompiler === "zigcc" ? ["cc"] : [];
    await mkdir(buildDir, { recursive: true });
    const bin = join(buildDir, "test_win_fiber_stack_guard.exe");
    await execFileAsync(compiler, [
      ...compilerArgs,
      "-std=c11",
      "-O2",
      "-Wall",
      "-Wextra",
      "-I",
      srcDir,
      "-o",
      bin,
      join(testDir, "test_win_fiber_stack_guard.c"),
      // The units win-ansi.test.ts links, which is the set scr_context.c
      // and the stack guard need.
      join(srcDir, "scr_lib.c"),
      join(srcDir, "scr_hash.c"),
      join(srcDir, "scr_url.c"),
      join(srcDir, "scr_url_params.c"),
      join(srcDir, "scr_path.c"),
      join(srcDir, "scr_string.c"),
      join(srcDir, "scr_array.c"),
      join(srcDir, "scr_arena.c"),
      join(srcDir, "scr_map.c"),
      join(srcDir, "scr_exception.c"),
      join(srcDir, "scr_error.c"),
      join(srcDir, "scr_number.c"),
      join(srcDir, "scr_console.c"),
      join(srcDir, "scr_closure.c"),
      join(srcDir, "scr_object.c"),
      join(srcDir, "scr_union.c"),
      join(srcDir, "scr_cycle.c"),
      join(srcDir, "scr_alloc.c"),
      join(srcDir, "scr_json.c"),
      join(srcDir, "scr_bigint.c"),
      join(srcDir, "scr_bytes.c"),
      join(srcDir, "scr_shared.c"),
      join(srcDir, "scr_context.c"),
      join(srcDir, "scr_win.c"),
      "-ladvapi32",
      "-liphlpapi",
      "-lws2_32",
    ]);
    const { stdout, stderr } = await execFileAsync(bin);
    expect(stdout).toMatch(/^\d+ checks, 0 failures\r?\n$/);
    expect(stderr).toBe("");
  },
);
