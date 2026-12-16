import type { TargetCpu } from "./backend/target-cpu.js";
import type { WindowsSubsystem } from "./backend/targets.js";
import type { NativeLinkInfo } from "./backend/native-link-info.js";
import type { NativeOptimization } from "./backend/optimization.js";
import type { NativeProfileMatch } from "./backend/native-profile.js";
import type { ScrDiagnostic } from "./diagnostics/diagnostic.js";
import type { IrModule } from "./ir/ir.js";
import type { CoverageInput } from "./coverage/report.js";
import type { LowerStats } from "./frontend/lowering/lowerer.js";
import type { WidthCopyFact } from "./frontend/lowering/width-copies.js";
import type { TierMode } from "./frontend/tier-analysis.js";
import type { NodeIslandOptions } from "./node-islands/policy.js";
import type { Defines } from "./frontend/defines.js";

export type CompileOutputKind = "ir" | "llvm" | "asm" | "obj" | "exe";

export interface CompileBaseOptions {
  /** The Node island policy's command-line half (`--node-islands`,
   * `--node-island`, `--native`): which npm packages run in Node islands. */
  nodeIslands?: NodeIslandOptions;
  /** Primary artifact path. The CLI supplies the output-kind default. */
  outPath: string;
  /** Where generated intermediates and compatibility side artifacts land. */
  outDir: string;
  /** @deprecated This option no longer controls output cleanup; sibling artifacts are retained. */
  defaultOutputPath?: boolean;
  /** Compatibility-only additive IR side artifact for executable builds.
   * The CLI's deprecated --emit-ir flag supplies this option. */
  emitIr?: boolean;
  sanitize?: boolean;
  /** LLVM is the production code generator. */
  backend?: "llvm";
  /** Native optimization posture. Release is the shipped -O2 default; dev
   * uses -O0, source line tables, and stable multi-TU object caching for
   * large LLVM programs. Darwin executables include an adjacent .dSYM. Speed
   * is -O2 plus size-for-speed optimizations (larger executables, longer
   * builds); release output never depends on them. */
  optimization?: NativeOptimization;
  /** Remove symbol/debug payload from an executable at link time. */
  strip?: boolean;
  /** How much debug info a dev build carries: "line-tables" (the default)
   * keeps source lines for breakpoints and steps, "full" adds local
   * variables and types for debugger inspection. Other profiles ignore it. */
  debugInfo?: "full" | "line-tables";
  /** Link the C library and the other system libraries into the executable
   * (`--static`). glibc executables link as static PIE and need the C
   * library's static archives on the build host; musl executables are always
   * static. Linux executables only. */
  staticLink?: boolean;
  /** Windows PE executable subsystem. Console is the default; GUI suppresses
   * automatic console-window creation. Only valid for Windows executables. */
  windowsSubsystem?: WindowsSubsystem;
  /** On Linux, hand the address-space teardown after `process.exit` to a
   * helper process so the parent sees the exit sooner. The helper keeps the
   * executable mapped and the memory charged for up to ~100 ms after exit.
   * Executables only; no effect on other platforms. */
  detachedExit?: boolean;
  /** Keep JavaScript-visible stdout in the runtime's 64 KiB buffer when fd 1
   * is not a terminal, settling it when the buffer fills and at every point
   * the runtime has to publish output (a stderr write, the event loop's
   * sleep, a blocking stdin read, process.kill, process.exit, an uncaught
   * exception, exit). A terminal keeps one submission per call. Executables
   * only; the observable contract on a pipe or file is the opting build's. */
  stdoutBuffering?: boolean;
  /** Where a program that calls into Node.js (@scriptc/node) loads Node
   * from: a libnode pack directory recorded into the executable, or
   * "beside" to copy the pack next to the executable. Default: the pack in
   * SCRIPTC_LIBNODE at build time. SCRIPTC_LIBNODE overrides the recorded
   * directory at run time (node-islands/libnode.ts). */
  libnode?: string;
  /** On Linux, move the executable's code onto 2 MiB transparent huge pages
   * at startup when the system allows them. The moved code stays resident.
   * Executables only; no effect on other platforms. */
  largePages?: boolean;
  /** Internal: `false` links a Linux executable with 4 KiB segment alignment
   * even when its program code is large enough for text on huge pages
   * (backend/huge-text.ts). The scriptc CLI is linked this way
   * (scripts/build-native-cli.mts): most of its runs are short, and a short
   * run maps every 2 MiB text window it touches whole. */
  hugeText?: false;
  /** How often the program throws (`--exceptions`). `rare` puts recursive
   * functions and those near a `throw` on the unwinding exception ABI too:
   * calls to them need no pending-flag test, and an exception that crosses
   * them costs a native unwind. Linux executables only; `common` (the
   * default) and other targets keep the default rules. */
  exceptions?: "common" | "rare";
  /** The x86-64 microarchitecture level the executable's code may require
   * (`x86-64-v2` to `x86-64-v4`). The program's functions are compiled for
   * that level, and the executable then runs only on CPUs that support it.
   * Unset or `baseline`, the code runs on any x86-64 CPU. x86-64 targets
   * only; the runtime pack keeps its baseline code. */
  targetCpu?: TargetCpu;
  /** Give the executable an x86-64-v3 copy of each program function, which
   * it runs instead of the baseline code on CPUs that support that level
   * (`SCRIPTC_CPU_LEVEL` caps the level at run time). Executables for x86-64
   * targets without a `targetCpu` only; off by default. */
  cpuDispatch?: boolean;
  /** Emit WebAssembly SIMD128 in a wasm32-wasi build (`--no-wasm-simd`
   * turns it off). On by default; only a pre-SIMD runtime needs the flag. */
  wasmSimd?: boolean;
  /** Instrument the executable for profile-guided optimization. Each run
   * writes a raw profile to this path pattern (`%p` expands to the process
   * id; `LLVM_PROFILE_FILE` overrides the pattern at run time). Linux
   * executables only. */
  profileGenerate?: string;
  /** Optimize the executable with this indexed profile (`scriptc
   * merge-profiles`). Code the profile does not describe, or describes
   * from an older version of the program, is optimized as without one. */
  profileUse?: string;
  /** Compiler development: also write the lowered program, what the frontend
   * hands the backend, to this file (executable/lowered.ts). */
  emitLowered?: string;
  /** Compiler development: build from the lowered program in this file
   * instead of running the frontend. The build refuses a file whose
   * compiler, options or inputs differ from its own. */
  fromLowered?: string;
  /** Internal: build from a validated module that did not come from this
   * build's frontend (ir/external-build.ts). The digest keys the executable
   * cache, so two modules with one entry and output path never share an
   * entry. */
  fromModule?: {
    readonly module: IrModule;
    readonly sourceTexts?: ReadonlyMap<string, string>;
    readonly digest: string;
  };
  /** The differences a `fromLowered` build accepts: "compiler", "options",
   * "inputs". */
  fromLoweredAccept?: readonly string[];
  /** A function layout (scripts/refresh-cli-layout.mjs; gzip-compressed when
   * the name ends in .gz): the listed functions are written first, by tier,
   * so the code that runs together sits together in the executable. The
   * native compiler's build uses it. Executables and LLVM output. */
  functionLayout?: string;

  /** Eligible packages compile automatically. Explicit names override automatic selection heuristics. */
  npmStatic?: readonly string[] | "auto";
  /** `--define`: the executable sets each defined `process.env.NAME` when
   * it starts, whatever its environment holds, and JavaScript `if`
   * statements the values decide compile only their taken branches (the
   * untaken branches' modules never load). */
  define?: Defines;
  /** Shape inference's typed overlay for opted-in packages' JavaScript.
   * True enables it, false disables it (`--no-shape-overlay`); unset
   * follows SCRIPTC_SHAPE_OVERLAY. A package opts out with
   * `"scriptc": { "packages": { "<name>": { "shapes": false } } }`. */
  shapeOverlay?: boolean;
  /** Outbound native FFI manifest. Its signature-only TypeScript bindings
   * lower to direct C ABI calls. Source outputs retain those declarations;
   * archive/system-library inputs join only an executable link. */
  ffiProfilePath?: string;
  /** Attach the machine-readable external link recipe to an object result.
   * Valid only with outputKind "obj"; it never invokes a linker. */
  nativeLinkInfo?: boolean;
  /** `--tier` (frontend/tier-analysis.ts). "static-only" keeps every demotion
   * request a refusal (design invariant I2). Until demotion lands both modes
   * compile exactly as before. */
  tier?: TierMode;
  /** `--strict`: Node islands are refused and untyped values fail, so under
   * --provenance-sources a mapped source's published dependencies compile
   * from their shipped JavaScript (typed by the app's declarations) instead
   * of becoming islands or refusals. Outside strict the default build is
   * unchanged. */
  strict?: boolean;
}

/** Executable compile options. This remains the compatibility type for the
 * historical compile() API, whose omitted output kind means executable. */
export interface CompileOptions extends CompileBaseOptions {
  outputKind?: "exe";
  /** Internal validation lane retained for helper-object artifact tests.
   * Supported ordinary LLVM executable builds select this path automatically. */
  nativeProgramObject?: boolean;
}

/** Source-artifact compile options, discriminated by the required kind. */
export interface CompileSourceOptions extends CompileBaseOptions {
  outputKind: Exclude<CompileOutputKind, "exe">;
}

/** Internal/dynamic request shape for callers that select the kind at runtime.
 * Statically executable/source callers should prefer the narrower interfaces. */
export interface CompileRequestOptions extends CompileBaseOptions {
  outputKind?: CompileOutputKind;
  /** Internal validation lane for executable requests. */
  nativeProgramObject?: boolean;
}

export type CompileArtifact =
  | { kind: "ir"; path: string }
  | { kind: "llvm"; path: string }
  | { kind: "asm"; path: string }
  | { kind: "obj"; path: string; nativeLinkInfo?: NativeLinkInfo }
  | {
      kind: "exe";
      path: string;
      translationUnitPath: string;
      backend: "llvm";
      /** How a `profileUse` build's profile matched the program's functions. */
      profileMatch?: NativeProfileMatch;
    };

export type CompileFailure = {
  ok: false;
  diagnostics: ScrDiagnostic[];
  sourceTexts: Map<string, string>;
};

/** Non-failing findings of a successful build: divergence warnings
 * (SC6xxx — sites that compile but can behave differently from Node), with
 * the sources they point into. Present only when the build lowered the
 * program and found at least one; a cache hit that skips lowering carries
 * none (`scriptc coverage` always reports them). */
export interface CompileWarnings {
  warnings?: ScrDiagnostic[];
  sourceTexts?: Map<string, string>;
  /** The Node islands the build ran: the npm packages and the program
   * modules (absolute file paths). Reported again on an executable cache
   * hit, so a runner can tell an island result from a native one. */
  islands?: { packages: string[]; modules: string[] };
  /** What the build's frontend pass lowered (lowerer.ts's coverage stats):
   * statements attempted, statements that could not be lowered, functions
   * whose signatures were skipped, and how many statements compile into
   * dynamic-tier functions. The build measured these on the program it
   * compiled, so a caller can assert its lowering quality without a second
   * `analyze()` pass over the same program. Absent on an executable cache
   * hit, which skips the frontend; `scriptc coverage` reports coverage from
   * the analysis that always lowers. */
  stats?: LowerStats;
}

export type CompileSourceResult =
  | ({
      ok: true;
      artifact: Extract<CompileArtifact, { kind: "ir" | "llvm" | "asm" | "obj" }>;
    } & CompileWarnings)
  | CompileFailure;

/** Historical executable result shape retained for source compatibility. */
export type CompileResult =
  | {
      ok: true;
      binaryPath: string;
      llvmPath: string;
      irPath?: string;
      backend: "llvm";
    }
  | CompileFailure;

export type CompileExecutableResult =
  /** The generated LLVM source is retained beside the executable. */
  | (Extract<CompileResult, { ok: true }> & {
      artifact: Extract<CompileArtifact, { kind: "exe" }>;
    } & CompileWarnings)
  | CompileFailure;

/** Result union for callers that choose outputKind dynamically. */
export type CompileRequestResult = CompileSourceResult | CompileExecutableResult;

export interface CompileLibraryOptions {
  profilePath: string;
  /** Where the archive and the kept program TU land. */
  outDir: string;
  /** Artifact path. Default: <stem>.lib.a, or <stem>.wasm for wasm32-wasi. */
  outPath?: string;
  emitIr?: boolean;
  sanitize?: boolean;
  /** WebAssembly SIMD128 for a wasm32-wasi library (see
   * CompileOptions.wasmSimd). */
  wasmSimd?: boolean;
}

export type CompileLibraryResult =
  /** `sidecarPath` is present exactly when the profile declares a
   * `sidecar` section: the contract JSON written beside the archive by
   * the same invocation (ask 2). */
  | {
      ok: true;
      archivePath: string;
      llvmPath: string;
      backend: "llvm";
      irPath?: string;
      sidecarPath?: string;
      /** The warnings an executable build reports (divergences and
       * performance warnings, among them each statement deferred to run time;
       * unused settings; type patches that did not apply), and the texts of
       * the files they point into. */
      warnings: ScrDiagnostic[];
      warningTexts: Map<string, string>;
    }
  | { ok: false; diagnostics: ScrDiagnostic[]; sourceTexts: Map<string, string> };

/** What a coverage analysis lowers. "full" lowers the unreached remainder
 * in a throwaway pass; "reached" skips it, so the report covers the entry
 * path only. */
export type CoverageMode = "full" | "reached";

export interface AnalyzeOptions {
  /** `--coverage`: "full" (the default) also lowers the code the entry never
   * reaches, in a throwaway pass. "reached" skips it: the report has no
   * unreached group, its statement totals count reached statements only,
   * and it says the unreached code was not analyzed. */
  coverage?: CoverageMode;
  /** --npm-static (see CompileOptions.npmStatic): the analysis compiles
   * opted-in packages' JS as program modules and the coverage report
   * carries each package's native/refused status. */
  npmStatic?: readonly string[] | "auto";
  /** `--define` (see CompileBaseOptions.define). */
  define?: Defines;
  /** Analyze with the outbound native bindings from this FFI manifest. */
  ffiProfilePath?: string;
  /** Coverage-only external host type surfaces: exact bare module
   * specifier → local declaration file. The checker uses the declarations
   * to analyze project code, but imported runtime values remain explicit
   * SC1010 blockers rather than being counted as executable. */
  externalTypes?: Readonly<Record<string, string>>;
  /** `--tier` (see CompileBaseOptions.tier). */
  tier?: TierMode;
  /** `--explain-dynamic`: attach the tier-assignment report
   * (CoverageInput.tiers). Such analyses bypass the verdict cache. */
  explainDynamic?: boolean;
  /** `--wasm <file>`: WebAssembly module files the program loads that its
   * sources do not name (absolute paths); reported with the discovered ones. */
  wasm?: readonly string[];
  /** The Node island policy's command-line half (report-only: coverage
   * reports which packages and modules would run in a Node island). */
  nodeIslands?: NodeIslandOptions;
  /** `--strict` (see CompileBaseOptions.strict): with --provenance-sources,
   * a mapped source's published dependencies compile from their shipped
   * JavaScript so the analysis reports what they cost, instead of the
   * island the default build would give them. */
  strict?: boolean;
}

export interface AnalyzeResult {
  coverage: CoverageInput;
  sourceTexts: Map<string, string>;
  /** The conversions of the lowered program that build a new object
   * (frontend/lowering/width-copies.ts), present when it has any. */
  widthCopies?: WidthCopyFact[];
}
