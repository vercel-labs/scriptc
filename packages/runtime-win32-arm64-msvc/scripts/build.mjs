import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
if (
  process.env.SCRIPTC_BUILD_CROSS !== "1" &&
  (process.platform !== "win32" || process.arch !== "arm64")
) {
  process.stdout.write("@scriptc/runtime-win32-arm64-msvc: skipped on this host\n");
  process.exit(0);
}
process.env.SCRIPTC_RUNTIME_PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// As on x64, the helper's MSVC-flavored ARM64 COFF objects follow the same
// calling convention as Zig's MinGW runtime, and the runtime compiles against
// Zig's Windows GNU sysroot for its POSIX-shaped surface.
process.env.SCRIPTC_RUNTIME_PACK_CONFIG = JSON.stringify({
  platform: "win32",
  runtimeDefines: [],
  extraRuntimeSources: ["scr_win.c"],
  // Node islands switch onto Node's stack with an x64-only context switch
  // (ni_ctx_swap in scr_node_island.c), so this pack ships no island units
  // and the compiler refuses programs that run code in Node.js here.
  omitOptionalSources: [
    "scr_node_island.c",
    "scr_node_island_handle.c",
    "scr_node_island_export.c",
    "scr_node_island_boot.c",
    "scr_node_island_gc.c",
    "scr_node_island_stdio.c",
    "scr_node_island_abort.c",
    "scr_node_island_events.c",
    "scr_node_island_child.c",
  ],
  compiler: "zig",
  compilerArgs: ["cc"],
  archiver: "zig",
  archiverArgs: ["ar"],
  target: {
    name: "windows-arm64-msvc",
    llvm_triple: "aarch64-pc-windows-msvc",
    architecture: "arm64",
    object_format: "coff",
    minimum_os: "Windows 10",
  },
  targetArgs: ["-target", "aarch64-windows-gnu"],
  compileFlags: ["-ffunction-sections", "-fdata-sections"],
  systemLibraries: [
    { name: "advapi32", predicate: true },
    { name: "iphlpapi", predicate: true },
    { name: "ws2_32", predicate: true },
    { name: "bcrypt", predicate: "tlsEffective" },
    { name: "crypt32", predicate: "tlsCaEffective" },
  ],
});
await import("../../runtime-pack-common/scripts/build.mjs");
