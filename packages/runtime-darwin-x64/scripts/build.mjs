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
  compileFlags: [],
  // Intl over the system ICU: macOS ships libicucore (ICU 78, the same C API
  // with symbol renaming off), so the pack links no ICU object and carries
  // only the data file, which the compiler installs beside an Intl binary.
  // The runtime opens the library and installs that data (see
  // packages/runtime/src/scr_intl_icu_system.c).
  icu: "system",
  systemLibraries: [
    { name: "System", predicate: true },
    { name: "m", predicate: "dynamic" },
  ],
});
await import("../../runtime-pack-common/scripts/build.mjs");
