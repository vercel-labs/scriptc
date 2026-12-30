/** Ordered executable link plans for scriptc-owned program objects.
 *
 * The plan is data, not a compiler-driver command line.  Runtime-pack
 * selection owns which objects exist, target specifications own mandatory
 * driver arguments, and this module owns the observable order in which the
 * program, FFI inputs, runtime objects/archives, and system libraries meet
 * the platform linker.
 */
import type { NativeOptimization } from "./optimization.js";
import type { FfiProfile } from "../ffi/ffi-manifest.js";
import type { NativeLinkFeatures } from "./native-link-info.js";
import type { NativeArtifactDependency } from "./native/contracts.js";
import { needsDarwinDebugSymbols } from "./debug-symbols.js";
import { RuntimePackError, loadRuntimePack, type RuntimePackSelection } from "./runtime-pack.js";
import { executableLinkInputs } from "./link-plan-core.js";
import { hugeTextProgram } from "./huge-text.js";
import type { NativeTargetSpec, WindowsSubsystem } from "./targets.js";
import type { WasiComponentKind } from "./wasi-component.js";

export interface NativeLinkPlan {
  target: NativeTargetSpec;
  outputPath: string;
  /** Object/archive order is intentional. In particular FFI archives must
   * follow the generated program object and precede runtime archives. */
  inputs: string[];
  systemLibraries: string[];
  driverFlags: string[];
  dependencyPaths: string[];
  /** Inputs already snapshotted by the program-object emitter. */
  programObjectDependencies: NativeArtifactDependency[];
  runtimePack: RuntimePackSelection;
  darwinDebugSymbols?: boolean;
  /** Linked with `--static`: the linked executable is checked before use. */
  staticLink?: boolean;
  /** Program code large enough for text on huge pages (huge-text.ts). */
  hugeText?: boolean;
  /** The posture the link's flags and runtime artifacts were selected for. */
  optimization: NativeOptimization;
  /** --strip: remove the symbol and debug payload at link time. */
  strip?: boolean;
  /** Laid out by a profile's context-sensitive counts. */
  profileLayout?: boolean;
  /** Instrumented for profile-guided optimization. */
  profileGenerate?: boolean;
  /** The program's start-up functions by symbol, first-reach order: the linker
   * places their code first (function-layout.ts). */
  startupSymbols?: readonly string[];
  /** Wrap the linked core module into a WASI 0.2 component after linking
   * (wasm32-wasip2 executables use the command adapter). */
  wasiComponent?: WasiComponentKind;
}

export async function createNativeLinkPlan(options: {
  target: NativeTargetSpec;
  programObject: string;
  programPartitions?: readonly string[];
  outPath: string;
  features: NativeLinkFeatures;
  ffi: FfiProfile | null;
  optimization: NativeOptimization;
  strip?: boolean;
  staticLink?: boolean;
  windowsSubsystem?: WindowsSubsystem;
  profileGenerate?: boolean;
  profileLayout?: boolean;
  /** `false` keeps 4 KiB segment alignment for large program code. */
  hugeText?: boolean;
  startupSymbols?: readonly string[];
  programObjectDependencies?: readonly NativeArtifactDependency[];
  env?: NodeJS.ProcessEnv;
  resolver?: (specifier: string) => string;
}): Promise<NativeLinkPlan> {
  if (options.ffi?.frameworks?.length && options.target.platform !== "darwin")
    throw new Error("FFI frameworks require a Darwin target");
  // An addon load needs the dynamic loader and an ABI-compatible libc: a
  // static executable has no loader at all, and a .node prebuilt against
  // glibc cannot be loaded into a musl process. Refuse at compile time
  // rather than fail at the call site on the user's machine.
  if (options.features.napi === true && options.staticLink === true) {
    throw new RuntimePackError(
      "--static cannot load Node-API addons: a static executable has no dynamic loader",
      "unsupported",
      "build without --static: addon loading needs a dynamically linked libc",
    );
  }
  if (options.features.napi === true && options.target.name.endsWith("-musl")) {
    throw new RuntimePackError(
      `Node-API addon loading is not supported on ${options.target.name}: prebuilt .node files are linked against glibc`,
      "unsupported",
      "build for the host's glibc target (for example linux-x64-gnu) to load Node-API addons",
    );
  }
  if (options.features.napi === true && options.target.objectFormat === "wasm") {
    throw new RuntimePackError(
      `Node-API addon loading is not supported on ${options.target.name}: a .node addon is a host shared object and wasm has no dynamic loader`,
      "unsupported",
      "build for the host's native target to load Node-API addons",
    );
  }
  // A static executable cannot load NSS modules, so the pack selects the
  // /etc/passwd build of the os unit for it (SCR_STATIC_PASSWD); every
  // dynamically linked build keeps the getpwuid_r build.
  const runtimePack = await loadRuntimePack({
    ...options,
    features:
      options.staticLink === true ? { ...options.features, staticLink: true } : options.features,
  });
  const hugeText =
    options.hugeText !== false &&
    hugeTextProgram(options.target, [options.programObject, ...(options.programPartitions ?? [])]);
  return {
    target: options.target,
    darwinDebugSymbols: needsDarwinDebugSymbols(
      options.target.platform,
      options.optimization,
      options.strip,
    ),
    outputPath: options.outPath,
    ...executableLinkInputs({
      target: options.target,
      programObject: options.programObject,
      ...(options.programPartitions === undefined
        ? {}
        : { programPartitions: options.programPartitions }),
      ffiLibraries: options.ffi?.libraries ?? [],
      ffiSystemLibraries: options.ffi?.systemLibraries ?? [],
      ffiFrameworks: options.ffi?.frameworks ?? [],
      runtimeObjects: runtimePack.runtimeObjects,
      runtimeArchives: runtimePack.archives,
      runtimeSystemLibraries: runtimePack.systemLibraries,
      optimization: options.optimization,
      ...(options.strip === undefined ? {} : { strip: options.strip }),
      ...(options.staticLink === true ? { staticLink: true } : {}),
      ...(options.features.napi === true ? { napi: true } : {}),
      ...(options.windowsSubsystem === undefined
        ? {}
        : { windowsSubsystem: options.windowsSubsystem }),
      ...(options.profileGenerate === true ? { profileGenerate: true } : {}),
      ...(options.profileLayout === true ? { profileLayout: true } : {}),
    }),
    dependencyPaths: [...runtimePack.dependencyPaths, ...(options.ffi?.libraries ?? [])],
    programObjectDependencies: [...(options.programObjectDependencies ?? [])],
    runtimePack,
    optimization: options.optimization,
    ...(options.strip === true ? { strip: true } : {}),
    ...(options.profileLayout === true ? { profileLayout: true } : {}),
    ...(options.profileGenerate === true ? { profileGenerate: true } : {}),
    ...(options.staticLink === true ? { staticLink: true } : {}),
    ...(hugeText ? { hugeText: true } : {}),
    ...(options.startupSymbols === undefined || options.startupSymbols.length === 0
      ? {}
      : { startupSymbols: [...options.startupSymbols] }),
    ...(options.target.wasmComponent === true ? { wasiComponent: "command" as const } : {}),
  };
}
