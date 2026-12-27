import { expect, test } from "vitest";
import { createRuntimePackMatrix } from "../../runtime-pack-common/runtime-pack-matrix.mjs";
import { windowsArm64RuntimeConfig } from "../scripts/config.mjs";

const config = windowsArm64RuntimeConfig();

test("the pack is an ARM64 COFF pack for Windows", () => {
  expect(config.target).toEqual({
    name: "windows-arm64-msvc",
    llvm_triple: "aarch64-pc-windows-msvc",
    architecture: "arm64",
    object_format: "coff",
    minimum_os: "Windows 10",
  });
  // The program object's ABI is MSVC-flavored; the runtime's is Zig's GNU
  // sysroot. Both are Windows ARM64, and the pack compiles against the
  // latter the way the x64 pack does.
  expect(config.targetArgs).toEqual(["-target", "aarch64-windows-gnu"]);
  expect(config.extraRuntimeSources).toEqual(["scr_win.c"]);
});

test("the pack carries no x64 context-switch unit", () => {
  const matrix = createRuntimePackMatrix(config) as {
    runtime_units: { source: string }[];
  };
  const sources = matrix.runtime_units.map((unit) => unit.source);
  expect(sources).not.toContain("scr_node_island.c");
  // The unit is optional: omitting it must not remove the rest of the
  // runtime island family from the matrix, which the compiler never links
  // for this target (it refuses @scriptc/node with SC3002 first).
  expect(sources).toContain("scr_node_island_handle.c");
  expect(sources).toContain("scr_async.c");
  expect(sources).toContain("scr_win.c");
});
