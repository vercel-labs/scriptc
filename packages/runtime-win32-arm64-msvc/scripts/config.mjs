/** The Windows ARM64 runtime pack's build descriptor, shared with its test.
 *
 * The pack is cross-compiled with Zig's aarch64-windows-gnu sysroot on any
 * supported host, like the Android pack: Windows ARM64 has no hosted runner
 * contract here, and the x64 Windows pack already builds this way. The
 * program object comes from the LLVM helper's aarch64-pc-windows-msvc COFF
 * ABI; the two object flavors share Windows ARM64's single ABI.
 *
 * Node islands are absent: scr_node_island.c's context switch is x64
 * assembly, and the compiler refuses @scriptc/node for this target with
 * SC3002 before a link can miss the unit. Every other island unit still
 * builds (and no executable selects one), so the pack keeps the same
 * optional-source set as the x64 Windows pack. */
export function windowsArm64RuntimeConfig() {
  return {
    platform: "win32",
    runtimeDefines: [],
    extraRuntimeSources: ["scr_win.c"],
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
    omitOptionalSources: ["scr_node_island.c"],
    systemLibraries: [
      { name: "advapi32", predicate: true },
      { name: "iphlpapi", predicate: true },
      { name: "ws2_32", predicate: true },
      { name: "bcrypt", predicate: "tlsEffective" },
      { name: "crypt32", predicate: "tlsCaEffective" },
    ],
  };
}
