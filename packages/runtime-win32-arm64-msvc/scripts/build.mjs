import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { windowsArm64RuntimeConfig } from "./config.mjs";
// Windows ARM64 has no hosted build host in this repository, so this pack is
// always cross-compiled with Zig's aarch64-windows-gnu sysroot (config.mjs).
process.env.SCRIPTC_RUNTIME_PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// The helper emits an ARM64 COFF object for the MSVC-flavored triple, whose
// ABI Windows ARM64 shares with Zig's MinGW sysroot. Build the runtime
// against that sysroot, as the x64 Windows pack does.
process.env.SCRIPTC_RUNTIME_PACK_CONFIG = JSON.stringify(windowsArm64RuntimeConfig());
await import("../../runtime-pack-common/scripts/build.mjs");
