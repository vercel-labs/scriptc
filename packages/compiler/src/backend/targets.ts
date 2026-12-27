import type { NativeOptimization } from "./optimization.js";
import { release } from "node:os";

/** Helpers run on the build host and emit every supported target ABI. */
export interface NativeHelperSpec {
  packageName: string;
  /** The helper protocol reports this primary target and its layout. */
  defaultTarget: string;
  defaultDataLayout: string;
  backend: "AArch64" | "X86" | "WebAssembly";
}

export type NativeTargetName =
  | "macos-arm64"
  | "macos-x64"
  | "linux-x64-gnu"
  | "linux-arm64-gnu"
  | "windows-x64-msvc"
  | "windows-arm64-msvc"
  | "linux-x64-musl"
  | "linux-arm64-musl"
  | "wasm32-wasi"
  | "wasm32-wasip2"
  | "ios-arm64"
  | "ios-simulator-arm64"
  | "android-arm64";

export type NativeObjectFormat = "macho" | "elf" | "coff" | "wasm";
export type NativeTargetPlatform = "darwin" | "linux" | "win32" | "wasi";

/** Clang's C ABI requires callers and callees to extend 8/16-bit integers
 * on Darwin, SysV x86-64, and WebAssembly. AAPCS64 and Win64 instead leave
 * the upper register bits unspecified. This is independent of whether a
 * packaged codegen helper is available on the build host. */
export function ffiExtendsNarrowIntegers(
  triple: string | undefined,
  hostPlatform: string = process.platform,
  hostArch: string = process.arch,
): boolean {
  if (!triple) return hostPlatform === "darwin" || (hostArch === "x64" && hostPlatform !== "win32");
  return (
    triple.includes("apple") ||
    triple.includes("darwin") ||
    triple.includes("macos") ||
    triple.startsWith("wasm32-") ||
    (triple.startsWith("x86_64-") && !triple.includes("windows"))
  );
}

export type WindowsSubsystem = "console" | "gui";

/** Select the PE subsystem through either supported compiler-driver route.
 * An omitted or explicit console selection retains the driver's default. */
export function windowsSubsystemLinkerArgs(
  platform: string,
  subsystem: WindowsSubsystem | undefined,
): string[] {
  if (subsystem === undefined) return [];
  if (subsystem !== "console" && subsystem !== "gui") {
    throw new Error(`unknown Windows subsystem '${String(subsystem)}' (supported: console, gui)`);
  }
  if (platform !== "win32") {
    throw new Error("--windows-subsystem requires a Windows executable target");
  }
  return subsystem === "gui" ? ["-Wl,--subsystem,windows"] : [];
}

/** Linker flags that belong to an optimization posture rather than the
 * target ABI. Zig's WASI runtime objects carry DWARF custom sections even
 * when compiled with -O2; release executables discard that non-runtime
 * payload, while dev executables retain it for inspection and debugging.
 *
 * Windows needs the same request for a different reason: zig hands COFF
 * links to lld-link with /DEBUG, which implies /OPT:NOREF and therefore
 * disables the COMDAT elimination that keeps each executable to the runtime
 * functions it reaches (the --gc-sections this compiler asks for is a
 * GNU-flavor flag zig drops on that route). Asking for no debug info keeps
 * zig off that route, so a release hello is the runtime it uses rather than
 * the whole pack; dev keeps its debug info and the option to debug a build.
 *
 * musl executables link zig's own build of musl statically, and its objects
 * carry DWARF that names the build host's zig installation and the link's
 * temporary directory. None of it describes the program: the runtime pack
 * has no debug info, and a release program object has none either. Dropping
 * it takes a release hello from 1.8 MB to 87 KB; dev keeps it beside the
 * program's own line tables. zig has one strip setting and passes lld
 * `--strip-all` for it, so the executable's symbol table goes with the
 * debug sections. */
export function executableOptimizationLinkerArgs(
  platform: string,
  optimization: NativeOptimization,
  musl = false,
): string[] {
  const stripped = platform === "wasi" || platform === "win32" || (platform === "linux" && musl);
  return stripped && optimization !== "dev" ? ["-Wl,--strip-debug"] : [];
}

/** Linker flags that harden an executable and cost nothing while it runs.
 *
 * A glibc executable resolves every imported function when it loads
 * (`-z now`), after which the loader makes the tables that hold their
 * addresses read-only (`-z relro`): a stray write can then no longer redirect
 * a later libc call. Lazy binding would resolve each import on its first
 * call instead, and leave the table writable for the life of the process.
 * Resolving the imports a run never calls is the whole cost: nothing
 * measurable in hello, and at most 18 microseconds of start-up (1%) in
 * programs with 70 to 130 imports. Zig asks its linker for both by default,
 * so glibc targets that zig links (cross-compiled ones) already have them;
 * the host's clang does not. musl executables are static and import
 * nothing. */
export function executableHardeningLinkerArgs(platform: string, musl: boolean): string[] {
  return platform === "linux" && !musl ? ["-Wl,-z,relro,-z,now"] : [];
}

/** Remove symbol/debug payload at link time so the executable cache stores
 * the same bytes the user receives, including for cross-compiled targets. */
export function executableStripLinkerArgs(platform: string, strip: boolean): string[] {
  if (!strip) return [];
  switch (platform) {
    case "darwin":
      return ["-Wl,-S,-x"];
    case "linux":
    case "win32":
      return ["-Wl,-s"];
    case "wasi":
      return ["-Wl,--strip-all"];
    default:
      throw new Error(`--strip is not supported for the ${platform} executable target`);
  }
}

/** The Node-API symbol families an addon resolves against its host process:
 * `napi_*` is the classic ABI, `node_api_*` the names a context-aware addon
 * registers. A Mach-O symbol's leading underscore is part of its link name. */
const NAPI_SYMBOL_PATTERNS = ["napi_*", "node_api_*"] as const;

/** Export exactly the Node-API ABI from the executable's dynamic symbol
 * table: a `.node` addon leaves napi_* undefined and the loader resolves
 * them against the host process, so they must be visible to the dynamic
 * linker even though no program object references them. `--gc-sections`
 * alone would otherwise drop every one. The patterns cover the napi_* and
 * node_api_* families only: an unrelated scr_* symbol stays private, unlike
 * `-rdynamic`, which would export the whole runtime and widen every
 * program's symbol table.
 *
 * ELF (lld and GNU ld) and Mach-O (ld64) accept glob patterns on their
 * export flags. Windows needs no flag: the unit marks every definition
 * `__declspec(dllexport)`, which the MinGW driver-as-linker honors for an
 * executable's export directory. */
export function executableNapiLinkerArgs(platform: string, napi: boolean): string[] {
  if (!napi) return [];
  switch (platform) {
    case "linux":
      return NAPI_SYMBOL_PATTERNS.map((pattern) => `-Wl,--export-dynamic-symbol=${pattern}`);
    case "darwin":
      return NAPI_SYMBOL_PATTERNS.map((pattern) => `-Wl,-exported_symbol,_${pattern}`);
    case "win32":
      return [];
    default:
      throw new Error(`Node-API addon loading is not supported for the ${platform} platform`);
  }
}

/** The export flags of `executableNapiLinkerArgs` for a link lld runs itself,
 * without the `-Wl,` spelling a compiler driver would strip: the bundled link
 * names them on the helper's lld command line. Windows has no flag, since the
 * addon host marks every definition `__declspec(dllexport)`. */
export function executableNapiBundledArgs(platform: string, napi: boolean): string[] {
  if (!napi) return [];
  switch (platform) {
    case "linux":
      return NAPI_SYMBOL_PATTERNS.map((pattern) => `--export-dynamic-symbol=${pattern}`);
    case "darwin":
      return NAPI_SYMBOL_PATTERNS.flatMap((pattern) => ["-exported_symbol", `_${pattern}`]);
    case "win32":
      return [];
    default:
      throw new Error(`Node-API addon loading is not supported for the ${platform} platform`);
  }
}

/** Why a `--static` request cannot be linked, or null when it can. A glibc
 * executable links statically only through the host's clang driver: zig,
 * which links cross-compiled glibc targets, links glibc dynamically. */
export function staticLinkRefusal(options: {
  staticLink: boolean | undefined;
  outputKind: string;
  sanitize: boolean;
  target: Pick<NativeTargetSpec, "name" | "platform" | "defaultLinker"> | null;
}): string | null {
  if (options.staticLink !== true) return null;
  if (options.outputKind !== "exe") return "--static is only supported for executable output";
  if (options.sanitize)
    return "--static cannot be combined with --sanitize; AddressSanitizer requires a dynamically linked executable";
  const target = options.target;
  if (target === null || target.platform !== "linux")
    return "--static is only supported for Linux executables";
  if (!target.name.endsWith("-musl") && target.defaultLinker === "zig")
    return "--static links glibc from the build host and is only supported for the host's own glibc target; use an <arch>-linux-musl target to cross-compile a static executable";
  return null;
}

/** Link the C library and the other system libraries into the executable.
 * glibc executables link as static PIE, so the kernel still loads them at a
 * random address; musl executables are always linked statically. */
export function executableStaticLinkerArgs(
  target: Pick<NativeTargetSpec, "name" | "platform" | "defaultLinker">,
  staticLink: boolean,
): string[] {
  if (!staticLink) return [];
  const refusal = staticLinkRefusal({ staticLink, outputKind: "exe", sanitize: false, target });
  if (refusal !== null) throw new Error(refusal);
  return target.name.endsWith("-musl") ? [] : ["-static-pie"];
}

/** The link map a `--static` glibc link writes to `path`, which
 * staticExecutableRefusal reads. `-Xlinker` keeps the path one argument
 * through the driver and into the linker's job. */
export function staticLinkMapArgs(
  target: Pick<NativeTargetSpec, "name">,
  staticLink: boolean,
  path: string,
): string[] {
  return staticLink && !target.name.endsWith("-musl") ? ["-Xlinker", "-Map", "-Xlinker", path] : [];
}

/** The libc.a members of glibc's NSS loader: nss_module.o (glibc 2.33 and
 * later) and nsswitch.o. */
const GLIBC_NSS_LOADER_MEMBER = /libc\.a\((?:nss_module|nsswitch)\.o\)/;

/** Whether a link map line places code from an archive member in the
 * output: lld lists the input sections it kept (`… libc.a(m.o):(.text)`),
 * GNU ld each input section with its size (` .text 0x… 0x… …libc.a(m.o)`),
 * and lists sections that relaxation emptied with size 0. */
function keepsText(line: string): boolean {
  return /\):\(\.text\)\s*$/.test(line) || /^\s*\.text\s+0x[0-9a-f]+\s+0x0*[1-9a-f]/.test(line);
}

/** Why a linked `--static` executable is refused, or null. A static glibc
 * executable answers host, user and group lookups with glibc's built-in
 * `files` and `dns` sources, and loads every other module the run host's
 * nsswitch.conf names from that host, which glibc supports only for the
 * glibc version the executable was linked with. `linkMap` is the link's
 * map (staticLinkMapArgs): the executable has the NSS loader when the map
 * places the loader's code in it. GNU ld lists the input sections that
 * garbage collection discarded before its memory map. */
export function staticExecutableRefusal(
  target: Pick<NativeTargetSpec, "name">,
  staticLink: boolean,
  linkMap: string,
): string | null {
  if (!staticLink || target.name.endsWith("-musl")) return null;
  const memoryMap = linkMap.indexOf("Linker script and memory map");
  const kept = memoryMap === -1 ? linkMap : linkMap.slice(memoryMap);
  const loader = kept
    .split("\n")
    .some((line) => GLIBC_NSS_LOADER_MEMBER.test(line) && keepsText(line));
  if (!loader) return null;
  return "--static cannot link this program: its executable includes host, user or group name lookups (which dns.lookup, net and http connections, fetch and os.userInfo use), and a statically linked glibc executable loads the NSS modules for those lookups from the run host, which glibc supports only for the glibc version it was linked with. Build without --static, or use an <arch>-linux-musl target";
}

/** The note a failed `--static` glibc link adds to the linker's error. */
export function staticLinkFailureNote(
  target: Pick<NativeTargetSpec, "name">,
  staticLink: boolean,
): string {
  return staticLink && !target.name.endsWith("-musl")
    ? "\n--static links glibc's static libraries (libc.a, libm.a), which the libc6-dev package installs on Debian and Ubuntu and glibc-static on Fedora"
    : "";
}

export interface NativeTargetSpec {
  /** Stable scriptc-facing identity used in cache keys and diagnostics. */
  name: NativeTargetName;
  llvmTriple: string;
  dataLayout: string;
  cpu: "generic";
  features: "";
  pointerBits: 32 | 64;
  endianness: "little";
  objectFormat: NativeObjectFormat;
  relocationModel: "pic";
  codeModel: "small";
  /** OS deployment level, libc floor, or WASI ABI contract. */
  minimumOs: string;
  /** Minimum host contract for the helper package itself. */
  helperMinimumOs: string;
  architecture: "arm64" | "x64" | "wasm32";
  platform: NativeTargetPlatform;
  outputSuffixes: { asm: ".s" | ".asm"; obj: ".o" | ".obj"; exe: "" | ".exe" | ".wasm" };
  /** Arguments for the platform linker driver once scriptc has produced an
   * object. These are target ABI policy, rather than C compiler settings. */
  executableLinkerArgs: readonly string[];
  defaultLinker: string;
  defaultLinkerArgs: readonly string[];
  /** Driver spelling for the native-codegen triple. Linker drivers such as
   * zig use a different user-facing triple from LLVM's canonical spelling. */
  linkerTargetTriple: string;
  runtimeSystemLibraries: readonly string[];
  /** A source-level flag needed by the matching precompiled runtime units.
   * The helper's program object never needs this (it is already LLVM IR). */
  runtimeCompileDefines: readonly string[];
  supports: { asm: boolean; obj: boolean; exe: boolean; library: boolean };
  /** Primary host-native helper. The resolved helper can differ for WASI. */
  helperPackage: string;
  helper: NativeHelperSpec;
  llvmBackend: NativeHelperSpec["backend"];
  hostHelpers?: Partial<Record<NativeHelperHost, NativeHelperSpec>>;
  runtimePackPackage: string;
  /** Whether the runtime pack can host a program that calls into Node.js
   * (@scriptc/node). Its island units include an assembly context switch, so
   * a pack for a target without one carries no island runtime. */
  nodeIslands: boolean;
  /** The manifest target a shared runtime pack names, when it differs from the
   * scriptc target name (a component target links the core target's pack). */
  runtimePackTargetName?: NativeTargetName;
  /** The linked core module is wrapped into a WASI 0.2 component
   * (wasi-component.ts). */
  wasmComponent?: boolean;
}

export type NativeHelperHost =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-x64-gnu"
  | "linux-x64-musl"
  | "linux-arm64-gnu"
  | "linux-arm64-musl"
  | "win32-x64";

export type LinuxLibc = "gnu" | "musl";

const ARM64_DARWIN_LAYOUT =
  "e-m:o-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-n32:64-S128-Fn32";
const X64_DARWIN_LAYOUT =
  "e-m:o-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128";
const X64_ELF_LAYOUT =
  "e-m:e-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128";
const ARM64_ELF_LAYOUT =
  "e-m:e-p270:32:32-p271:32:32-p272:64:64-i8:8:32-i16:16:32-i64:64-i128:128-n32:64-S128-Fn32";
const X64_COFF_LAYOUT =
  "e-m:w-p270:32:32-p271:32:32-p272:64:64-i64:64-i128:128-f80:128-n8:16:32:64-S128";
// AArch64 Windows shares the AArch64 layout and only changes the object
// format's mangling (w = COFF); the helper reports it for a
// aarch64-pc-windows-msvc target machine.
const ARM64_COFF_LAYOUT =
  "e-m:w-p270:32:32-p271:32:32-p272:64:64-p:64:64-i32:32-i64:64-i128:128-n32:64-S128-Fn32";
const WASI_LAYOUT = "e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-i128:128-n32:64-S128-ni:1:10:20";

/** The data layout of an LLVM target triple's target, for a build naming a
 * triple this host has no NativeTargetSpec for: the module header must name
 * the alignments its emission used. */
export function dataLayoutForTriple(triple: string): string | undefined {
  const value = triple.toLowerCase();
  const arm = value.startsWith("aarch64") || value.startsWith("arm64");
  if (value.includes("apple")) return arm ? ARM64_DARWIN_LAYOUT : X64_DARWIN_LAYOUT;
  if (value.includes("windows")) return X64_COFF_LAYOUT;
  if (value.includes("wasi")) return WASI_LAYOUT;
  if (value.includes("linux"))
    return arm ? ARM64_ELF_LAYOUT : value.includes("musl") ? X64_ELF_LAYOUT : X64_ELF_LAYOUT;
  return undefined;
}

const DARWIN_ARM64_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-darwin-arm64",
  defaultTarget: "arm64-apple-macosx14.0.0",
  defaultDataLayout: ARM64_DARWIN_LAYOUT,
  backend: "AArch64",
};
const DARWIN_X64_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-darwin-x64",
  defaultTarget: "x86_64-apple-macosx14.0.0",
  defaultDataLayout: X64_DARWIN_LAYOUT,
  backend: "X86",
};
const LINUX_X64_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-linux-x64-gnu",
  defaultTarget: "x86_64-unknown-linux-gnu",
  defaultDataLayout: X64_ELF_LAYOUT,
  backend: "X86",
};
const LINUX_ARM64_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-linux-arm64-gnu",
  defaultTarget: "aarch64-unknown-linux-gnu",
  defaultDataLayout: ARM64_ELF_LAYOUT,
  backend: "AArch64",
};
const LINUX_X64_MUSL_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-linux-x64-musl",
  defaultTarget: "x86_64-unknown-linux-musl",
  defaultDataLayout: X64_ELF_LAYOUT,
  backend: "X86",
};
const LINUX_ARM64_MUSL_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-linux-arm64-musl",
  defaultTarget: "aarch64-unknown-linux-musl",
  defaultDataLayout: ARM64_ELF_LAYOUT,
  backend: "AArch64",
};
const WINDOWS_X64_HELPER: NativeHelperSpec = {
  packageName: "@scriptc/llvm-win32-x64-msvc",
  defaultTarget: "x86_64-pc-windows-msvc",
  defaultDataLayout: X64_COFF_LAYOUT,
  backend: "X86",
};

export const MACOS_ARM64_TARGET: NativeTargetSpec = {
  name: "macos-arm64",
  llvmTriple: "arm64-apple-macosx14.0.0",
  dataLayout: ARM64_DARWIN_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 64,
  endianness: "little",
  objectFormat: "macho",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "14.0",
  helperMinimumOs: "15.0",
  architecture: "arm64",
  platform: "darwin",
  outputSuffixes: { asm: ".s", obj: ".o", exe: "" },
  executableLinkerArgs: ["-target", "arm64-apple-macosx14.0.0", "-pthread", "-Wl,-dead_strip"],
  defaultLinker: "clang",
  defaultLinkerArgs: [],
  runtimeSystemLibraries: ["System"],
  linkerTargetTriple: "arm64-apple-macosx14.0.0",
  runtimeCompileDefines: [],
  supports: { asm: true, obj: true, exe: true, library: true },
  helperPackage: DARWIN_ARM64_HELPER.packageName,
  helper: DARWIN_ARM64_HELPER,
  llvmBackend: "AArch64",
  runtimePackPackage: "@scriptc/runtime-darwin-arm64",
  nodeIslands: true,
};

export const MACOS_X64_TARGET: NativeTargetSpec = {
  name: "macos-x64",
  llvmTriple: "x86_64-apple-macosx14.0.0",
  dataLayout: X64_DARWIN_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 64,
  endianness: "little",
  objectFormat: "macho",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "14.0",
  helperMinimumOs: "15.0",
  architecture: "x64",
  platform: "darwin",
  outputSuffixes: { asm: ".s", obj: ".o", exe: "" },
  executableLinkerArgs: ["-target", "x86_64-apple-macosx14.0.0", "-pthread", "-Wl,-dead_strip"],
  defaultLinker: "clang",
  defaultLinkerArgs: [],
  runtimeSystemLibraries: ["System"],
  linkerTargetTriple: "x86_64-apple-macosx14.0.0",
  runtimeCompileDefines: [],
  supports: { asm: true, obj: true, exe: true, library: true },
  helperPackage: DARWIN_X64_HELPER.packageName,
  helper: DARWIN_X64_HELPER,
  llvmBackend: "X86",
  runtimePackPackage: "@scriptc/runtime-darwin-x64",
  nodeIslands: true,
};

export const LINUX_X64_GNU_TARGET: NativeTargetSpec = {
  name: "linux-x64-gnu",
  llvmTriple: "x86_64-unknown-linux-gnu",
  dataLayout: X64_ELF_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 64,
  endianness: "little",
  objectFormat: "elf",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "glibc 2.34",
  helperMinimumOs: "static Linux executable",
  architecture: "x64",
  platform: "linux",
  outputSuffixes: { asm: ".s", obj: ".o", exe: "" },
  executableLinkerArgs: [
    "-target",
    "x86_64-unknown-linux-gnu",
    "-pthread",
    "-Wl,--gc-sections",
    ...executableHardeningLinkerArgs("linux", false),
  ],
  defaultLinker: "clang",
  defaultLinkerArgs: [],
  runtimeSystemLibraries: ["m"],
  linkerTargetTriple: "x86_64-unknown-linux-gnu",
  runtimeCompileDefines: ["_GNU_SOURCE"],
  supports: { asm: true, obj: true, exe: true, library: true },
  helperPackage: LINUX_X64_HELPER.packageName,
  helper: LINUX_X64_HELPER,
  llvmBackend: "X86",
  runtimePackPackage: "@scriptc/runtime-linux-x64-gnu",
  nodeIslands: true,
};

export const LINUX_ARM64_GNU_TARGET: NativeTargetSpec = {
  name: "linux-arm64-gnu",
  llvmTriple: "aarch64-unknown-linux-gnu",
  dataLayout: ARM64_ELF_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 64,
  endianness: "little",
  objectFormat: "elf",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "glibc 2.34",
  helperMinimumOs: "static Linux executable",
  architecture: "arm64",
  platform: "linux",
  outputSuffixes: { asm: ".s", obj: ".o", exe: "" },
  executableLinkerArgs: [
    "-target",
    "aarch64-unknown-linux-gnu",
    "-pthread",
    "-Wl,--gc-sections",
    ...executableHardeningLinkerArgs("linux", false),
  ],
  defaultLinker: "clang",
  defaultLinkerArgs: [],
  runtimeSystemLibraries: ["m"],
  linkerTargetTriple: "aarch64-unknown-linux-gnu",
  runtimeCompileDefines: ["_GNU_SOURCE"],
  supports: { asm: true, obj: true, exe: true, library: true },
  helperPackage: LINUX_ARM64_HELPER.packageName,
  helper: LINUX_ARM64_HELPER,
  llvmBackend: "AArch64",
  runtimePackPackage: "@scriptc/runtime-linux-arm64-gnu",
  nodeIslands: true,
};

export const WINDOWS_X64_MSVC_TARGET: NativeTargetSpec = {
  name: "windows-x64-msvc",
  llvmTriple: "x86_64-pc-windows-msvc",
  dataLayout: X64_COFF_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 64,
  endianness: "little",
  objectFormat: "coff",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "Windows 10",
  helperMinimumOs: "Windows 10",
  architecture: "x64",
  platform: "win32",
  outputSuffixes: { asm: ".asm", obj: ".obj", exe: ".exe" },
  // The runtime pack is built against Zig's MinGW-compatible Windows sysroot;
  // its x64 COFF ABI is compatible with the helper's MSVC-flavored object.
  executableLinkerArgs: ["-target", "x86_64-windows-gnu", "-Wl,--gc-sections"],
  defaultLinker: "zig",
  defaultLinkerArgs: ["cc"],
  runtimeSystemLibraries: ["advapi32", "iphlpapi", "ws2_32"],
  linkerTargetTriple: "x86_64-windows-gnu",
  runtimeCompileDefines: [],
  supports: { asm: true, obj: true, exe: true, library: true },
  helperPackage: WINDOWS_X64_HELPER.packageName,
  helper: WINDOWS_X64_HELPER,
  llvmBackend: "X86",
  runtimePackPackage: "@scriptc/runtime-win32-x64-msvc",
  nodeIslands: true,
};

export const WINDOWS_ARM64_MSVC_TARGET: NativeTargetSpec = {
  // Windows ARM64 has one C ABI, so the helper's MSVC-flavored object and
  // the Zig-built GNU runtime pack link together as they do on x64.
  name: "windows-arm64-msvc",
  llvmTriple: "aarch64-pc-windows-msvc",
  dataLayout: ARM64_COFF_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 64,
  endianness: "little",
  objectFormat: "coff",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "Windows 10",
  helperMinimumOs: "Windows 10",
  architecture: "arm64",
  platform: "win32",
  outputSuffixes: { asm: ".asm", obj: ".obj", exe: ".exe" },
  executableLinkerArgs: ["-target", "aarch64-windows-gnu", "-Wl,--gc-sections"],
  defaultLinker: "zig",
  defaultLinkerArgs: ["cc"],
  runtimeSystemLibraries: ["advapi32", "iphlpapi", "ws2_32"],
  linkerTargetTriple: "aarch64-windows-gnu",
  runtimeCompileDefines: [],
  // Native FFI library mode combines COFF objects with an x64-only localizer
  // (object-localize.ts); the executable target this pack serves needs none.
  supports: { asm: true, obj: true, exe: true, library: false },
  helperPackage: WINDOWS_X64_HELPER.packageName,
  helper: WINDOWS_X64_HELPER,
  llvmBackend: "AArch64",
  runtimePackPackage: "@scriptc/runtime-win32-arm64-msvc",
  // No island runtime: scr_node_island.c's context switch is x64 assembly,
  // and the pack omits it. The compiler refuses @scriptc/node for this
  // target with SC3002 instead of failing the link.
  nodeIslands: false,
};

export const LINUX_X64_MUSL_TARGET: NativeTargetSpec = {
  ...LINUX_X64_GNU_TARGET,
  name: "linux-x64-musl",
  llvmTriple: "x86_64-unknown-linux-musl",
  minimumOs: "musl 1.2",
  helperMinimumOs: "static Linux executable",
  executableLinkerArgs: ["-target", "x86_64-unknown-linux-musl", "-pthread", "-Wl,--gc-sections"],
  defaultLinker: "zig",
  defaultLinkerArgs: ["cc"],
  linkerTargetTriple: "x86_64-linux-musl",
  runtimePackPackage: "@scriptc/runtime-linux-x64-musl",
  runtimeCompileDefines: ["_GNU_SOURCE", "SCR_MUSL"],
  helperPackage: LINUX_X64_MUSL_HELPER.packageName,
  helper: LINUX_X64_MUSL_HELPER,
};

export const LINUX_ARM64_MUSL_TARGET: NativeTargetSpec = {
  ...LINUX_ARM64_GNU_TARGET,
  name: "linux-arm64-musl",
  llvmTriple: "aarch64-unknown-linux-musl",
  minimumOs: "musl 1.2",
  helperMinimumOs: "static Linux executable",
  executableLinkerArgs: ["-target", "aarch64-unknown-linux-musl", "-pthread", "-Wl,--gc-sections"],
  defaultLinker: "zig",
  defaultLinkerArgs: ["cc"],
  linkerTargetTriple: "aarch64-linux-musl",
  runtimePackPackage: "@scriptc/runtime-linux-arm64-musl",
  runtimeCompileDefines: ["_GNU_SOURCE", "SCR_MUSL"],
  helperPackage: LINUX_ARM64_MUSL_HELPER.packageName,
  helper: LINUX_ARM64_MUSL_HELPER,
};

export const WASM32_WASI_TARGET: NativeTargetSpec = {
  name: "wasm32-wasi",
  llvmTriple: "wasm32-unknown-wasi",
  dataLayout: WASI_LAYOUT,
  cpu: "generic",
  features: "",
  pointerBits: 32,
  endianness: "little",
  objectFormat: "wasm",
  relocationModel: "pic",
  codeModel: "small",
  minimumOs: "WASI Preview 1",
  helperMinimumOs: "host helper contract",
  architecture: "wasm32",
  platform: "wasi",
  outputSuffixes: { asm: ".s", obj: ".o", exe: ".wasm" },
  executableLinkerArgs: ["-target", "wasm32-wasi"],
  defaultLinker: "zig",
  defaultLinkerArgs: ["cc"],
  linkerTargetTriple: "wasm32-wasi",
  runtimeSystemLibraries: ["wasi-emulated-signal", "wasi-emulated-process-clocks"],
  runtimeCompileDefines: ["_GNU_SOURCE", "_WASI_EMULATED_SIGNAL", "_WASI_EMULATED_PROCESS_CLOCKS"],
  supports: { asm: true, obj: true, exe: true, library: true },
  helperPackage: DARWIN_ARM64_HELPER.packageName,
  helper: DARWIN_ARM64_HELPER,
  llvmBackend: "WebAssembly",
  hostHelpers: {
    "darwin-arm64": DARWIN_ARM64_HELPER,
    "darwin-x64": DARWIN_X64_HELPER,
    "linux-x64-gnu": LINUX_X64_HELPER,
    "linux-x64-musl": LINUX_X64_MUSL_HELPER,
    "linux-arm64-gnu": LINUX_ARM64_HELPER,
    "linux-arm64-musl": LINUX_ARM64_MUSL_HELPER,
    "win32-x64": WINDOWS_X64_HELPER,
  },
  runtimePackPackage: "@scriptc/runtime-wasm32-wasi",
  nodeIslands: true,
};

/** WASI 0.2 (the component model) is the same preview1 core module as
 * wasm32-wasi, wrapped after linking into a component with the pinned
 * preview1 adapter (wasi-component.ts). Emission, linking, and the runtime
 * pack are identical; only the post-link wrap differs. */
export const WASM32_WASIP2_TARGET: NativeTargetSpec = {
  ...WASM32_WASI_TARGET,
  name: "wasm32-wasip2",
  // The packed runtime objects are the preview1 core's, so the pack identity
  // (minimumOs included) stays the core target's; only the post-link wrap
  // makes the output a WASI 0.2 component.
  runtimePackTargetName: "wasm32-wasi",
  wasmComponent: true,
};

export const IOS_ARM64_TARGET: NativeTargetSpec = {
  ...MACOS_ARM64_TARGET,
  name: "ios-arm64",
  llvmTriple: "arm64-apple-ios15.0.0",
  minimumOs: "15.0",
  linkerTargetTriple: "aarch64-ios.15.0",
  supports: { asm: true, obj: true, exe: false, library: true },
  runtimePackPackage: "@scriptc/runtime-ios-arm64",
};

export const IOS_SIMULATOR_ARM64_TARGET: NativeTargetSpec = {
  ...IOS_ARM64_TARGET,
  name: "ios-simulator-arm64",
  llvmTriple: "arm64-apple-ios15.0.0-simulator",
  linkerTargetTriple: "aarch64-ios.15.0-simulator",
  runtimePackPackage: "@scriptc/runtime-ios-simulator-arm64",
};

export const ANDROID_ARM64_TARGET: NativeTargetSpec = {
  ...LINUX_ARM64_GNU_TARGET,
  name: "android-arm64",
  llvmTriple: "aarch64-unknown-linux-android26",
  minimumOs: "Android 26",
  defaultLinker: "zig",
  defaultLinkerArgs: ["cc"],
  linkerTargetTriple: "aarch64-linux-android.26",
  supports: { asm: true, obj: true, exe: false, library: true },
  runtimePackPackage: "@scriptc/runtime-android-arm64",
};

export const NATIVE_TARGETS = [
  MACOS_ARM64_TARGET,
  MACOS_X64_TARGET,
  LINUX_X64_GNU_TARGET,
  LINUX_ARM64_GNU_TARGET,
  WINDOWS_X64_MSVC_TARGET,
  WINDOWS_ARM64_MSVC_TARGET,
  LINUX_X64_MUSL_TARGET,
  LINUX_ARM64_MUSL_TARGET,
  WASM32_WASI_TARGET,
  WASM32_WASIP2_TARGET,
  IOS_ARM64_TARGET,
  IOS_SIMULATOR_ARM64_TARGET,
  ANDROID_ARM64_TARGET,
] as const;

let linuxLibcMemo: LinuxLibc | undefined;

function detectedLinuxLibc(): LinuxLibc {
  if (linuxLibcMemo !== undefined) return linuxLibcMemo;
  // Node exposes glibc's runtime version without any external command or
  // filesystem probe. Its absence on Linux is the portable musl signal used
  // by npm's own optional-dependency selection conventions. The host libc
  // cannot change within this process, and generating a full report is costly.
  const report = process.report?.getReport() as
    | { header?: { glibcVersionRuntime?: unknown } }
    | undefined;
  const header = report?.header;
  linuxLibcMemo = typeof header?.glibcVersionRuntime === "string" ? "gnu" : "musl";
  return linuxLibcMemo;
}

function helperHost(
  platform: NodeJS.Platform,
  arch: string,
  linuxLibc?: LinuxLibc,
): NativeHelperHost | null {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  if (platform === "linux" && arch === "x64")
    return `linux-x64-${linuxLibc ?? detectedLinuxLibc()}`;
  if (platform === "linux" && arch === "arm64")
    return `linux-arm64-${linuxLibc ?? detectedLinuxLibc()}`;
  if (platform === "win32" && arch === "x64") return "win32-x64";
  return null;
}

export function nativeHelperForTarget(
  target: NativeTargetSpec,
  hostPlatform: NodeJS.Platform = process.platform,
  hostArch: string = process.arch,
  linuxLibc?: LinuxLibc,
): NativeHelperSpec | null {
  const host = helperHost(hostPlatform, hostArch, linuxLibc);
  if (host === null) return null;
  switch (host) {
    case "darwin-arm64":
      return DARWIN_ARM64_HELPER;
    case "darwin-x64":
      return DARWIN_X64_HELPER;
    case "linux-x64-gnu":
      return LINUX_X64_HELPER;
    case "linux-arm64-gnu":
      return LINUX_ARM64_HELPER;
    case "linux-x64-musl":
      return LINUX_X64_MUSL_HELPER;
    case "linux-arm64-musl":
      return LINUX_ARM64_MUSL_HELPER;
    case "win32-x64":
      return WINDOWS_X64_HELPER;
  }
}

function nativeHostTarget(
  hostPlatform: NodeJS.Platform,
  hostArch: string,
  hostRelease: string,
  linuxLibc?: LinuxLibc,
): NativeTargetSpec | null {
  if (hostPlatform === "darwin") {
    const major = Number.parseInt(hostRelease.split(".", 1)[0] ?? "", 10);
    if (!Number.isFinite(major) || major < 24) return null;
    return hostArch === "arm64" ? MACOS_ARM64_TARGET : hostArch === "x64" ? MACOS_X64_TARGET : null;
  }
  if (hostPlatform === "linux" && (hostArch === "x64" || hostArch === "arm64")) {
    const libc = linuxLibc ?? detectedLinuxLibc();
    return hostArch === "x64"
      ? libc === "musl"
        ? LINUX_X64_MUSL_TARGET
        : LINUX_X64_GNU_TARGET
      : libc === "musl"
        ? LINUX_ARM64_MUSL_TARGET
        : LINUX_ARM64_GNU_TARGET;
  }
  return hostPlatform === "win32" && hostArch === "x64" ? WINDOWS_X64_MSVC_TARGET : null;
}

function requestedTarget(
  raw: string,
  host: NativeTargetSpec | null,
  hostPlatform: NodeJS.Platform,
): NativeTargetSpec | null {
  if (raw === "") return host;
  // GNU libc triples may name the minimum glibc version, in either the
  // short or the `unknown` spelling: `x86_64-linux-gnu`, `x86_64-linux-gnu.2.31`,
  // `x86_64-unknown-linux-gnu.2.36`. The floor carries into the link triple.
  const gnu = /^(x86_64|aarch64)-(?:unknown-)?linux-gnu(?:\.\d+\.\d+)?$/.exec(raw);
  if (gnu) return gnu[1] === "x86_64" ? LINUX_X64_GNU_TARGET : LINUX_ARM64_GNU_TARGET;
  switch (raw) {
    case "arm64-apple-macosx14.0.0":
    case "aarch64-macos":
      return MACOS_ARM64_TARGET;
    case "x86_64-apple-macosx14.0.0":
    case "x86_64-apple-macos":
    case "x86_64-macos":
      return MACOS_X64_TARGET;
    case "x86_64-unknown-linux-musl":
    case "x86_64-linux-musl":
      return LINUX_X64_MUSL_TARGET;
    case "aarch64-unknown-linux-musl":
    case "aarch64-linux-musl":
      return LINUX_ARM64_MUSL_TARGET;
    case "wasm32-wasi":
    case "wasm32-unknown-wasi":
      return WASM32_WASI_TARGET;
    case "wasm32-wasip2":
      return WASM32_WASIP2_TARGET;
    case "x86_64-windows-gnu":
    case "x86_64-pc-windows-msvc":
      return WINDOWS_X64_MSVC_TARGET;
    case "aarch64-windows-gnu":
    case "aarch64-pc-windows-msvc":
      return WINDOWS_ARM64_MSVC_TARGET;
    case "aarch64-apple-ios":
      return hostPlatform === "darwin" ? IOS_ARM64_TARGET : null;
    case "aarch64-apple-ios-simulator":
      return hostPlatform === "darwin" ? IOS_SIMULATOR_ARM64_TARGET : null;
    case "aarch64-linux-android":
      return ANDROID_ARM64_TARGET;
    default:
      return null;
  }
}

/** Native distributions already know their host ABI, including Linux libc. */
export function selectNativeTarget(
  raw: string,
  host: NativeTargetSpec,
  hostPlatform: string = process.platform,
): NativeTargetSpec | null {
  const target = requestedTarget(raw, host, hostPlatform as NodeJS.Platform);
  if (target === null) return null;
  // A GNU triple may name its minimum glibc version; the link triple carries
  // that exact floor in zig's spelling. Zig rejects a vendor component in a
  // versioned GNU triple (`x86_64-unknown-linux-gnu.2.31` fails with
  // UnknownOperatingSystem), so the vendor is dropped. Without a floor,
  // cross links keep the default floor.
  const gnuFloor = /-gnu\.(\d+\.\d+)$/.exec(raw)?.[1];
  if (
    target.platform === "linux" &&
    target.name !== "android-arm64" &&
    (target.name !== host.name || gnuFloor !== undefined)
  ) {
    return {
      ...target,
      defaultLinker: "zig",
      defaultLinkerArgs: ["cc"],
      linkerTargetTriple: `${target.architecture === "x64" ? "x86_64" : "aarch64"}-linux-${target.name.endsWith("musl") ? "musl" : `gnu.${gnuFloor ?? "2.34"}`}`,
    };
  }
  if (target.platform === "darwin" && hostPlatform !== "darwin") {
    return {
      ...target,
      defaultLinker: "zig",
      defaultLinkerArgs: ["cc"],
      linkerTargetTriple: `${target.architecture === "x64" ? "x86_64" : "aarch64"}-macos.14.0`,
    };
  }
  return target;
}

/** Select only a fully described scriptc target. LLVM accepting an arbitrary
 * triple is never evidence of its object ABI, runtime pack, link, or run. */
export function nativeCodegenTarget(
  env: NodeJS.ProcessEnv = process.env,
  hostPlatform: NodeJS.Platform = process.platform,
  hostArch: string = process.arch,
  hostRelease: string = release(),
  linuxLibc?: LinuxLibc,
): NativeTargetSpec | null {
  const host = nativeHostTarget(hostPlatform, hostArch, hostRelease, linuxLibc);
  const target =
    host === null ? null : selectNativeTarget(env["SCRIPTC_TARGET"] ?? "", host, hostPlatform);
  if (
    host === null ||
    target === null ||
    nativeHelperForTarget(target, hostPlatform, hostArch, linuxLibc) === null
  )
    return null;
  return target;
}

export function nativeCodegenTargetRefusal(
  env: NodeJS.ProcessEnv = process.env,
  hostPlatform: NodeJS.Platform = process.platform,
  hostArch: string = process.arch,
  hostRelease: string = release(),
  linuxLibc?: LinuxLibc,
): string | null {
  if (nativeCodegenTarget(env, hostPlatform, hostArch, hostRelease, linuxLibc) !== null)
    return null;
  const requested = env["SCRIPTC_TARGET"] ?? "";
  if (requested !== "") {
    return `native assembly/object emission does not support SCRIPTC_TARGET=${requested} on this ${hostPlatform} ${hostArch} host; supported hosts are macOS arm64/x64, Linux x64/arm64, and Windows x64 (with wasm32-wasi and wasm32-wasip2 on each)`;
  }
  if (hostPlatform === "darwin" && (hostArch === "arm64" || hostArch === "x64")) {
    const major = Number.parseInt(hostRelease.split(".", 1)[0] ?? "", 10);
    const macos = Number.isFinite(major) && major >= 20 ? String(major - 9) : "unknown";
    return `native assembly/object emission requires macOS 15.0 or newer; this host is macOS ${macos} (Darwin ${hostRelease})`;
  }
  return `native assembly/object emission is supported on macOS arm64/x64, Linux x64/arm64, and Windows x64 hosts; this host is ${hostPlatform} ${hostArch}`;
}
