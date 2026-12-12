import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
if (
  process.env.SCRIPTC_BUILD_CROSS !== "1" &&
  (process.platform !== "darwin" || process.arch !== "arm64")
) {
  process.stdout.write("@scriptc/runtime-darwin-arm64: skipped on this host\n");
  process.exit(0);
}
// The pack builds with the shared builder and matrix
// (runtime-pack-common/scripts/build.mjs, runtime-pack-matrix.mjs), as every
// other platform pack does, so its runtime units, vendor archives and macros
// cannot drift from theirs.
process.env.SCRIPTC_RUNTIME_PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.SCRIPTC_RUNTIME_PACK_CONFIG = JSON.stringify({
  platform: "darwin",
  runtimeDefines: [],
  threadArgs: ["-pthread"],
  target: {
    name: "macos-arm64",
    llvm_triple: "arm64-apple-macosx14.0.0",
    architecture: "arm64",
    object_format: "macho",
    minimum_os: "14.0",
  },
  targetArgs: ["-target", "arm64-apple-macosx14.0.0"],
  // The ICU archive builds with Zig's C++ driver, which spells the target
  // its own way.
  zigTargetArgs: ["-target", "aarch64-macos.14.0"],
  // ld64 dead-strips Mach-O symbol subsections without an ELF-style compile
  // flag; the compiler passes -Wl,-dead_strip when it links.
  compileFlags: [],
  // Intl over ICU built into the pack, as linux-x64-gnu builds it: the
  // pinned ICU 78.3 release compiles with Zig's C++ driver for this target,
  // so an Intl binary prints what Node's ICU prints on every macOS release,
  // not only one whose system libicucore happens to be the same major. The
  // pack ships the same data file the Linux pack ships; programs without Intl
  // link none of it.
  icu: true,
  systemLibraries: [{ name: "System", predicate: true }],
});
await import("../../runtime-pack-common/scripts/build.mjs");
