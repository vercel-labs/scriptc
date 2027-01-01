/** Link arguments for the lld drivers built into the LLVM helper, and the
 * rules that decide when a build may use them instead of a compiler driver.
 *
 * The driver path asks clang (or zig) for the same lld job, adding the
 * startup objects, C library stubs and archives from the host. A bundled link
 * names those files itself, from the runtime pack's sysroot, so it needs no
 * compiler, linker or C library headers on the machine. The two paths produce
 * the same executable structure; the plan below mirrors the driver's flags. */
import type { NativeOptimization } from "./optimization.js";
import type { RuntimePackSysrootFileId } from "./runtime-pack-core.js";
import { executableNapiBundledArgs, type NativeTargetSpec } from "./targets.js";

/** The lld driver spelling for a target's object format. */
export type BundledLinkFlavor = "elf" | "macho" | "coff" | "mingw" | "wasm";

export interface BundledSysrootFile {
  id: RuntimePackSysrootFileId;
  /** Absolute path of the file this link reads. */
  path: string;
}

export interface BundledSysroot {
  libc: "glibc" | "musl" | "darwin" | "ucrt";
  version: string;
  /** The program interpreter a dynamic glibc executable names. */
  interpreter?: string;
  files: readonly BundledSysrootFile[];
}

export interface BundledLinkOptions {
  target: NativeTargetSpec;
  sysroot: BundledSysroot;
  /** Ordered link inputs: runtime objects and archives, program objects, FFI
   * libraries. */
  inputs: readonly string[];
  output: string;
  optimization: NativeOptimization;
  strip?: boolean;
  staticLink?: boolean;
  hugeText?: boolean;
  profileLayout?: boolean;
  sanitize?: boolean;
  profileGenerate?: boolean;
  /** Names the link resolves with `-l`; all but the C library and unwinder
   * mean the link needs a system library the pack does not carry. */
  systemLibraries?: readonly string[];
  /** Export the Node-API ABI (napi_* and node_api_*) for a program that loads
   * an addon through process.dlopen: the addon leaves those symbols undefined
   * and the loader resolves them against the executable's dynamic symbol
   * table. Windows needs no flag, since the addon host marks every definition
   * `__declspec(dllexport)`. */
  napi?: boolean;
  /** Frameworks need the macOS SDK's stubs, which a pack does not carry. */
  frameworks?: readonly string[];
  /** An lld symbol-ordering file for the program's start-up functions. */
  symbolOrderingFile?: string;
  /** The PE subsystem a Windows executable names. */
  windowsSubsystem?: "console" | "gui";
}

export interface BundledLinkPlan {
  flavor: BundledLinkFlavor;
  args: string[];
  /** Every file the link reads, besides the output: inputs and sysroot
   * files. */
  dependencies: string[];
}

const ELF_EMULATION = { x64: "elf_x86_64", arm64: "aarch64linux" } as const;

/** System library names the sysroot satisfies: the C library itself, the math
 * library, the unwinder, and the libraries glibc 2.34 merges into libc. */
const GLIBC_LIBRARIES = new Set(["c", "m", "gcc_eh", "unwind", "dl", "pthread", "rt", "resolv"]);
const MUSL_LIBRARIES = new Set(["c", "m", "gcc_eh", "unwind"]);

/** Why this link cannot run through the helper's lld, or null when it can. */
export function bundledLinkRefusal(options: BundledLinkOptions): string | null {
  const { target, sysroot } = options;
  if (target.platform === "darwin") return bundledMachORefusal(options);
  if (target.platform === "win32") return bundledCOFFRefusal(options);
  if (target.platform !== "linux")
    return `bundled linking supports Linux, macOS and Windows executables, not ${target.name}`;
  if (options.sanitize === true)
    return "--sanitize needs AddressSanitizer's compiler and runtime, which only a system toolchain provides";
  if (options.profileGenerate === true)
    return "--profile-generate needs the compiler's profiling runtime, which only a system toolchain provides";
  const musl = target.name.endsWith("-musl");
  if (options.staticLink === true && !musl)
    return "--static links glibc's static libraries from the build host; bundled linking keeps the default dynamic C library";
  if (sysroot.libc !== (musl ? "musl" : "glibc"))
    return `the ${target.name} runtime pack carries a ${sysroot.libc} sysroot`;
  if (!musl && sysroot.interpreter === undefined)
    return `the ${target.name} runtime pack carries no program interpreter`;
  const named = (options.frameworks ?? []).map((name) => `-framework ${name}`);
  if (named.length !== 0)
    return `${named[0]} needs the platform SDK's library stubs, which a runtime pack does not carry; install a system toolchain`;
  const allowed = musl ? MUSL_LIBRARIES : GLIBC_LIBRARIES;
  const extra = (options.systemLibraries ?? []).filter((name) => !allowed.has(name));
  if (extra.length !== 0)
    return `-l${extra[0]} needs a system library the runtime pack does not carry; install a system toolchain`;
  const required: RuntimePackSysrootFileId[] = musl
    ? ["crt1.o", "libc.a", "libcompiler_rt.a", "libunwind.a"]
    : ["Scrt1.o", "libc.so.6", "libm.so.6", "libc_nonshared.a", "libcompiler_rt.a", "libunwind.a"];
  const present = new Set(sysroot.files.map((file) => file.id));
  const missing = required.find((id) => !present.has(id));
  if (missing !== undefined)
    return `the ${target.name} runtime pack has no ${missing}; build the pack with its sysroot or install a system toolchain`;
  return null;
}

/** The lld driver and arguments that link `options` the way the compiler
 * driver would, using the pack's sysroot instead of the host's files. */
export function bundledLinkPlan(options: BundledLinkOptions): BundledLinkPlan {
  const refusal = bundledLinkRefusal(options);
  if (refusal !== null) throw new Error(refusal);
  if (options.target.platform === "darwin") return bundledMachOPlan(options);
  if (options.target.platform === "win32") return bundledCOFFPlan(options);
  const { target, sysroot } = options;
  const musl = sysroot.libc === "musl";
  const file = (id: RuntimePackSysrootFileId): string => {
    const found = sysroot.files.find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`the runtime sysroot has no ${id}`);
    return found.path;
  };
  const emulation = ELF_EMULATION[target.architecture === "arm64" ? "arm64" : "x64"];
  const args: string[] = ["--eh-frame-hdr", "-m", emulation, "--gc-sections"];
  if (musl) {
    args.push("-static", "--entry", "_start");
  } else {
    args.push(
      "--pie",
      "-z",
      "relro",
      "-z",
      "now",
      "--hash-style=gnu",
      "-dynamic-linker",
      sysroot.interpreter!,
    );
  }
  if (options.profileLayout === true) args.push("-z", "keep-text-section-prefix");
  // A program that loads an addon exports that ABI from its dynamic symbol
  // table even though no program object references it, so --gc-sections does
  // not drop it: the flags are the driver path's without the `-Wl,` prefix.
  // A musl link is static and refuses Node-API addons before it gets here.
  if (options.napi === true && !musl)
    args.push(...executableNapiBundledArgs(target.platform, options.napi === true));
  if (options.symbolOrderingFile !== undefined)
    args.push(`--symbol-ordering-file=${options.symbolOrderingFile}`, "--no-warn-symbol-ordering");
  if (options.hugeText === true) args.push("-z", "max-page-size=0x200000");
  if (musl && options.optimization !== "dev") args.push("--strip-debug");
  if (options.strip === true) args.push("--strip-all");
  args.push("-o", options.output);
  args.push(musl ? file("crt1.o") : file("Scrt1.o"));
  args.push(...options.inputs);
  if (musl) {
    // Zig's musl links add its compiler-rt additions before the common
    // compiler-rt archive; the unwinder follows for the runtime's raises.
    args.push(file("libc.a"));
    if (sysroot.files.some((entry) => entry.id === "libzigc.a")) args.push(file("libzigc.a"));
    args.push(file("libcompiler_rt.a"), file("libunwind.a"));
  } else {
    // `--as-needed` keeps the libraries the program does not use out of
    // DT_NEEDED; the runtime defines most of libm itself, so hello links only
    // libc.so.6.
    args.push(
      "--as-needed",
      file("libm.so.6"),
      file("libc.so.6"),
      ...(sysroot.files.some((entry) => entry.id === "libld.so.2") ? [file("libld.so.2")] : []),
      ...(sysroot.files.some((entry) => entry.id === "libresolv.so.2")
        ? [file("libresolv.so.2")]
        : []),
      file("libc_nonshared.a"),
      file("libcompiler_rt.a"),
      file("libunwind.a"),
    );
  }
  return {
    flavor: "elf",
    args,
    dependencies: [...options.inputs, ...sysroot.files.map((entry) => entry.path)],
  };
}

export type BundledLinkerMode = "auto" | "force" | "off";

/** The mode `SCRIPTC_BUNDLED_LINKER` names. Auto links with the helper when
 * the runtime pack can serve every file the link names, and keeps a compiler
 * driver only for links the pack cannot serve. */
export function bundledLinkerMode(env: NodeJS.ProcessEnv): BundledLinkerMode | null {
  const value = env["SCRIPTC_BUNDLED_LINKER"] ?? "auto";
  if (value === "auto") return "auto";
  if (value === "1") return "force";
  if (value === "0") return "off";
  return null;
}

/** Whether a link uses the bundled linker. `refusal` is why a bundled link
 * could not run (null when it can). The bundled linker is the default: auto
 * uses it whenever the pack can serve the link and a compiler driver only for
 * a link the pack cannot serve. */
export function useBundledLinker(options: {
  env: NodeJS.ProcessEnv;
  driverFound: boolean;
  refusal: string | null;
}): { bundled: boolean; error: string | null } {
  const mode = bundledLinkerMode(options.env);
  if (mode === null)
    return {
      bundled: false,
      error: "SCRIPTC_BUNDLED_LINKER must be auto, 1 or 0",
    };
  if (mode === "off" || (mode === "auto" && options.driverFound))
    return { bundled: false, error: null };
  if (options.refusal !== null)
    return {
      bundled: false,
      error:
        mode === "force"
          ? `SCRIPTC_BUNDLED_LINKER=1 cannot link this build: ${options.refusal}`
          : null,
    };
  return { bundled: true, error: null };
}

const MACHO_SYSTEM_LIBRARIES = new Set(["System"]);
const COFF_SYSTEM_LIBRARIES = new Set([
  "kernel32",
  "ntdll",
  "user32",
  "shell32",
  "advapi32",
  "iphlpapi",
  "ws2_32",
  "bcrypt",
  "crypt32",
]);

function bundledMachORefusal(options: BundledLinkOptions): string | null {
  if (options.sanitize === true)
    return "--sanitize needs AddressSanitizer's compiler and runtime, which only a system toolchain provides";
  if (options.profileGenerate === true)
    return "--profile-generate needs the compiler's profiling runtime, which only a system toolchain provides";
  if (options.staticLink === true)
    return "--static is only supported for Linux executables; macOS executables link libSystem dynamically";
  if (options.sysroot.libc !== "darwin")
    return `the ${options.target.name} runtime pack carries a ${options.sysroot.libc} sysroot`;
  const frameworks = (options.frameworks ?? []).map((name) => `-framework ${name}`);
  if (frameworks.length !== 0)
    return `${frameworks[0]} needs the macOS SDK's stubs, which a runtime pack does not carry; install a system toolchain`;
  const extra = (options.systemLibraries ?? []).filter((name) => !MACHO_SYSTEM_LIBRARIES.has(name));
  if (extra.length !== 0)
    return `-l${extra[0]} needs a system library the runtime pack does not carry; install a system toolchain`;
  const present = new Set(options.sysroot.files.map((file) => file.id));
  for (const id of ["libSystem.tbd", "libcompiler_rt.a"] as const)
    if (!present.has(id))
      return `the ${options.target.name} runtime pack has no ${id}; build the pack with its sysroot or install a system toolchain`;
  return null;
}

function bundledMachOPlan(options: BundledLinkOptions): BundledLinkPlan {
  const { target, sysroot } = options;
  const file = (id: RuntimePackSysrootFileId): string => {
    const found = sysroot.files.find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`the runtime sysroot has no ${id}`);
    return found.path;
  };
  const architecture = target.architecture === "x64" ? "x86_64" : "arm64";
  const args = [
    "-arch",
    architecture,
    "-platform_version",
    "macos",
    target.minimumOs,
    target.minimumOs,
    "-e",
    "_main",
    "-dynamic",
    "-dead_strip",
  ];
  if (options.strip === true) args.push("-S", "-x");
  // The addon host's napi_* definitions stay exported through -dead_strip.
  args.push(...executableNapiBundledArgs(target.platform, options.napi === true));
  args.push("-o", options.output, ...options.inputs);
  args.push(file("libSystem.tbd"), file("libcompiler_rt.a"));
  // arm64 images carry an ad-hoc signature; ld64.lld writes one when asked.
  if (architecture === "arm64") args.push("-adhoc_codesign");
  return {
    flavor: "macho",
    args,
    dependencies: [...options.inputs, ...sysroot.files.map((entry) => entry.path)],
  };
}

function bundledCOFFRefusal(options: BundledLinkOptions): string | null {
  if (options.sanitize === true)
    return "--sanitize needs AddressSanitizer's compiler and runtime, which only a system toolchain provides";
  if (options.profileGenerate === true)
    return "--profile-generate needs the compiler's profiling runtime, which only a system toolchain provides";
  if (options.sysroot.libc !== "ucrt")
    return `the ${options.target.name} runtime pack carries a ${options.sysroot.libc} sysroot`;
  const frameworks = (options.frameworks ?? []).map((name) => `-framework ${name}`);
  if (frameworks.length !== 0)
    return `${frameworks[0]} needs a platform framework, which a runtime pack does not carry; install a system toolchain`;
  const extra = (options.systemLibraries ?? []).filter((name) => !COFF_SYSTEM_LIBRARIES.has(name));
  if (extra.length !== 0)
    return `-l${extra[0]} needs a system library the runtime pack does not carry; install a system toolchain`;
  const present = new Set(options.sysroot.files.map((file) => file.id));
  for (const id of ["crt2.obj", "libmingw32.lib", "compiler_rt.lib"] as const)
    if (!present.has(id))
      return `the ${options.target.name} runtime pack has no ${id}; build the pack with its sysroot or install a system toolchain`;
  return null;
}

function bundledCOFFPlan(options: BundledLinkOptions): BundledLinkPlan {
  const { sysroot } = options;
  const file = (id: RuntimePackSysrootFileId): string => {
    const found = sysroot.files.find((entry) => entry.id === id);
    if (found === undefined) throw new Error(`the runtime sysroot has no ${id}`);
    return found.path;
  };
  const args = [
    "-lldmingw",
    "-NOLOGO",
    "-ERRORLIMIT:0",
    "-MACHINE:X64",
    `-OUT:${options.output}`,
    "-ALTERNATENAME:__image_base__=__ImageBase",
    `-SUBSYSTEM:${options.windowsSubsystem === "gui" ? "WINDOWS" : "CONSOLE"}`,
    "-STACK:16777216",
  ];
  if (options.strip === true) args.push("-DEBUG:NONE");
  args.push(...options.inputs, file("crt2.obj"), file("libmingw32.lib"), file("zigc.lib"));
  // compiler-rt, then the UCRT and Win32 import libraries in the manifest's
  // order, without the start-up files already named.
  const startup = new Set(["crt2.obj", "libmingw32.lib", "zigc.lib"]);
  for (const entry of sysroot.files) if (!startup.has(entry.id)) args.push(entry.path);
  return {
    flavor: "coff",
    args,
    dependencies: [...options.inputs, ...sysroot.files.map((entry) => entry.path)],
  };
}
