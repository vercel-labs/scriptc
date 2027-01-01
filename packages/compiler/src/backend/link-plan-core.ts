/** Ordered link inputs shared by synchronous native and asynchronous Node hosts. */
import type { NativeOptimization } from "./optimization.js";
import {
  executableNapiLinkerArgs,
  executableOptimizationLinkerArgs,
  executableStaticLinkerArgs,
  executableStripLinkerArgs,
  windowsSubsystemLinkerArgs,
  type NativeTargetSpec,
  type WindowsSubsystem,
} from "./targets.js";
import { profileGenerateLinkerArgs, profileLayoutLinkerArgs } from "./native-profile.js";

export interface ExecutableLinkInputs {
  inputs: string[];
  systemLibraries: string[];
  driverFlags: string[];
}

export function executableLinkInputs(options: {
  target: NativeTargetSpec;
  programObject: string;
  /** Further objects of the same partitioned program. */
  programPartitions?: readonly string[];
  ffiLibraries: readonly string[];
  ffiSystemLibraries: readonly string[];
  ffiFrameworks: readonly string[];
  runtimeObjects: readonly string[];
  runtimeArchives: readonly string[];
  runtimeSystemLibraries: readonly string[];
  optimization: NativeOptimization;
  strip?: boolean;
  /** Link the C library and the other system libraries statically (`--static`). */
  staticLink?: boolean;
  /** Export the Node-API ABI for an addon the program loads. */
  napi?: boolean;
  windowsSubsystem?: WindowsSubsystem;
  /** Instrumented for profile-guided optimization. */
  profileGenerate?: boolean;
  /** Laid out by a profile's context-sensitive counts (nativeProfileLayout). */
  profileLayout?: boolean;
}): ExecutableLinkInputs {
  if (options.ffiFrameworks.length !== 0 && options.target.platform !== "darwin")
    throw new Error("FFI frameworks require a Darwin target");
  return {
    // Linkers lay out code in input order. The precompiled runtime and its
    // archives go first so their addresses do not depend on the size of the
    // program object: otherwise any program edit shifts every runtime
    // function, and hot interpreter loops (the regex engine's especially)
    // swing by double-digit percentages with incidental cache-line
    // placement. Program code never references archive members directly,
    // so single-pass archive resolution (GNU ld) still sees every runtime
    // reference first. FFI libraries stay after the program that uses them;
    // single-pass linkers get the archives once more after them in case a
    // foreign library depends on a vendored one.
    inputs: [
      ...options.runtimeObjects,
      ...options.runtimeArchives,
      options.programObject,
      ...(options.programPartitions ?? []),
      ...options.ffiLibraries,
      ...(options.ffiLibraries.length !== 0 && options.target.platform !== "darwin"
        ? options.runtimeArchives
        : []),
    ],
    systemLibraries: [
      ...new Set([...options.ffiSystemLibraries, ...options.runtimeSystemLibraries]),
    ],
    driverFlags: [
      ...options.ffiFrameworks.flatMap((name) => ["-framework", name]),
      ...options.target.executableLinkerArgs.map((arg, index, args) =>
        index > 0 && args[index - 1] === "-target" ? options.target.linkerTargetTriple : arg,
      ),
      ...executableOptimizationLinkerArgs(
        options.target.platform,
        options.optimization,
        options.target.name.endsWith("-musl"),
      ),
      ...executableStripLinkerArgs(options.target.platform, options.strip ?? false),
      ...executableStaticLinkerArgs(options.target, options.staticLink ?? false),
      ...executableNapiLinkerArgs(options.target.platform, options.napi ?? false),
      ...windowsSubsystemLinkerArgs(options.target.platform, options.windowsSubsystem),
      ...profileGenerateLinkerArgs(options.profileGenerate ?? false),
      ...profileLayoutLinkerArgs(options.target, options.profileLayout ?? false),
    ],
  };
}

/** A link line without the clang-only `-target <triple>` pairs, for a driver
 * that links its own target without them: a host C compiler, which has no
 * such option, or Zig (see zigHostDriverArgs). */
export function driverArgsWithoutTarget(args: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) return kept;
    if (arg === "-target" || arg === "--target") {
      // The triple that follows is the option's value.
      index += 1;
      continue;
    }
    if (arg.startsWith("-target=") || arg.startsWith("--target=")) continue;
    kept.push(arg);
  }
  return kept;
}

/** The link line for `zig cc` on the host's own target. Without `-target`,
 * Zig builds its compiler runtime for the build machine's CPU, so the line
 * names the baseline CPU that the host triple selects in clang. Zig also
 * links a position-dependent executable unless the line asks for `-pie`,
 * which a static link must not have. */
export function zigHostDriverArgs(args: readonly string[]): string[] {
  const kept = driverArgsWithoutTarget(args);
  const isStatic = kept.includes("-static") || kept.includes("-static-pie");
  return ["-mcpu=baseline", ...(isStatic ? [] : ["-pie"]), ...kept];
}

/** Whether a link failed because Zig cannot parse the host's LLVM triple.
 * `zig cc` reports itself as clang, and only its own diagnostic tells it
 * apart. A link line carries the `unknown` vendor only for the host's own
 * GNU target (other Linux targets use Zig's spelling), so the link can run
 * again with zigHostDriverArgs. */
export function hostTripleRejectedByZig(failure: string, triple: string): boolean {
  return (
    (triple === "x86_64-unknown-linux-gnu" || triple === "aarch64-unknown-linux-gnu") &&
    failure.includes(`unable to parse target query '${triple}'`)
  );
}

/** The linker arguments for an executable's system libraries. On Linux, libm
 * links as needed: the runtime defines the libm functions most programs
 * reach (scr_glibc_math.c) and Math's transcendentals (scr_ieee754.c), so a
 * program that calls no other libm function, such as pow, starts without
 * loading libm.so when it links with lld (see inputsWithoutLld). */
export function systemLibraryLinkerArgs(
  target: Pick<NativeTargetSpec, "platform">,
  names: readonly string[],
): string[] {
  return names.flatMap((name) =>
    name === "m" && target.platform === "linux"
      ? ["-Wl,--as-needed", "-lm", "-Wl,--no-as-needed"]
      : [`-l${name}`],
  );
}
