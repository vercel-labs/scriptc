import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
if (
  process.env.SCRIPTC_BUILD_CROSS !== "1" &&
  (process.platform !== "darwin" || process.arch !== "x64")
) {
  process.stdout.write("@scriptc/runtime-darwin-x64: skipped on this host\n");
  process.exit(0);
}
process.env.SCRIPTC_RUNTIME_PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.SCRIPTC_RUNTIME_PACK_CONFIG = JSON.stringify({
  platform: "darwin",
  runtimeDefines: [],
  threadArgs: ["-pthread"],
  target: {
    name: "macos-x64",
    llvm_triple: "x86_64-apple-macosx14.0.0",
    architecture: "x64",
    object_format: "macho",
    minimum_os: "14.0",
  },
  targetArgs: ["-target", "x86_64-apple-macosx14.0.0"],
  // The ICU archive builds with Zig's C++ driver, which spells the target
  // its own way.
  zigTargetArgs: ["-target", "x86_64-macos.14.0"],
  compileFlags: [],
  // Intl over ICU built into the pack, as linux-x64-gnu builds it: the
  // pinned ICU 78.3 release compiles with Zig's C++ driver for this target,
  // so an Intl binary prints what Node's ICU prints on every macOS release,
  // not only one whose system libicucore happens to be the same major. The
  // pack ships the same data file the Linux pack ships; programs without Intl
  // link none of it.
  icu: true,
  systemLibraries: [
    { name: "System", predicate: true },
    { name: "m", predicate: "dynamic" },
  ],
});
await import("../../runtime-pack-common/scripts/build.mjs");
