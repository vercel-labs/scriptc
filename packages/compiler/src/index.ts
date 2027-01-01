import { setShapeOverlayMemoDir, shapeOverlayEnabled } from "./frontend/shape-inference/index.js";
import { jsInferenceEnabled } from "./frontend/js-inference.js";
import {
  beginCompileServices,
  compileFrontendServices,
  createNodeFrontendServices,
  endCompileServices,
  nodeFrontendServices,
} from "./frontend/services-node.js";
import {
  runTypePatchCommand,
  type TypePatchCommandRequest,
  type TypePatchCommandResult,
} from "./frontend/type-patches/command.js";
import { optimizationField, type NativeOptimization } from "./backend/optimization.js";
import { targetCpuField, targetCpuTargetRefusal } from "./backend/target-cpu.js";
import {
  compilationTiming,
  timingProcessMetrics,
  type CompilationTiming,
  type TimingClock,
} from "./timing.js";
import { prepareExecutableModule, type PreparedExecutableModule } from "./executable/prepare.js";
import { finishNodeIslands } from "./executable/islands.js";
import {
  loweringOptions,
  prepareLoweredProgram,
  usesLoweredProgram,
} from "./executable/lowered.js";
import type { LowerStats } from "./frontend/lowering/lowerer.js";
import { nodeIslandOptionsKey } from "./node-islands/policy.js";
import { installNodeIslandBuildHost } from "./node-islands/host-node.js";
import {
  prepareLibrary,
  libraryLocalizeSymbols,
  libraryWasmExports,
  libraryWasmRefusal,
} from "./library/prepare.js";
import { analyzeWithFrontend } from "./frontend/analysis.js";
import { checkerCacheIdentity, checkerContentIdentity } from "./frontend/ts7/checker-backend.js";
import { setLibDiagnosticsStore } from "./frontend/ts7/lib-diagnostics.js";
import { analyzeWithVerdictCache, fileVerdictStore } from "./coverage/verdict-cache.js";
import { coverageCompilerIdentity } from "./coverage/verdict-startup.js";
import {
  directoryUnitStore,
  unitReuseEnabled,
  type UnitStore,
} from "./frontend/lowering/unit-reuse.js";
import { commentOnlyReplay } from "./coverage/verdict-semantic.js";
import { llvmRefusalDiags, targetRefusalDiag } from "./backend/target-diagnostics.js";
import type {
  CompileOptions,
  CompileSourceOptions,
  CompileRequestOptions,
  CompileSourceResult,
  CompileResult,
  CompileExecutableResult,
  CompileRequestResult,
  CompileLibraryOptions,
  CompileLibraryResult,
  CompileFailure,
  AnalyzeOptions,
  AnalyzeResult,
} from "./compile-types.js";
export type {
  CompileOutputKind,
  CompileBaseOptions,
  CompileOptions,
  CompileSourceOptions,
  CompileRequestOptions,
  CompileArtifact,
  CompileFailure,
  CompileSourceResult,
  CompileResult,
  CompileExecutableResult,
  CompileRequestResult,
  CompileLibraryOptions,
  CompileLibraryResult,
  AnalyzeOptions,
  AnalyzeResult,
} from "./compile-types.js";
import { compilePackedLibrary } from "./backend/library-pack.js";
import { node24FetchCompatProfile } from "./compat/fetch-profile.js";
import { libFnSignatures } from "./ir/builtin-signatures.js";
import {
  type FunctionLayout,
  hasStartupTier,
  parseFunctionLayout,
  startupCalleesOf,
  startupSymbolsOf,
} from "./backend/llvm/function-layout.js";
import { InternalCompilerError } from "./errors.js";
import { frontendProcessExecArgv } from "./frontend-process-args.js";
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  clearCcCaches,
  configuredTargetPlatform,
  type NativeArtifactDependency,
} from "./backend/native-toolchain.js";
import { buildCacheRoot, prepareBuildCacheRoot, pruneBuildCache } from "./backend/build-cache.js";
import { finishObservedUnits } from "./units/finalize.js";
import { unitsModeRefusal, unitsModeValue } from "./units/mode.js";
import {
  CcCompileError,
  compileExternalC,
  compileExternalCLibrary,
  executableNativeEnvironmentFingerprint,
  mobileLibraryTarget,
  mobileTargetRefusal,
  resolveCc,
} from "./backend/external-c.js";
import {
  emitLlvmModuleSource,
  LlvmUnsupportedError,
  lowRegionTarget,
} from "./backend/llvm/emitter.js";
import { inlineRcOption } from "./backend/llvm/shapes.js";
import {
  emitNativeArtifact,
  llvmInputBytes,
  type LlvmInput,
  NativeCodegenError,
  nativeProgramOptimizationLevel,
  readProfileFunctionNames,
  writeLlvmSource,
} from "./backend/native-codegen.js";
import {
  generatedDispatchOptFor,
  nativeBuildPartitions,
  nativePartitionPaths,
} from "./backend/native-codegen-core.js";
import { privateSiblingPath } from "./backend/build-cache.js";
import {
  dataLayoutForTriple,
  nativeCodegenTarget,
  nativeCodegenTargetRefusal,
  staticLinkRefusal,
} from "./backend/targets.js";
import { windowsSubsystemLinkerArgs, type WindowsSubsystem } from "./backend/targets.js";
import { createNativeLinkInfo } from "./backend/native-link-info.js";
import {
  RuntimePackError,
  loadRuntimePack,
  type RuntimePackSelection,
} from "./backend/runtime-pack.js";
import { createNativeLinkPlan } from "./backend/link-plan.js";
import {
  nativeProfileKey,
  nativeProfileLayout,
  nativeProfileRefusal,
  profileBlocksPath,
  profileHasContextCounts,
  recordProfileBlocksPath,
  type NativeProfileMatch,
  type NativeProfileOptions,
} from "./backend/native-profile.js";
import {
  executableLinkerEnvironmentFingerprint,
  installRuntimeDataFiles,
  linkNativeExecutable,
  platformLinkerSupportsPersistentCache,
  resolvePlatformLinker,
} from "./backend/linker.js";
import {
  splitLlvmLibraryProgram,
  splitLlvmProgram,
  splitLlvmProgramFile,
} from "./backend/llvm/split.js";
import { splitSanitizedProgramFile } from "./backend/llvm/partition.js";
import {
  emitLibraryIdentityLines,
  replaceLibraryIdentity,
  stripLibraryIdentity,
} from "./backend/library-identity-markers.js";
import {
  ffiNativeBuildDiag,
  iceDiag,
  nativeCodegenDiag,
  type ScrDiagnostic,
} from "./diagnostics/diagnostic.js";
import { libnodeCacheKey, libnodeTarget } from "./node-islands/libnode.js";
import { loadLibraryProfile, type LibraryProfile } from "./library/library-profile.js";
import { clearFenceEvalCaches, decorateLibraryRefusals } from "./library/fence-eval.js";
import {
  canonicalModuleGraph,
  clearSidecarCaches,
  compilerReleaseVersion,
  libraryIdentityHashes,
  updateSidecarIdentity,
} from "./library/sidecar.js";
import { type IrModule, type SrcLoc } from "./ir/ir.js";
import { buildIrWith, type IrBuildOptions, type IrBuildResult } from "./ir/external-build.js";
import {
  jsObjectModelFact,
  moduleRuntimeFeatures,
  type RuntimeFeatures,
} from "./ir/runtime-features.js";
import { serializeModuleParts } from "./ir/serialize.js";
import { isFileTextPart, readTextParts, type TextPart, writeTextParts } from "./text-parts.js";
import { validateModule } from "./ir/validate.js";
import { compilerOwnedFileRoots } from "./frontend/dts-paths.js";
import { loadProgramWithServices } from "./frontend/program-node.js";
import { programHostLoads } from "./frontend/services.js";
import { runFrontend, type FrontendFactory } from "./frontend/pipeline.js";
import {
  type ProvenanceSources,
  provenanceSources,
  setProvenanceSources,
} from "./frontend/provenance-registry.js";
import { clearResolveCaches } from "./frontend/resolve.js";
import { loadFfiProfile, type FfiProfile } from "./ffi/ffi-manifest.js";
import { carriesDebugSources, executableLinkFeatures } from "./backend/executable-features.js";
import { noLinkFeatures } from "./backend/native-link-info-core.js";
import { sourceTextLoader } from "./backend/source-text-loader.js";
import { youngNurseryRequested } from "./backend/young-nursery.js";
import { heapCensusRequested } from "./backend/llvm/heap-census.js";
import { debugJsIcWays } from "./backend/llvm/js-ic.js";
import { invalidIrSourceLoc } from "./backend/llvm/invalid-ir-loc.js";
import { dynIndexFastpath } from "./ir/js-ic.js";
import { representationReportPath } from "./backend/llvm/repr-report.js";
import {
  type FrontendInputSnapshot,
  FrontendInputTracker,
  trackedReadFile,
} from "./frontend/input-tracker.js";
import {
  libraryFrontendImplementationFingerprint,
  publishEarlyLibraryCache,
  readEarlyLibraryCache,
  readSemanticLibraryCache,
  type EarlyLibraryCacheOptions,
  type EarlyLibraryCachePublish,
  type EarlyLibraryNativeFeatures,
  type SemanticLibraryCacheHit,
} from "./library/library-cache.js";
import {
  hasEarlyExecutableNativeBuild,
  publishEarlyExecutableCache,
  publishEarlyExecutableRoute,
  readEarlyExecutableCache,
  recordEarlyExecutableNativeBuild,
  type EarlyExecutableCacheOptions,
  type EarlyExecutableNativeFeatures,
} from "./executable/executable-cache.js";
import { compilerImplementationIdentity } from "./library/compiler-self-identity.js";

export const VERSION = "0.0.1";

export {
  EXTERNAL_OBJECT_ABI_STABILITY,
  RUNTIME_ABI_MARKER,
  RUNTIME_ABI_VERSION,
} from "./backend/runtime-abi.js";
export type { NativeLinkInfo, NativeLinkFeatures } from "./backend/native-link-info.js";
export type { WindowsSubsystem } from "./backend/targets.js";

export { InternalCompilerError } from "./errors.js";
export {
  compileExternalC as compileC,
  compileExternalC,
  runtimeSrcDir,
  type CcOptions,
  type NativeCacheWarmProfile,
  type WarmNativeCachesOptions,
  type WarmNativeCachesResult,
} from "./backend/external-c.js";
export { warmNativeCaches } from "./backend/warm-cache.js";
export { mergeNativeProfiles as mergeProfiles } from "./backend/native-codegen.js";

/** `scriptc types patch|list` with the Node frontend's parser. */
export async function typePatches(
  request: TypePatchCommandRequest,
): Promise<TypePatchCommandResult> {
  return runTypePatchCommand(request, (path, text, kind) =>
    nodeFrontendServices().parse(path, text, kind),
  );
}
export { collectGarbageUnderHeapPressure } from "./heap-collection.js";
export {
  ANDROID_MIN_API,
  IPHONEOS_MIN_VERSION,
  isAndroidTarget,
  isIosTarget,
  isMobileTarget,
  mobileLibraryTarget,
  mobileTargetRefusal,
} from "./backend/external-c.js";
export { emitLlvmModule, type LlvmTargetOptions } from "./backend/llvm/emitter.js";
export type { ScrDiagnostic } from "./diagnostics/diagnostic.js";
import { warningSourceTexts } from "./diagnostics/build-warnings.js";
export {
  renderDiagnostics,
  renderDiagnostics as renderAll,
  renderDiagnostic,
} from "./diagnostics/render.js";
export {
  renderCoverage,
  renderExplainDynamic,
  renderExplainIsland,
  coverageEnvelope,
  coveragePasses,
  type CoverageInput,
  type CoverageFailOn,
} from "./coverage/report.js";
export type { NodeIslandReport, NodeIslandEntry } from "./node-islands/summary.js";
export type { NodeIslandOptions, NodeIslandsMode } from "./node-islands/policy.js";
export {
  TIER_MODES,
  type DemotedUnit,
  type DemotionRequest,
  type DemotionSeed,
  type DemotionUnit,
  type DemotionUnitKind,
  type TierMode,
  type TierReport,
} from "./frontend/tier-analysis.js";
export {
  buildEnvelope,
  DIAGNOSTICS_SCHEMA_VERSION,
  type DiagnosticsEnvelope,
  type DiagnosticGroup,
  type LocatedDiagnostic,
  type DiagnosticCategory,
  type DiagnosticScope,
} from "./diagnostics/envelope.js";
export {
  generateSurfaceManifest,
  renderSurfaceManifest,
  MANIFEST_SCHEMA_VERSION,
  type SurfaceManifest,
  type SurfaceManifestEntry,
} from "./coverage/surface-manifest.js";
export {
  node24FetchCompatProfile,
  type FetchCompatEvidence,
  type FetchCompatFacet,
  type FetchCompatInventory,
  type FetchCompatInventoryEntry,
  type FetchCompatInventoryExclusion,
  type FetchCompatInventoryPlacement,
  type FetchCompatInventoryStatus,
  type FetchCompatOperation,
  type FetchCompatOption,
  type FetchCompatProfile,
} from "./compat/fetch-profile.js";
export { libFnSignatures } from "./ir/builtin-signatures.js";
/** @deprecated Use `libFnSignatures()`. Built when this module loads; the
 * native compiler does not load this module. */
export const LIB_FN_SIGS = libFnSignatures();
/** @deprecated Use `node24FetchCompatProfile()`. Built when this module
 * loads; the native compiler does not load this module. */
export const NODE24_FETCH_COMPAT_PROFILE = node24FetchCompatProfile();
export { validateModule } from "./ir/validate.js";
export type {
  IrClassDef,
  IrExpr,
  IrFunction,
  IrLocal,
  IrModule,
  IrParam,
  IrRecordField,
  IrRecordShape,
  IrStmt,
  IrType,
  SrcLoc,
} from "./ir/ir.js";
export { parseIrEnvelope } from "./ir/external-format.js";
export type {
  IrEnvelopeParseFailure,
  IrEnvelopeParseResult,
  IrInputEnvelope,
  IrCapability,
} from "./ir/external-format.js";
export {
  moduleCapabilities,
  validateExternalEnvelope,
  type IrExternalDiagnostic,
  type IrExternalValidationOptions,
  type IrExternalValidationResult,
} from "./ir/external-validate.js";
export type { IrBuildDiagnostic, IrBuildOptions, IrBuildResult } from "./ir/external-build.js";
export {
  assignLegacyTiers,
  dynamicOperationOf,
  functionTier,
  type DynamicFunction,
  type IrTier,
} from "./ir/tiers.js";
export {
  deserializeModule,
  deserializeModuleBytes,
  IR_VERSION,
  serializeModule,
  serializeModuleParts,
} from "./ir/serialize.js";
export {
  resolveLibraryFences,
  type LibraryFenceDecl,
  type ResolvedLibraryFence,
} from "./library/fence-eval.js";
export {
  emittedSourcePath,
  loadLibraryProfile,
  profileTeaching,
  profileRemediation,
  LIB_PARAM_CLASSES,
  LIB_RETURN_CLASSES,
  type LibraryProfile,
  type LibraryExportEntry,
  type LibrarySidecarConfig,
  type LibParamClass,
  type LibReturnClass,
} from "./library/library-profile.js";
export {
  loadFfiProfile,
  FFI_CALLBACK_PARAM_CLASSES,
  FFI_PARAM_CLASSES,
  FFI_RETURN_CLASSES,
  type FfiCallbackParam,
  type FfiCallbackParamClass,
  type FfiContextParam,
  type FfiFunction,
  type FfiParamClass,
  type FfiProfile,
  type FfiReturnClass,
  type FfiValueParamClass,
} from "./ffi/ffi-manifest.js";
export {
  assembleTrapTeaching,
  TRAP_TEACHING_MARKER,
  TRAP_TEACHING_SEP,
} from "./library/trap-teaching.js";
export {
  abiExportSuffixes,
  buildSidecar,
  canonicalModuleGraph,
  canonicalPath,
  compilerReleaseVersion,
  libraryIdentityHashes,
  SIDECAR_FORMAT,
  type SidecarDoc,
  type SidecarBuildInput,
  type SidecarBuildResult,
  type TypeRef,
  type PayloadDescriptor,
} from "./library/sidecar.js";
export { validateSidecar } from "./library/sidecar-validate.js";
export {
  BUILD_ID_SEED,
  SOURCE_HASH_SEED,
  hex16,
  lengthPrefixedStream,
  wyhash64,
} from "./library/wyhash.js";
export {
  STDLIB_SURFACE,
  STATIC_MATH_PROPS,
  type StdlibFnEntry,
} from "./frontend/lowering/surfaces.js";
export {
  ambientDtsPath,
  isExactExternalTypeSpecifier,
  overridesDtsPath,
} from "./frontend/program-node.js";
export { resolveProvenanceSources } from "./frontend/provenance.js";
export { wasiGuestPath, type HostPathFlavor } from "./wasi-paths.js";
export {
  setProvenanceSources,
  type ProvenancePackageSource,
  type ProvenanceSources,
} from "./frontend/provenance-registry.js";
export * as ir from "./ir/api.js";

/** Clang may print every warning from the generated/runtime translation
 * units before the actionable linker failure. Keep the source diagnostic
 * precise by starting at the first portable linker marker; if the driver
 * supplied no recognizable marker, retain only its bounded tail. */
function ffiNativeBuildDetail(err: CcCompileError): string {
  const lines = err.stderr.trim().split(/\r?\n/);
  const linkerMarker = lines.findIndex((line) =>
    /(?:Undefined symbols|undefined reference to|unresolved external symbol|duplicate symbol|library not found for|cannot find -l|unable to find library|file format not recognized|linker command failed|fatal error LNK|lld-link: error)/i.test(
      line,
    ),
  );
  const relevant = linkerMarker >= 0 ? lines.slice(linkerMarker) : lines.slice(-40);
  const output = relevant.join("\n").trim();
  return (
    `${err.driver} ${linkerMarker >= 0 ? "could not link the generated program" : "failed while building the generated program"}` +
    (output.length > 0 ? `:\n${output}` : "")
  );
}

/** Platform semantics depend on the output target, without compiler discovery. */
export function buildTargetPlatform(env: NodeJS.ProcessEnv = process.env): string {
  return configuredTargetPlatform(env);
}

/** Target-platform classification without compiler or SDK discovery. Source
 * artifacts need target semantics for lowering, but do not need a native
 * toolchain merely to decide whether that target is Windows, WASI, etc. */
export function sourceTargetPlatform(env: NodeJS.ProcessEnv = process.env): string {
  return configuredTargetPlatform(env);
}

export function analyze(entryPath: string, opts: AnalyzeOptions = {}): AnalyzeResult {
  // One scope for the whole analysis: its island reload and retry lowerings
  // load the program again, and they reuse the checker that answered the
  // first load instead of starting a cold one.
  const services = beginCompileServices();
  try {
    return analyzeWithFrontend(entryPath, opts, buildTargetPlatform(), nodeFrontend);
  } finally {
    endCompileServices(services);
  }
}

/** analyze() behind the coverage verdict cache (the CLI's `scriptc
 * coverage`): an unchanged program, or one whose TypeScript edits only
 * touch comments, replays the previous verdict without lowering. */
export async function analyzeCached(
  entryPath: string,
  opts: AnalyzeOptions = {},
): Promise<AnalyzeResult> {
  entryPath = resolve(entryPath);
  const root = await prepareBuildCacheRoot(buildCacheRoot());
  if (root === null || provenanceSources() !== null) return analyze(entryPath, opts);
  const directory = join(root, "coverage-v1");
  const implementation = await coverageCompilerIdentity(directory);
  if (implementation === null) return analyze(entryPath, opts);
  const { result, outcome } = analyzeWithVerdictCache(
    entryPath,
    opts,
    {
      store: fileVerdictStore(directory),
      identity: implementation.digest,
      platform: buildTargetPlatform(),
      semanticReplay: commentOnlyReplay,
    },
    () => analyze(entryPath, opts),
  );
  if (process.env["SCRIPTC_TIMING"] === "1") {
    process.stderr.write(`scriptc coverage cache ${JSON.stringify({ outcome })}\n`);
  }
  return result;
}

// Island builds ask Node where the compiler runs under it (node-islands/host.ts).
installNodeIslandBuildHost();

const nodeFrontend: FrontendFactory = (
  entry,
  npmStatic,
  externalTypes,
  libraryNpmStatic,
  options,
) => {
  // One syntax parser for every load of this compile, and program hosts
  // that serve several loads (FrontendServices.reuseProgramHosts). Inside a
  // compile scope (beginCompileServices) the later frontends — the island
  // reload and each retry round's loads — share the hosts this one leaves
  // idle instead of starting a cold checker each.
  const shared = compileFrontendServices();
  const services = shared ?? createNodeFrontendServices();
  try {
    services.reuseProgramHosts(programHostLoads());
    const frontend = runFrontend(
      entry,
      (path, loadOptions) => loadProgramWithServices(path, services, loadOptions),
      npmStatic,
      externalTypes,
      libraryNpmStatic,
      options,
    );
    return {
      ...frontend,
      dispose: () => {
        try {
          frontend.dispose();
        } finally {
          // A shared scope closes its services when the compile ends.
          if (shared === null) services.close();
        }
      },
    };
  } catch (error) {
    if (shared === null) services.close();
    throw error;
  }
};

/** The checker's part of the executable cache key (`checkerCacheIdentity`), as the CLI's startup route computes it. */
function checkerField(): { checker?: string } {
  const checker = checkerCacheIdentity();
  return checker === undefined ? {} : { checker };
}

/** The checker's part of a lowered program's compiler identity: the checker
 * version alone, so a file written on one runner is accepted on another at
 * the same commit. The executable cache above stays per host. */
function checkerContentField(): { checker?: string } {
  const checker = checkerContentIdentity();
  return checker === undefined ? {} : { checker };
}

/** The whole pipeline: load → preflight → lower → validate → emit LLVM → link. */
function clearCompileSessionCaches(): void {
  clearResolveCaches();
  clearCcCaches();
  clearSidecarCaches();
  clearFenceEvalCaches();
}

/** Whether this build sets SCRIPTC_UNITS at all (a refused value still takes
 * the full path, so its refusal is the one diagnostic). */
function unitsObserving(): boolean {
  const raw = unitsModeValue();
  return raw !== undefined && raw !== "";
}

/** SCRIPTC_UNITS' gate: separate compilation is a development-build feature,
 * and only M0's observe mode exists. A refused build reports one diagnostic
 * before any load, so it costs nothing. */
function unitsOptionRefusal(entryPath: string, opts: CompileRequestOptions): CompileFailure | null {
  const refusal = unitsModeRefusal(opts.optimization);
  if (refusal === null) return null;
  return {
    ok: false,
    diagnostics: [nativeCodegenDiag("SC3002", refusal.message, entryPath, refusal.hint)],
    sourceTexts: new Map(),
  };
}

export function compile(
  entryPath: string,
  opts: CompileSourceOptions,
): Promise<CompileSourceResult>;
export function compile(entryPath: string, opts: CompileOptions): Promise<CompileExecutableResult>;
export function compile(
  entryPath: string,
  opts: CompileRequestOptions,
): Promise<CompileRequestResult>;
export async function compile(
  entryPath: string,
  opts: CompileRequestOptions,
): Promise<CompileRequestResult> {
  const unitsRefusal = unitsOptionRefusal(entryPath, opts);
  if (unitsRefusal !== null) return unitsRefusal;
  clearCompileSessionCaches();
  // `shapeOverlay` reaches the frontend (and its child process) through
  // the environment the overlay reads.
  const overlayEnv = process.env["SCRIPTC_SHAPE_OVERLAY"];
  if (opts.shapeOverlay !== undefined)
    process.env["SCRIPTC_SHAPE_OVERLAY"] = opts.shapeOverlay ? "1" : "0";
  const frontendInputs = new FrontendInputTracker();
  const warnings: CompileWarningSink = { warnings: [], sourceTexts: null };
  // compileTracked starts it for a build with no earlier build of the same invocation.
  const frontendProcess = preparesInChildProcess(opts) ? new FrontendProcess() : undefined;
  try {
    const result = await frontendInputs.run(() =>
      compileTracked(entryPath, opts, frontendInputs, warnings, frontendProcess),
    );
    return withCompileWarnings(result, warnings, opts.strict === true);
  } finally {
    setLibDiagnosticsStore(null);
    frontendProcess?.release();
    if (opts.shapeOverlay !== undefined) {
      if (overlayEnv === undefined) delete process.env["SCRIPTC_SHAPE_OVERLAY"];
      else process.env["SCRIPTC_SHAPE_OVERLAY"] = overlayEnv;
    }
  }
}

/** Build a native binary or object from an external IR envelope
 * (ir/external-build.ts). The envelope is parsed and validated first; only
 * a module that passes every external check reaches the executable
 * pipeline, and every refusal is returned as a diagnostic rather than
 * thrown. */
export function buildFromIr(
  input: string | Uint8Array,
  options: IrBuildOptions,
): Promise<IrBuildResult> {
  return buildIrWith(compile, input, options);
}

/** Divergence warnings collected while a compile lowers (none when a cache
 * hit skips lowering), and the Node islands the build ran. */
interface CompileWarningSink {
  warnings: ScrDiagnostic[];
  sourceTexts: Map<string, string> | null;
  islands?: { packages: string[]; modules: string[] };
  /** What the build's frontend pass lowered (CompileWarnings.stats). */
  stats?: LowerStats;
}

/** The Node islands a build ran, stored with its cache entry so a cache hit
 * reports them again (a runner reads them to tell an island pass from a
 * native one). */
function islandFields(sink: CompileWarningSink | undefined): {
  islands?: { packages: string[]; modules: string[] };
} {
  return sink?.islands === undefined ? {} : { islands: sink.islands };
}

/** Every warning the build reported, stored with its cache entry so a cache
 * hit repeats them exactly: a hit skips lowering, and skipping it must not
 * hide a diagnostic the cold build prints. The texts their frames render from
 * ride along for the files the frontend rewrote (its JSX): the file on disk
 * no longer holds the positions the warnings name. */
function warningFields(sink: CompileWarningSink | undefined): {
  warnings?: ScrDiagnostic[];
  warningTexts?: ReadonlyMap<string, string>;
} {
  const warnings = sink?.warnings ?? [];
  if (warnings.length === 0) return {};
  const texts = new Map<string, string>();
  for (const w of warnings) {
    const text = sink?.sourceTexts?.get(w.loc.file);
    if (text !== undefined) texts.set(w.loc.file, text);
  }
  return { warnings, ...(texts.size === 0 ? {} : { warningTexts: texts }) };
}

/** The profile match of a --profile-use build's program object, for its
 * artifact and its executable cache entry, which a cache hit reports again. */
function profileMatchField(object: NativeProgramObject | null): {
  profileMatch?: NativeProfileMatch;
} {
  return object?.profileMatch === undefined ? {} : { profileMatch: object.profileMatch };
}

/** The partitions a divided module's executable was linked from, for its
 * executable cache entry (executable/executable-cache.ts). */
function partitionsField(object: NativeProgramObject | null): { partitions?: number } {
  return object?.partitions === undefined ? {} : { partitions: object.partitions };
}

function withCompileWarnings<T extends CompileRequestResult>(
  result: T,
  sink: CompileWarningSink,
  strict: boolean,
): T {
  if (!result.ok) return result;
  const islands = sink.islands === undefined ? {} : { islands: sink.islands };
  const stats = sink.stats === undefined ? {} : { stats: sink.stats };
  // SC6107 is strict mode's finding. The build stores it with its warnings,
  // so a --strict build answered from an ordinary build's cache entry still
  // sees it; the ordinary result a caller reads leaves it out.
  const warnings = strict
    ? sink.warnings
    : sink.warnings.filter((warning) => warning.code !== "SC6107");
  if (warnings.length === 0) return { ...result, ...islands, ...stats };
  return {
    ...result,
    warnings,
    sourceTexts: sink.sourceTexts ?? new Map(),
    ...islands,
    ...stats,
  };
}

/** Build-time API compatibility fence: a caller's existing CompileOptions
 * variable must retain the executable result aliases without narrowing. */
async function assertCompileOptionsCompatibility(
  entryPath: string,
  opts: CompileOptions,
): Promise<void> {
  const result = await compile(entryPath, opts);
  if (result.ok) {
    const binaryPath: string = result.binaryPath;
    void binaryPath;
  }
}
void assertCompileOptionsCompatibility;

/** The historical exported CompileResult itself remains executable-shaped. */
function assertCompileResultCompatibility(result: CompileResult): void {
  if (result.ok) {
    const binaryPath: string = result.binaryPath;
    void binaryPath;
  }
}
void assertCompileResultCompatibility;

function executableNativeFeatures(
  mod: IrModule,
  backend: "llvm",
  optimization: NativeOptimization,
  largePages: boolean,
  strip: boolean,
  knownRuntimeFeatures?: RuntimeFeatures,
): EarlyExecutableNativeFeatures {
  const features = {
    backend,
    ...optimizationField(optimization),
    ...executableLinkFeatures(
      mod,
      largePages,
      carriesDebugSources(optimization, strip),
      nativeCodegenTarget()?.objectFormat === "coff",
      knownRuntimeFeatures,
    ),
  };
  // The executable cache record spells every boolean key (BOOLEAN_NATIVE_KEYS
  // in executable-cache.ts), and mutableBuffers is optional in the link
  // features so that a program without the fact keeps its link identity.
  return { ...features, mutableBuffers: features.mutableBuffers === true };
}

/** Install the run-time data files of the selected runtime pack beside an
 * executable this build linked while features.intl is true (ICU's
 * icudt78l.dat). Every path that produces an Intl executable calls it: the
 * pack link path installs them from its own selection (linker.ts), and the
 * C-source path — sanitized builds, and links that do not start from a
 * program object — compiles the runtime itself and would otherwise leave a
 * binary whose Intl forms throw at run time for want of data. */
async function installRuntimeDataBesideExecutable(
  features: EarlyExecutableNativeFeatures,
  outPath: string,
): Promise<void> {
  const pack = await intlRuntimePack(features);
  if (pack !== null) await installRuntimeDataFiles(pack, outPath);
}

/** The host target's runtime pack selection for an Intl program, or null
 * when the program does not use Intl or the build has no host target. */
async function intlRuntimePack(
  features: EarlyExecutableNativeFeatures,
): Promise<RuntimePackSelection | null> {
  if (features.intl !== true) return null;
  const target = nativeCodegenTarget();
  if (target === null) return null;
  return loadRuntimePack({
    target,
    features,
    optimization: features.optimization ?? "release",
  });
}

/** The pack's ICU archive and the include root of the ICU headers it ships
 * (`<root>/unicode/*.h`), both verified by loadRuntimePack, for the
 * C-source path to link and compile scr_intl.c against. Null when the pack
 * lists no headers: that path then builds ICU from its fetched release. */
function runtimePackIcuInputs(
  pack: RuntimePackSelection | null,
): { archive: string; include: string } | null {
  if (pack === null) return null;
  const header = pack.selectedHeaderArtifacts[0];
  const index = pack.selectedArchiveArtifacts.findIndex(
    (artifact) => "id" in artifact && artifact.id === "icu",
  );
  if (header === undefined || index < 0) return null;
  return {
    archive: pack.archives[index]!,
    include: join(pack.root, dirname(dirname(header.path))),
  };
}

async function compileExecutableNative(
  features: EarlyExecutableNativeFeatures,
  llvmPath: string,
  outPath: string,
  sanitize: boolean,
  ffi: FfiProfile | null,
  windowsSubsystem?: WindowsSubsystem,
  strip?: boolean,
  staticLink = false,
  programSplit: ReturnType<typeof splitLlvmProgram> = null,
  programObjectDependencies: readonly NativeArtifactDependency[] = [],
  onArtifactReady?: NonNullable<Parameters<typeof compileExternalC>[0]["onArtifactReady"]>,
  programPartitions: readonly string[] = [],
  profileGenerate = false,
  /** The kept LLVM text's shared name, when `llvmPath` is the build's private copy of it
   * (BuildSources): the spelling clang sees and native cache keys name. */
  llvmVisiblePath?: string,
  profileLayout = false,
  hugeText = true,
  startupSymbols: readonly string[] = [],
): Promise<void> {
  const programIsObject = /\.(?:o|obj)$/.test(llvmPath);
  const runtimePackTarget = programIsObject && !sanitize ? nativeCodegenTarget() : null;
  if (runtimePackTarget !== null) {
    const plan = await createNativeLinkPlan({
      target: runtimePackTarget,
      programObject: llvmPath,
      programPartitions,
      outPath,
      features,
      ffi,
      optimization: features.optimization ?? "release",
      ...(strip ? { strip: true } : {}),
      ...(staticLink ? { staticLink: true } : {}),
      ...(windowsSubsystem === undefined ? {} : { windowsSubsystem }),
      ...(profileGenerate ? { profileGenerate: true } : {}),
      ...(profileLayout ? { profileLayout: true } : {}),
      ...(hugeText ? {} : { hugeText: false }),
      ...(startupSymbols.length === 0 ? {} : { startupSymbols }),
      programObjectDependencies,
    });
    const cacheableLinker =
      onArtifactReady !== undefined &&
      platformLinkerSupportsPersistentCache(process.env, runtimePackTarget);
    await linkNativeExecutable(plan, {
      // A caller-selected linker can be a mutable wrapper with hidden inputs,
      // and a PATH-selected `clang` can be one too. A mutable linker search
      // environment likewise names transitive files that the top-level
      // dependency snapshot cannot prove. Only a direct driver in a stable
      // link environment may publish a reusable final executable.
      //
      // An FFI profile's inputs are provable: its libraries are plan inputs
      // and dependency paths, and the objects, archives, and system libraries
      // the driver resolves for them are in the pre-link trace the publish
      // checks (objectLinkerDependencyPaths). A profile whose inputs the trace
      // cannot name leaves the proof null, and the build publishes nothing.
      ...(cacheableLinker ? { onArtifactReady } : {}),
    });
    return;
  }
  let partitionDirectory: string | null = null;
  let effectiveProgramSplit = programSplit;
  if (
    effectiveProgramSplit === null &&
    !programIsObject &&
    features.optimization === "dev" &&
    features.backend === "llvm"
  ) {
    if (sanitize) {
      // The helper's text partitioner emits only the declarations each
      // partition references, so a large debug module becomes partitions
      // instead of several copies of every declaration. Sharding is an
      // optimization: an installation without the helper keeps the
      // in-process splitter below.
      const partitioned = await splitSanitizedProgramFile(llvmPath).catch((error: unknown) => {
        if (error instanceof NativeCodegenError && error.diagnosticCode === "SC3003") return null;
        throw error;
      });
      if (partitioned !== null) {
        effectiveProgramSplit = partitioned;
        partitionDirectory = partitioned.directory;
      }
    }
    effectiveProgramSplit ??= splitLlvmProgramFile(llvmPath);
  }
  if (programIsObject)
    throw new InternalCompilerError("program objects must link against a precompiled runtime pack");
  if (staticLink)
    throw new InternalCompilerError("--static executables link against a precompiled runtime pack");
  const intlPack = await intlRuntimePack(features);
  const icuPack = runtimePackIcuInputs(intlPack);
  await compileExternalC({
    ...(llvmVisiblePath === undefined || llvmVisiblePath === llvmPath
      ? { cPath: llvmPath }
      : { cPath: llvmVisiblePath, cSourcePath: llvmPath }),
    outPath,
    cacheIdentity: "scriptc-generated-v1",
    ...optimizationField(features.optimization),
    ...(strip ? { strip: true } : {}),
    ...(windowsSubsystem === undefined ? {} : { windowsSubsystem }),
    ...(effectiveProgramSplit === null
      ? {}
      : {
          programShards: effectiveProgramSplit.shards,
          programPublicSymbols: effectiveProgramSplit.publicSymbols,
        }),
    sanitize,
    regex: features.regex,
    copying: features.copying,
    textDecoderLegacy: features.textDecoderLegacy,
    bigintBytes: features.bigintBytes,
    fileHandle: features.fileHandle,
    fetch: features.fetch,
    ...(features.eventTarget ? { eventTarget: true } : {}),
    ...(features.wasm ? { wasm: true } : {}),
    ...(features.wasmStreaming ? { wasmStreaming: true } : {}),
    ...(features.wasmJspi ? { wasmJspi: true } : {}),
    // The Node-API addon host (scr_napi.c), and the executable's exported
    // napi_* symbol table: the C-source path (sanitized builds) selects the
    // same unit and link flags the precompiled pack does.
    ...(features.napi ? { napi: true } : {}),
    ...(features.warningReplace ? { warningReplace: true } : {}),
    ...(features.promiseRejectDyn ? { promiseRejectDyn: true } : {}),
    ...(jsObjectModelFact(features) ? { jsObjectModel: true } : {}),
    ...(features.mutableBuffers === true ? { mutableBuffers: true } : {}),
    ...(features.fsFlags ? { fsFlags: true } : {}),
    ...(features.inspPromise ? { inspPromise: true } : {}),
    ...(features.fsExistsValue ? { fsExistsValue: true } : {}),
    ...(features.moduleCompileCache ? { moduleCompileCache: true } : {}),
    ...(features.sourceMap ? { sourceMap: true } : {}),
    ...(features.fnMemberProps ? { fnMemberProps: true } : {}),
    ...(features.nativeProxy ? { nativeProxy: true } : {}),
    ...(features.fsBytesWrites ? { fsBytesWrites: true } : {}),
    ...(features.fspAsync ? { fspAsync: true } : {}),
    ...(features.strdecDyn ? { strdecDyn: true } : {}),
    ...(features.processExtras ? { processExtras: true } : {}),
    ...(features.streamWriteErrors ? { streamWriteErrors: true } : {}),
    ...(features.stdioObject ? { stdioObject: true } : {}),
    ...(features.ttyColors ? { ttyColors: true } : {}),
    ...(features.consoleOptions ? { consoleOptions: true } : {}),
    ...(features.streamPipeEvents ? { streamPipeEvents: true } : {}),
    // The IncomingMessage body bridge (SCR_HTTP_BODY_ITER): the same fact
    // executableLinkFeatures selects the pack's variant with.
    ...(features.httpBodyIter ? { httpBodyIter: true } : {}),
    ...(features.assertIfErrorDyn ? { assertIfErrorDyn: true } : {}),
    // scr_inspect.c's run-time options callbacks (a stylize callback, a
    // sorted comparator). The C-source path compiles the runtime itself, so
    // it names the define the pack's `callbacks` variant carries for the same
    // fact; without it a sanitized build fences where a packed one answers.
    ...(features.inspectRuntimeOptions ? { inspectRuntimeOptions: true } : {}),
    ...(features.fsStreamSignal ? { fsStreamSignal: true } : {}),
    ...(features.nodeIsland ? { nodeIsland: true } : {}),
    ...(features.moduleNamespace ? { moduleNamespace: true } : {}),
    ...(features.moduleNamespaceDyn ? { moduleNamespaceDyn: true } : {}),
    ...(features.moduleClass ? { moduleClass: true } : {}),
    ...(features.primitiveWrapper ? { primitiveWrapper: true } : {}),
    ...(features.iteratorProto ? { iteratorProto: true } : {}),
    zlib: features.zlib,
    ...(features.brotli ? { brotli: true } : {}),
    ...(features.zstd ? { zstd: true } : {}),
    ...(features.intl ? { intl: true } : {}),
    ...(icuPack === null ? {} : { icuPack }),
    assert: features.assert,
    inspect: features.inspect,
    dynInvoke: features.dynInvoke,
    dc: features.dc,
    dynAsync: features.dynAsync,
    ...(features.fsOpenAsBlob ? { fsOpenAsBlob: true } : {}),
    ...(features.dynTier ? { dynTier: true } : {}),
    ...(features.promiseGeneric ? { promiseGeneric: true } : {}),
    ...(features.streamDyn ? { streamDyn: true } : {}),
    ...(features.handleProps ? { handleProps: true } : {}),
    ...(features.childLifecycle ? { childLifecycle: true } : {}),
    ...(features.processFeatures ? { processFeatures: true } : {}),
    ...(features.islandChild ? { islandChild: true } : {}),
    ...(features.childOptionExt ? { childOptionExt: true } : {}),
    ...(features.cluster ? { cluster: true } : {}),
    ...(features.spawnCaptureBytes ? { spawnCaptureBytes: true } : {}),
    ...(features.childErrorFields ? { childErrorFields: true } : {}),
    ...(features.childStreamFlow ? { childStreamFlow: true } : {}),
    ...(features.declAdopt ? { declAdopt: true } : {}),
    ...(features.typeOrigins ? { typeOrigins: true } : {}),
    ...(features.conversionTrace ? { conversionTrace: true } : {}),
    ...(features.dynForAwait ? { dynForAwait: true } : {}),
    ...(features.dynArrayIter ? { dynArrayIter: true } : {}),
    ...(features.dynCollections ? { dynCollections: true } : {}),
    ...(features.dynIntegrityQueries ? { dynIntegrityQueries: true } : {}),
    ...(features.reflectProtoTarget ? { reflectProtoTarget: true } : {}),
    ...(features.classTestPrototype ? { classTestPrototype: true } : {}),
    ...(features.recordSourceDelete ? { recordSourceDelete: true } : {}),
    ...(features.recordViewFrozen ? { recordViewFrozen: true } : {}),
    ...(features.genBind ? { genBind: true } : {}),
    ...(features.genReceiver ? { genReceiver: true } : {}),
    ...(features.ints ? { ints: true } : {}),
    ...(features.recordSourceGet ? { recordSourceGet: true } : {}),
    ...(features.tracebacks ? { tracebacks: true } : {}),
    ...(features.floatDigits ? { floatDigits: true } : {}),
    ...(features.arrJoinStr ? { arrJoinStr: true } : {}),
    ...(features.eventsOnceSignal ? { eventsOnceSignal: true } : {}),
    ...(features.mime ? { mime: true } : {}),
    ...(features.sqlite ? { sqlite: true } : {}),
    ...(features.largePages ? { largePages: true } : {}),
    ...(features.webStreams ? { webStreams: true } : {}),
    ...(features.fsWebStream ? { fsWebStream: true } : {}),
    ...(features.fsUtf8Stream ? { fsUtf8Stream: true } : {}),
    // The C-source link (a sanitized build) compiles the runtime itself, so it
    // needs the same Blob/File body define the runtime pack selects.
    ...(features.webBodies ? { webBodies: true } : {}),
    ...(features.abortSignal ? { abortSignal: true } : {}),
    ...(features.utilTiming ? { utilTiming: true } : {}),
    ...(features.utilMarkPromiseAsHandled ? { utilMarkPromiseAsHandled: true } : {}),
    ...(features.utilTraceSigInt ? { utilTraceSigInt: true } : {}),
    ...(features.dynBuffer ? { dynBuffer: true } : {}),
    ...(features.fsPathValue ? { fsPathValue: true } : {}),
    ...(features.builtinValues ? { builtinValues: true } : {}),
    ...(features.stdlibPrototypeValue ? { stdlibPrototypeValue: true } : {}),
    ...(features.dataViewPrototypeValue ? { dataViewPrototypeValue: true } : {}),
    ...(features.hostAbsentGlobals ? { hostAbsentGlobals: true } : {}),
    ...(features.deferredFence ? { deferredFence: true } : {}),
    ...(features.functionOwnWrite ? { functionOwnWrite: true } : {}),
    ...(features.arrayLikeDispatch ? { arrayLikeDispatch: true } : {}),
    ...(features.builtinMethodValue ? { builtinMethodValue: true } : {}),
    ...(features.computedRequire ? { computedRequire: true } : {}),
    events: features.events,
    emitter: features.emitter,
    symbol: features.symbol,
    bigint: features.bigint,
    ...(features.bigstats ? { bigstats: true } : {}),
    searchParams: features.searchParams,
    qs: features.qs,
    utilPromisify: features.utilPromisify,
    dynBuiltinClass: features.dynBuiltinClass,
    dynBuiltinStream: features.dynBuiltinStream,
    parseArgs: features.parseArgs,
    stream: features.stream,
    net: features.net,
    http: features.http,
    http2: features.http2,
    dgram: features.dgram,
    dnsPromises: features.dnsPromises,
    dnsResolve: features.dnsResolve,
    dgramDyn: features.dgramDyn,
    textCodecDyn: features.textCodecDyn,
    watch: features.watch,
    watchFile: features.watchFile,
    watchEvents: features.watchEvents,
    foreignFfi: features.foreignFfi,
    ...(features.workers ? { workers: true } : {}),
    ...(features.youngNursery ? { youngNursery: true } : {}),
    nodeTest: features.nodeTest,
    tls: features.tls,
    tlsCa: features.tlsCa,
    cipher: features.cipher,
    ecdh: features.ecdh,
    dh: features.dh,
    argon2: features.argon2 || features.webcrypto,
    mlkem: features.mlkem,
    pki: features.pki,
    ed25519: features.ed25519,
    x509: features.x509,
    webcrypto: features.webcrypto,
    perfLoop: features.perfLoop,
    ...(features.proxy ? { proxy: true } : {}),
    ...(features.urlPattern ? { urlPattern: true } : {}),
    ...(features.webSocket ? { webSocket: true } : {}),
    ...(onArtifactReady === undefined ? {} : { onArtifactReady }),
    ...(ffi === null
      ? {}
      : {
          linkInputs: ffi.libraries,
          systemLibraries: ffi.systemLibraries,
          frameworks: ffi.frameworks,
        }),
  }).finally(() => {
    if (partitionDirectory === null) return;
    try {
      rmSync(partitionDirectory, { recursive: true, force: true });
    } catch {
      // The artifact is written; a leftover private directory must not fail a
      // build whose result is already decided.
    }
  });
  if (intlPack !== null) await installRuntimeDataFiles(intlPack, outPath);
}

interface NativeProgramObject {
  linkPath: string;
  /** Further partition objects linked after linkPath. */
  partitionPaths: string[];
  /** The partitions the helper compiled (nativeBuildPartitions). Absent when
   * the link took one object the helper did not compile from partitions. */
  partitions?: number;
  artifactPath: string;
  dependencies: NativeArtifactDependency[];
  profileMatch?: NativeProfileMatch;
}

async function emitNativeProgramObject(
  entryPath: string,
  opts: CompileRequestOptions,
  llvm: LlvmInput,
  profile: NativeProfileOptions | undefined,
): Promise<NativeProgramObject> {
  const stem = basename(entryPath).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
  const artifactPath = join(opts.outDir, `${stem}.helper.o`);
  // compileExecutableNative recognizes object inputs by suffix. The random
  // private name isolates concurrent builds; retain .o so the driver links
  // it rather than attempting to compile it as source.
  const linkPath = `${privateSiblingPath(artifactPath, "native-program-object")}.o`;
  // The validated program-object artifact is a single object by contract.
  const target = nativeCodegenTarget();
  const single = opts.nativeProgramObject === true || target === null;
  const partitions = nativeBuildPartitions(llvmInputBytes(llvm), {
    singleObject: single,
    cpuDispatch: opts.cpuDispatch === true,
    unoptimized: opts.optimization === "dev",
  });
  try {
    const artifact = await emitNativeArtifact({
      outputPath: linkPath,
      llvm,
      outputKind: "obj",
      sourcePath: entryPath,
      optimization: nativeProgramOptimizationLevel(opts.optimization),
      dispatchOpt: generatedDispatchOptFor(opts.optimization),
      ...(opts.sanitize === undefined ? {} : { sanitize: opts.sanitize }),
      partitions,
      ...(profile === undefined ? {} : { profile }),
    });
    // A divided module's count depends on the host's thread count, which chose
    // it, so the executable cache entry records the count a later build
    // compares again (executable/executable-cache.ts).
    return {
      linkPath,
      partitionPaths: artifact.outputPaths.slice(1),
      ...(single ? {} : { partitions }),
      artifactPath,
      dependencies: artifact.dependencies,
      ...(artifact.profileMatch === undefined ? {} : { profileMatch: artifact.profileMatch }),
    };
  } catch (error) {
    await removeNativeProgramObject(linkPath, nativePartitionPaths(linkPath, partitions));
    throw error;
  }
}

async function removeNativeProgramObject(
  linkPath: string,
  partitionPaths: readonly string[],
): Promise<void> {
  await Promise.all(
    [linkPath, ...partitionPaths].map((path) => rm(path, { force: true }).catch(() => undefined)),
  );
}

/** The request's profile. An indexed profile and the block-count file beside
 * it are read here so every cache keys their bytes. */
async function readNativeProfile(
  opts: CompileRequestOptions,
): Promise<NativeProfileOptions | undefined> {
  const generate = opts.profileGenerate;
  if (opts.profileUse === undefined) return generate === undefined ? undefined : { generate };
  const path = resolve(opts.profileUse);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    throw new Error(
      `cannot read --profile-use file ${path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const blocksPath = profileBlocksPath(path);
  const blockBytes = existsSync(blocksPath) ? await readFile(blocksPath) : null;
  const use = {
    path,
    digest: createHash("sha256").update(bytes).digest("hex"),
    contextSensitive: profileHasContextCounts(bytes),
    ...(blockBytes === null
      ? {}
      : {
          blocks: {
            path: blocksPath,
            digest: createHash("sha256").update(blockBytes).digest("hex"),
          },
        }),
  };
  const recordBlocks = recordProfileBlocksPath(process.env);
  return {
    ...(generate === undefined ? {} : { generate }),
    use,
    ...(recordBlocks === undefined ? {} : { recordBlocks: resolve(recordBlocks) }),
  };
}

/** The start-up symbols the module a build links carries (function-layout.ts).
 * A layout without a start-up tier has none, and then the module text need not
 * be read at all. */
async function startupSymbolsOfModule(
  opts: CompileRequestOptions,
  path: string,
): Promise<string[]> {
  if (!hasStartupTier((await readFunctionLayout(opts)).functionLayout)) return [];
  const parts = await readTextParts(path);
  return [...startupSymbolsOf(parts), ...startupCalleesOf(parts)];
}

/** The wasmSimd emitter option: `false` only when `--no-wasm-simd` asked for
 * a WASI module without SIMD128. Every other build leaves it unset, which
 * emits the default `+simd128` feature. */
function wasmSimdField(buildPlatform: string, wasmSimd: boolean | undefined): { wasmSimd?: false } {
  return buildPlatform === "wasi" && wasmSimd === false ? { wasmSimd: false } : {};
}

/** The program functions a `--cpu-dispatch` build's profile names, when the
 * build uses one: emission copies only these, with the functions whose loop
 * x86-64-v3 widens. The profile names a function of a source file
 * `<file>;<name>`, and a profile collected before the build stopped copying
 * while recording names its copies `<name>.base`/`<name>.v3`, so both are
 * dropped here. Undefined without a profile, or when the helper cannot
 * report its functions. */
async function cpuCopyFunctions(
  opts: CompileRequestOptions,
): Promise<ReadonlySet<string> | undefined> {
  if (opts.cpuDispatch !== true || opts.profileUse === undefined) return undefined;
  const names = await readProfileFunctionNames(resolve(opts.profileUse));
  if (names === null) return undefined;
  const functions = new Set<string>();
  for (const name of names) {
    const local = name.slice(name.lastIndexOf(";") + 1).replace(/\.(?:base|v3)$/, "");
    if (local !== "") functions.add(local);
  }
  // A profile the helper read but that names no function of the program
  // leaves the build its own rule rather than copying nothing.
  return functions.size === 0 ? undefined : functions;
}

/** The digest of the request's function layout file, which keys the
 * executable cache: the layout changes the code's order, not its frontend
 * input. */
async function functionLayoutKey(opts: CompileRequestOptions): Promise<string | undefined> {
  if (opts.functionLayout === undefined) return undefined;
  const path = resolve(opts.functionLayout);
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (err) {
    throw new Error(
      `cannot read function layout ${path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return createHash("sha256").update(bytes).digest("hex");
}

/** The request's function layout. */
async function readFunctionLayout(
  opts: CompileRequestOptions,
): Promise<{ functionLayout?: FunctionLayout }> {
  if (opts.functionLayout === undefined) return {};
  const path = resolve(opts.functionLayout);
  const bytes = await readFile(path);
  return {
    functionLayout: parseFunctionLayout(
      (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"),
    ),
  };
}

/** The LLVM triple an emission names in its module header: the target spec's,
 * or the requested SCRIPTC_TARGET when this host has no spec for it. */
function emissionTriple(): string {
  return nativeCodegenTarget()?.llvmTriple ?? process.env["SCRIPTC_TARGET"] ?? "";
}

/** The data layout an emission names: its target spec's, or the layout of the
 * requested triple (targets.ts dataLayoutForTriple). */
function emissionTargetLayout(): string | undefined {
  return nativeCodegenTarget()?.dataLayout ?? dataLayoutForTriple(emissionTriple());
}

function usesPrecompiledRuntimePack(opts: CompileRequestOptions, backend: "llvm"): boolean {
  if (backend !== "llvm" || opts.sanitize === true) return false;
  return nativeCodegenTarget() !== null;
}

function runtimePackDiagnostic(error: RuntimePackError, entryPath: string): ScrDiagnostic {
  return nativeCodegenDiag(
    error.code === "unsupported" ? "SC3002" : "SC3003",
    error.message,
    entryPath,
    error.hint,
  );
}

/** The unit store of a Node-hosted build (unit-reuse.ts), keyed by the
 * compiler, the entry, the options that reach lowering and the target
 * platform. */
async function nodeUnitStore(
  entryPath: string,
  opts: CompileRequestOptions,
  ffi: FfiProfile | null,
  buildPlatform: string,
): Promise<UnitStore | null> {
  if (!unitReuseEnabled() || provenanceSources() !== null) return null;
  const root = await prepareBuildCacheRoot(buildCacheRoot());
  if (root === null) return null;
  const directory = join(root, "units-v1");
  // The early cache computed this build's compiler identity already, and the
  // process keeps it: the unit store's key gets it without a second scan of
  // the compiler's files.
  const implementation = await compilerImplementationIdentity();
  const key = createHash("sha256")
    .update(
      JSON.stringify({
        schema: 1,
        entry: resolve(entryPath),
        options: loweringOptions(opts),
        ffi,
        platform: buildPlatform,
        compiler: implementation.digest,
      }),
    )
    .digest("hex");
  return directoryUnitStore(directory, key);
}

/** The paths an executable build writes, which the frontend's probes do not
 * observe (as the executable cache's exclusions name them). */
function loweredBuildOutputs(entryPath: string, opts: CompileRequestOptions): string[] {
  const stem = basename(entryPath).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
  return [
    opts.outPath,
    `${opts.outPath}.dSYM`,
    join(opts.outDir, `${stem}.ll`),
    join(opts.outDir, `${stem}.ir.json`),
  ];
}

interface PreparedExecutable {
  llvmSource: LlvmInput;
  /** The kept LLVM text beside the executable, installed when the build ends. */
  llvmPath: string;
  /** This build's private copy of the LLVM text (BuildSources). */
  llvmSourcePath: string;
  irPath: string | undefined;
  irSourcePath: string | undefined;
  nativeFeatures: EarlyExecutableNativeFeatures;
  programSplit: ReturnType<typeof splitLlvmProgram>;
  sourceTexts: Map<string, string>;
  /** What this build's frontend pass lowered (see CompileWarnings.stats). */
  stats: LowerStats;
  /** The Node islands the build ran, reported with its result (a runner
   * reads them to tell an island result from a native one). */
  islands?: { packages: string[]; modules: string[] };
}

/** Finish frontend work in a separate scope so the AST, checker caches and
 * typed IR can be reclaimed before the native optimizer needs its heap. */
async function prepareExecutableInput(
  entryPath: string,
  opts: CompileRequestOptions,
  ffi: FfiProfile | null,
  buildPlatform: string,
  timing: CompilationTiming,
  warningSink?: CompileWarningSink,
): Promise<PreparedExecutable | CompileRequestResult> {
  const outputKind = opts.outputKind ?? "exe";
  // The frontend loads of one build — the island decision's reload and every
  // retry round's load — share one services scope, so each load after the
  // first rebinds the checker the previous one leaves idle instead of
  // starting a cold one. The scope ends with the last load: LLVM emission and
  // native code generation run after it, and no idle checker process holds
  // its heap through them.
  const unitStore =
    opts.fromLowered === undefined && opts.fromModule === undefined
      ? await nodeUnitStore(entryPath, opts, ffi, buildPlatform)
      : null;
  const frontend = (): PreparedExecutableModule | CompileFailure => {
    const services = beginCompileServices();
    try {
      return prepareExecutableModule(
        entryPath,
        opts,
        ffi,
        buildPlatform,
        nodeFrontend,
        timing,
        new Map(),
        true,
        unitStore,
      );
    } finally {
      endCompileServices(services);
    }
  };
  // A lowered program (executable/lowered.ts) is written from, or read in
  // place of, what the frontend prepares. Its compiler is what the
  // executable cache keys a build of the compiler by: the package's content,
  // the checker and the Node release that runs them.
  const compilerIdentity = usesLoweredProgram(opts)
    ? createHash("sha256")
        .update(
          JSON.stringify({
            implementation: (
              await compilerImplementationIdentity(false, undefined, {
                ignoreInstalledPackages: true,
              })
            ).digest,
            node: process.version,
            ...checkerContentField(),
          }),
        )
        .digest("hex")
    : "";
  const prepared =
    opts.fromModule === undefined
      ? prepareLoweredProgram(
          entryPath,
          opts,
          buildPlatform,
          timing,
          {
            compiler: () => compilerIdentity,
            outputs: loweredBuildOutputs(entryPath, opts),
          },
          frontend,
        )
      : {
          ok: true as const,
          mod: opts.fromModule.module,
          sourceTexts: new Map(opts.fromModule.sourceTexts ?? []),
          stats: { statementsTotal: 0, statementsFailed: 0, functionsSkipped: 0 },
          warnings: [],
        };
  if (!prepared.ok) return prepared;
  if (prepared.unitObservation !== undefined)
    await finishObservedUnits(prepared.unitObservation, opts, ffi, buildPlatform);
  const { mod, sourceTexts } = prepared;
  // The island steps (executable/islands.ts): the libnode record, the
  // deferral probe and the module tree.
  const islands = finishNodeIslands(mod, entryPath, {
    outputKind,
    outPath: opts.outPath,
    libnode: opts.libnode,
    target: () => libnodeTarget(process.env),
    ...(prepared.nodeIslandUse !== undefined ? { nodeIslandUse: prepared.nodeIslandUse } : {}),
  });
  if (!islands.ok) return { ok: false, diagnostics: [islands.diagnostic], sourceTexts };
  const nodeIslandModuleData = islands.moduleData;
  if (warningSink !== undefined && prepared.warnings.length > 0) {
    warningSink.warnings = prepared.warnings;
    warningSink.sourceTexts = sourceTexts;
  }
  if (warningSink !== undefined) warningSink.stats = prepared.stats;
  if (warningSink !== undefined && prepared.islands !== undefined)
    warningSink.islands = prepared.islands;

  const stem = basename(entryPath).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
  const defaultSourcePaths = {
    ir: join(opts.outDir, `${stem}.ir.json`),
    llvm: join(opts.outDir, `${stem}.ll`),
  } as const;
  const debugOptions = carriesDebugSources(opts.optimization, opts.strip)
    ? {
        debugSources: sourceTexts,
        debugInfo: (opts.debugInfo === "full" ? "full" : "line-tables") as "full" | "line-tables",
      }
    : {};
  // An executable, and a program object that carries its link information,
  // link what their features name (executableNativeFeatures sets
  // conversionTrace for the same builds). LLVM text, assembly and a bare
  // object are linked by whoever takes them.
  const traceOptions =
    "debugSources" in debugOptions &&
    (outputKind === "exe" || (outputKind === "obj" && opts.nativeLinkInfo === true))
      ? { conversionTrace: true }
      : {};

  if (outputKind === "ir") {
    await mkdir(dirname(opts.outPath), { recursive: true });
    await writeTextParts(opts.outPath, serializeModuleParts(mod, compilerOwnedFileRoots()));
    return { ok: true, artifact: { kind: "ir", path: opts.outPath } };
  }

  if (outputKind === "llvm" || outputKind === "asm" || outputKind === "obj") {
    let llvm: string | readonly TextPart[];
    try {
      llvm = emitLlvmModuleSource(mod, {
        targetTriple: emissionTriple(),
        dataLayout: emissionTargetLayout(),
        profileGuided: opts.profileUse !== undefined,
        ...debugOptions,
        positionSources: sourceTexts,
        ...(opts.fromLowered === undefined ? {} : { positionSourceLoader: sourceTextLoader() }),
        ...(opts.verifyCheckedFacts === true || opts.sanitize === true
          ? { verifyCheckedFacts: true }
          : {}),
        ...traceOptions,
        ...(await readFunctionLayout(opts)),
        pointerBits: buildPlatform === "wasi" ? 32 : 64,
        wasi: buildPlatform === "wasi",
        runtimeAbiMarker: outputKind === "obj",
        // Textual output shows the code an executable gets; objects keep
        // the pending flag, since their link may not add an unwinder.
        unwindAbi:
          (buildPlatform === "linux" || buildPlatform === "darwin") && outputKind !== "obj",
        startupSection: buildPlatform === "linux",
        timing,
        ...(opts.exceptions === "rare" ? { rareExceptions: true } : {}),
        objectAudit: opts.sanitize === true,
        sanitizeAttributes: opts.sanitize === true,
        lowRegion: lowRegionTarget(buildPlatform, opts.sanitize === true),
        ...(opts.sanitize === true ? { wasmBoundsChecks: true } : {}),
        ...inlineRcOption(opts.optimization, opts.sanitize === true),
        ...(nodeIslandModuleData === undefined ? {} : { nodeIslandModuleData }),
        ...targetCpuField(opts.targetCpu),
        ...wasmSimdField(buildPlatform, opts.wasmSimd),
      });
    } catch (err) {
      if (!(err instanceof LlvmUnsupportedError)) throw err;
      return { ok: false, diagnostics: llvmRefusalDiags(err, entryPath), sourceTexts };
    }
    timing("llvm-emit");
    if (outputKind === "llvm") {
      await mkdir(dirname(opts.outPath), { recursive: true });
      await writeTextParts(opts.outPath, llvm);
      timing("llvm-write");
    } else {
      try {
        await emitNativeArtifact({
          outputPath: opts.outPath,
          llvm,
          outputKind,
          sourcePath: entryPath,
          optimization: nativeProgramOptimizationLevel(opts.optimization),
          dispatchOpt: generatedDispatchOptFor(opts.optimization),
          ...(opts.sanitize === undefined ? {} : { sanitize: opts.sanitize }),
        });
      } catch (err) {
        if (!(err instanceof NativeCodegenError)) throw err;
        // The helper reports the emitted IR it rejected. When its message
        // quotes a slot, name the construct whose lowering wrote it instead
        // of pointing at the entry (1:1).
        const diag = nativeCodegenDiag(err.diagnosticCode, err.message, entryPath);
        const loc = invalidIrSourceLoc(mod, err.message);
        return {
          ok: false,
          diagnostics: [loc === null ? diag : { ...diag, loc }],
          sourceTexts,
        };
      }
    }
    if (outputKind === "obj" && opts.nativeLinkInfo === true) {
      const target = nativeCodegenTarget();
      if (target === null) {
        throw new InternalCompilerError("native object emitted without a native target");
      }
      return {
        ok: true,
        artifact: {
          kind: "obj",
          path: opts.outPath,
          nativeLinkInfo: await createNativeLinkInfo({
            programObject: opts.outPath,
            target,
            features: executableNativeFeatures(
              mod,
              "llvm",
              opts.optimization ?? "release",
              opts.largePages === true,
              opts.strip === true,
            ),
            ffi,
            optimization: opts.optimization ?? "release",
          }),
        },
      };
    }
    return { ok: true, artifact: { kind: outputKind, path: opts.outPath } };
  }

  await mkdir(opts.outDir, { recursive: true });
  const llvmPath = defaultSourcePaths.llvm;
  // The extension keeps clang reading the copy as LLVM IR rather than as a linker input.
  const llvmSourcePath = `${privateSiblingPath(llvmPath, "llvm")}.ll`;
  const backend = "llvm" as const;
  const useRuntimePack =
    opts.nativeProgramObject === true || usesPrecompiledRuntimePack(opts, backend);
  const cpuCopyFunctionNames = await cpuCopyFunctions(opts);
  // The emitter computes the module's runtime features for its own emission;
  // the link features below reuse them instead of walking every function
  // again.
  const emitted: { runtimeFeatures?: RuntimeFeatures } = {};
  let llvmSource: LlvmInput;
  try {
    llvmSource = emitLlvmModuleSource(mod, {
      targetTriple: emissionTriple(),
      dataLayout: emissionTargetLayout(),
      profileGuided: opts.profileUse !== undefined,
      ...debugOptions,
      positionSources: sourceTexts,
      ...(opts.fromLowered === undefined ? {} : { positionSourceLoader: sourceTextLoader() }),
      ...(opts.verifyCheckedFacts === true || opts.sanitize === true
        ? { verifyCheckedFacts: true }
        : {}),
      ...traceOptions,
      ...(await readFunctionLayout(opts)),
      pointerBits: buildPlatform === "wasi" ? 32 : 64,
      wasi: buildPlatform === "wasi",
      runtimeAbiMarker: useRuntimePack,
      unwindAbi: buildPlatform === "linux" || buildPlatform === "darwin",
      startupSection: buildPlatform === "linux",
      objectAudit: opts.sanitize === true,
      sanitizeAttributes: opts.sanitize === true,
      lowRegion: lowRegionTarget(buildPlatform, opts.sanitize === true),
      timing,
      ...(opts.sanitize === true ? { wasmBoundsChecks: true } : {}),
      ...inlineRcOption(opts.optimization, opts.sanitize === true),
      ...(opts.detachedExit === true ? { detachedExit: true } : {}),
      ...(opts.stdoutBuffering === true ? { stdoutBuffering: true } : {}),
      ...(nodeIslandModuleData === undefined ? {} : { nodeIslandModuleData }),
      ...(opts.exceptions === "rare" ? { rareExceptions: true } : {}),
      ...targetCpuField(opts.targetCpu),
      ...(opts.cpuDispatch === true ? { cpuDispatch: true } : {}),
      ...wasmSimdField(buildPlatform, opts.wasmSimd),
      ...(opts.profileGenerate === undefined ? {} : { profileGenerate: true }),
      ...(cpuCopyFunctionNames === undefined ? {} : { cpuCopyFunctions: cpuCopyFunctionNames }),
      runtimeFeaturesOut: emitted,
    });
  } catch (err) {
    if (!(err instanceof LlvmUnsupportedError)) throw err;
    return { ok: false, diagnostics: llvmRefusalDiags(err, entryPath), sourceTexts };
  }
  timing("llvm-emit");
  const llvmBytes = llvmInputBytes(llvmSource);
  await writeLlvmSource(llvmSourcePath, llvmSource);
  timing("llvm-write");
  // Code generation reads the file, and a program's text can be hundreds of
  // megabytes: hand the file on and drop the heap it took before the helper
  // and the compiler need theirs.
  llvmSource = { file: llvmSourcePath, bytes: llvmBytes };
  let irPath: string | undefined;
  let irSourcePath: string | undefined;
  if (opts.emitIr) {
    irPath = defaultSourcePaths.ir;
    irSourcePath = privateSiblingPath(irPath, "ir");
    await writeTextParts(irSourcePath, serializeModuleParts(mod, compilerOwnedFileRoots()));
  }

  const nativeFeatures = executableNativeFeatures(
    mod,
    backend,
    opts.optimization ?? "release",
    opts.largePages === true,
    opts.strip === true,
    emitted.runtimeFeatures,
  );
  timing("link-features");
  // A development build's shards are computed from the written file when the
  // link runs (compileExecutableNative): splitting here would hold the whole
  // text past emission.
  timing("llvm-split");
  return {
    llvmSource,
    llvmPath,
    llvmSourcePath,
    irPath,
    irSourcePath,
    nativeFeatures,
    programSplit: null,
    sourceTexts,
    stats: prepared.stats,
    ...(prepared.islands === undefined ? {} : { islands: prepared.islands }),
  };
}

/**
 * The kept LLVM text (`<entry stem>.ll`) and IR (`<entry stem>.ir.json`) sit beside the executable,
 * so programs whose entries share a name and are built into one output directory share them. Each
 * build therefore writes, compiles and caches private copies (privateSiblingPath) and moves them to
 * the shared names only when it is done (rename replaces a file in one step): a concurrent build of
 * another program cannot replace the text a build compiles or the translation unit it caches.
 * Builds that compile with the C driver install them before the native build instead
 * (stageDriverBuildSources).
 */
interface BuildSources {
  llvmPath: string;
  llvmSourcePath: string;
  irPath?: string | undefined;
  irSourcePath?: string | undefined;
  /** The shared name already holds the private copy's bytes (a cache hit's restored files): it is
   * left as it is, with its time stamps. */
  llvmPathCurrent?: boolean | undefined;
  irPathCurrent?: boolean | undefined;
}

/** Moves a build's private copies to the shared names, or drops them when that fails. */
async function installBuildSources(sources: BuildSources): Promise<void> {
  const install = async (
    source: string | undefined,
    destination: string | undefined,
    current: boolean | undefined,
  ) => {
    if (source === undefined || destination === undefined || source === destination) return;
    if (current === true) await rm(source, { force: true });
    else await rename(source, destination).catch(() => rm(source, { force: true }));
  };
  await Promise.all([
    install(sources.llvmSourcePath, sources.llvmPath, sources.llvmPathCurrent),
    install(sources.irSourcePath, sources.irPath, sources.irPathCurrent),
  ]);
}

/**
 * A build that compiles the LLVM text with the C driver (no precompiled runtime pack) records the
 * output directory in its native cache proofs, so that directory has to be in its final state before
 * the native build starts. The build therefore installs the shared names first and compiles and
 * caches copies in a private directory outside the output directory. Returns that directory and the
 * copies.
 */
async function stageDriverBuildSources(
  sources: BuildSources,
): Promise<{ dir: string; sources: BuildSources }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-program-"));
  const llvmSourcePath = join(dir, basename(sources.llvmPath));
  const irSourcePath =
    sources.irPath === undefined || sources.irSourcePath === undefined
      ? undefined
      : join(dir, basename(sources.irPath));
  try {
    await Promise.all([
      copyFile(sources.llvmSourcePath, llvmSourcePath),
      irSourcePath === undefined || sources.irSourcePath === undefined
        ? undefined
        : copyFile(sources.irSourcePath, irSourcePath),
    ]);
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
  await installBuildSources(sources);
  return {
    dir,
    sources: { llvmPath: sources.llvmPath, llvmSourcePath, irPath: sources.irPath, irSourcePath },
  };
}

/**
 * The child process that prepares an executable build's input: frontend, lowering and LLVM emission
 * (`runFrontendProcess`). Node's heap keeps the pages a build's frontend used for the life of the
 * process, so running them in a process of their own leaves the native helper the memory they took.
 */
/** The shape overlay's memo directory for the current executable build
 * (frontend/shape-inference/memo.ts): per compiler, in the build cache. */
let shapeOverlayMemo: string | null = null;

function shapeOverlayMemoDir(cacheRoot: string | null, implementation: string): string | null {
  return cacheRoot === null
    ? null
    : join(cacheRoot, "shape-overlay-v1", implementation.slice(0, 24));
}

const frontendProcessEntry = fileURLToPath(new URL("./frontend-process.js", import.meta.url));

/**
 * Whether `prepareExecutableInputInChild` may prepare this build: executables, when the compiler
 * runs from its built files. The frontend, lowering and emission hold the program's text and
 * typed IR, and the process exits when it has written the LLVM file, so code generation never
 * shares a heap with them. SCRIPTC_FRONTEND_PROCESS=0 keeps the frontend in-process.
 *
 * compileTracked starts the process only when no earlier build of the same invocation emitted its
 * native program object (`hasEarlyExecutableNativeBuild`). A rebuild finds most native partitions
 * in the helper's cache, so its memory peaks in the frontend, and the parent process would add to
 * that peak.
 */
function preparesInChildProcess(opts: CompileRequestOptions): boolean {
  return (
    process.env["SCRIPTC_FRONTEND_PROCESS"] !== "0" &&
    (opts.outputKind ?? "exe") === "exe" &&
    opts.fromModule === undefined &&
    existsSync(frontendProcessEntry)
  );
}

/**
 * The frontend process (frontend-process.ts) of one compile. `start` launches it; it then waits on
 * its stdin for the paths of a request and its result (`run`), and exits once its stdin closes
 * without them (`release`).
 */
class FrontendProcess {
  private child: ChildProcess | undefined;
  private exited: Promise<number | null> | undefined;
  private sent = false;

  /** Whether `start` launched the process. */
  get started(): boolean {
    return this.child !== undefined;
  }

  start(): void {
    if (this.child !== undefined) return;
    const execArgv = frontendProcessExecArgv(process.execArgv);
    const child = spawn(process.execPath, [...execArgv, frontendProcessEntry], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    this.exited = new Promise<number | null>((resolveExit) => {
      child.on("error", () => resolveExit(null));
      child.on("exit", (code) => resolveExit(code));
    });
    // A failed start surfaces as a failed run; the build then prepares its input in-process.
    child.stdin!.on("error", () => undefined);
    this.child = child;
  }

  /** Sends the request at `requestPath`; resolves with the process's exit code. */
  run(requestPath: string, resultPath: string): Promise<number | null> {
    if (this.child === undefined || this.exited === undefined || this.sent)
      return Promise.resolve(null);
    this.sent = true;
    this.child.stdin!.end(`${requestPath}\n${resultPath}\n`);
    return this.exited;
  }

  /** Lets the process exit if no request was sent. */
  release(): void {
    if (this.child === undefined || this.sent) return;
    this.sent = true;
    this.child.stdin!.end();
    // The build is done with it: this process need not wait for it to exit.
    this.child.unref();
    (this.child.stdin as { unref?: () => void }).unref?.();
  }
}

interface FrontendProcessRequest {
  entryPath: string;
  opts: CompileRequestOptions;
  buildPlatform: string;
  /** The compile's SCRIPTC_TIMING clock, which the frontend process's phases continue. */
  timing: TimingClock;
  /** The compile's --provenance-sources mappings, which the frontend process installs. */
  provenance: ProvenanceSources | null;
  /** The shape overlay's memo directory (shapeOverlayMemoDir). */
  shapeOverlayMemo: string | null;
}

/** What the frontend process sends back. A thrown error comes back as `failed`. */
type FrontendProcessResult =
  | {
      kind: "prepared";
      llvmPath: string;
      /** The build's private copy of the LLVM text (BuildSources), which the native helper reads. */
      nativeInputPath: string;
      llvmBytes: number;
      irPath: string | undefined;
      irSourcePath: string | undefined;
      nativeFeatures: EarlyExecutableNativeFeatures;
      sourceTexts: [string, string][];
      warnings: ScrDiagnostic[];
      islands?: { packages: string[]; modules: string[] };
      /** The frontend pass's lowering coverage (CompileWarnings.stats). */
      stats: LowerStats;
      frontend: FrontendInputSnapshot;
    }
  | {
      kind: "diagnostics";
      diagnostics: ScrDiagnostic[];
      sourceTexts: [string, string][];
      warnings: ScrDiagnostic[];
      frontend: FrontendInputSnapshot;
    }
  | { kind: "failed" };

/**
 * `prepareExecutableInput` in the frontend process, with the LLVM text passed on as its file. The
 * process's frontend inputs join `frontendInputs` and its warnings `warningSink`. If it fails, the
 * input is prepared here, so the build reports the same errors.
 */
async function prepareExecutableInputInChild(
  frontendProcess: FrontendProcess,
  entryPath: string,
  opts: CompileRequestOptions,
  ffi: FfiProfile | null,
  buildPlatform: string,
  timing: CompilationTiming,
  timingClock: TimingClock,
  frontendInputs: FrontendInputTracker,
  warningSink?: CompileWarningSink,
): Promise<PreparedExecutable | CompileRequestResult> {
  await mkdir(opts.outDir, { recursive: true });
  const requestPath = privateSiblingPath(join(opts.outDir, "frontend-request.json"), "frontend");
  const resultPath = privateSiblingPath(join(opts.outDir, "frontend-result.json"), "frontend");
  let result: FrontendProcessResult = { kind: "failed" };
  try {
    const request: FrontendProcessRequest = {
      entryPath,
      opts,
      buildPlatform,
      timing: timingClock,
      provenance: provenanceSources(),
      shapeOverlayMemo,
    };
    await writeFile(requestPath, JSON.stringify(request), { mode: 0o600 });
    const exitCode = await frontendProcess.run(requestPath, resultPath);
    if (exitCode === 0)
      result = JSON.parse(await readFile(resultPath, "utf8")) as FrontendProcessResult;
  } catch {
    result = { kind: "failed" };
  } finally {
    await rm(requestPath, { force: true });
    await rm(resultPath, { force: true });
  }
  if (result.kind === "failed")
    return prepareExecutableInput(entryPath, opts, ffi, buildPlatform, timing, warningSink);
  timing("frontend-process");
  for (const probe of result.frontend.probes) frontendInputs.record(probe);
  if (!result.frontend.stable) frontendInputs.markUnstable(result.frontend.unstable);
  const sourceTexts = new Map(result.sourceTexts);
  if (warningSink !== undefined && result.warnings.length > 0) {
    warningSink.warnings = result.warnings;
    warningSink.sourceTexts = sourceTexts;
  }
  if (warningSink !== undefined && result.kind === "prepared" && result.islands !== undefined)
    warningSink.islands = result.islands;
  if (warningSink !== undefined && result.kind === "prepared") warningSink.stats = result.stats;
  if (result.kind === "diagnostics")
    return { ok: false, diagnostics: result.diagnostics, sourceTexts };
  return {
    llvmSource: {
      file: result.nativeInputPath,
      bytes: result.llvmBytes,
    },
    llvmPath: result.llvmPath,
    llvmSourcePath: result.nativeInputPath,
    irPath: result.irPath,
    irSourcePath: result.irSourcePath,
    nativeFeatures: result.nativeFeatures,
    programSplit: null,
    sourceTexts,
    stats: result.stats,
    ...(result.islands === undefined ? {} : { islands: result.islands }),
  };
}

/**
 * The frontend process (frontend-process.ts): prepares the executable input of the request at
 * `requestPath` as `compileTracked` would in-process, and writes what it prepared, without the LLVM
 * text, to `resultPath`.
 */
/** Has the build reuse the diagnostics of the declaration files scriptc
 * supplies (lib-diagnostics.ts) through the build cache at `root`, when the
 * build uses one (executables; source outputs create no cache) and the
 * checker is tsc-ts. */
function configureLibDiagnostics(root: string | null): void {
  let checker: string | undefined;
  try {
    checker = root === null ? undefined : checkerCacheIdentity();
  } catch {
    // A missing checker fails where the build starts it.
    checker = undefined;
  }
  setLibDiagnosticsStore(
    root === null || checker === undefined
      ? null
      : fileVerdictStore(join(root, "lib-diagnostics-v1")),
    checker ?? "",
  );
}

export async function runFrontendProcess(requestPath: string, resultPath: string): Promise<void> {
  const request = JSON.parse(await readFile(requestPath, "utf8")) as FrontendProcessRequest;
  // The process started before the build's options were known.
  if (request.opts.shapeOverlay !== undefined)
    process.env["SCRIPTC_SHAPE_OVERLAY"] = request.opts.shapeOverlay ? "1" : "0";
  clearCompileSessionCaches();
  setProvenanceSources(request.provenance);
  shapeOverlayMemo = request.shapeOverlayMemo;
  setShapeOverlayMemoDir(request.shapeOverlayMemo);
  // The compile that started this process prepared the cache root.
  configureLibDiagnostics(
    (request.opts.outputKind ?? "exe") === "exe" && provenanceSources() === null
      ? await prepareBuildCacheRoot(buildCacheRoot())
      : null,
  );
  const frontendInputs = new FrontendInputTracker();
  const warnings: CompileWarningSink = { warnings: [], sourceTexts: null };
  let result: FrontendProcessResult = { kind: "failed" };
  try {
    let ffi: FfiProfile | null = null;
    if (request.opts.ffiProfilePath !== undefined) {
      const loaded = loadFfiProfile(resolve(request.opts.ffiProfilePath));
      if (!loaded.ok) throw new InternalCompilerError("the FFI profile could not be reloaded");
      ffi = loaded.profile;
    }
    const prepared = await frontendInputs.run(() =>
      prepareExecutableInput(
        request.entryPath,
        request.opts,
        ffi,
        request.buildPlatform,
        compilationTiming(request.timing),
        warnings,
      ),
    );
    const frontend = frontendInputs.snapshot();
    if (!("ok" in prepared)) {
      // The preparation wrote the text to the build's private file and hands
      // the file on (BuildSources); the result names it.
      result = {
        kind: "prepared",
        llvmPath: prepared.llvmPath,
        nativeInputPath: prepared.llvmSourcePath,
        llvmBytes: llvmInputBytes(prepared.llvmSource),
        irPath: prepared.irPath,
        irSourcePath: prepared.irSourcePath,
        nativeFeatures: prepared.nativeFeatures,
        sourceTexts: [...prepared.sourceTexts],
        warnings: warnings.warnings,
        ...(prepared.islands === undefined ? {} : { islands: prepared.islands }),
        stats: prepared.stats,
        frontend,
      };
    } else if (!prepared.ok) {
      result = {
        kind: "diagnostics",
        diagnostics: prepared.diagnostics,
        sourceTexts: [...prepared.sourceTexts],
        warnings: warnings.warnings,
        frontend,
      };
    }
  } catch {
    result = { kind: "failed" };
  } finally {
    setLibDiagnosticsStore(null);
  }
  await writeFile(resultPath, JSON.stringify(result), { mode: 0o600 });
}

async function compileTracked(
  entryPath: string,
  opts: CompileRequestOptions,
  frontendInputs: FrontendInputTracker,
  warningSink?: CompileWarningSink,
  frontendProcess?: FrontendProcess,
): Promise<CompileRequestResult> {
  const timing = compilationTiming();
  const timingStart = Date.now();
  entryPath = resolve(entryPath);
  shapeOverlayMemo = null;
  setShapeOverlayMemoDir(null);
  const outputKind = opts.outputKind ?? "exe";
  if (
    (opts.backend !== undefined && opts.backend !== "llvm") ||
    !["ir", "llvm", "asm", "obj", "exe"].includes(outputKind)
  ) {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "LLVM is the only backend; supported outputs are ir, llvm, asm, obj, and exe",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.windowsSubsystem !== undefined && outputKind !== "exe") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "--windows-subsystem is only supported for executable output",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.strip === true && outputKind !== "exe") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag("SC3002", "--strip is only supported for executable output", entryPath),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.detachedExit === true && outputKind !== "exe") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "--detached-exit is only supported for executable output",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.stdoutBuffering === true && outputKind !== "exe") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "--stdout-buffering is only supported for executable output",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.largePages === true && outputKind !== "exe") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "--large-pages is only supported for executable output",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.cpuDispatch === true && outputKind !== "exe") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "--cpu-dispatch is only supported for executable output",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.nativeLinkInfo === true && outputKind !== "obj") {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "native link info is available only for object output",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  if (opts.nativeProgramObject === true && (outputKind !== "exe" || opts.backend !== "llvm")) {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag(
          "SC3002",
          "native program-object validation requires an executable build with backend explicitly set to llvm",
          entryPath,
        ),
      ],
      sourceTexts: new Map(),
    };
  }
  // Mobile triples are library-mode targets: the archive an embedding app
  // links is the artifact, and only the library-admissible runtime surface
  // is verified on those device classes. The executable lane refuses before
  // any frontend work — a pure env check, so the refusal needs no toolchain.
  if (outputKind === "exe") {
    const entryLoc: SrcLoc = { file: entryPath, start: 0, end: 0 };
    const mobileTarget = mobileLibraryTarget();
    if (mobileTarget !== null) {
      return {
        ok: false,
        diagnostics: [
          targetRefusalDiag(
            mobileTarget,
            "standalone executable builds — mobile targets produce library-mode static archives (scriptc build --lib --profile <profile.json>) for an embedding app to link",
            entryLoc,
          ),
        ],
        sourceTexts: new Map(),
      };
    }
    const rawTarget = process.env["SCRIPTC_TARGET"] ?? "";
    const mobileRefusal = mobileTargetRefusal(rawTarget);
    if (mobileRefusal !== null) {
      return {
        ok: false,
        diagnostics: [{ code: "SC3002", message: mobileRefusal, loc: entryLoc }],
        sourceTexts: new Map(),
      };
    }
  }
  if (outputKind === "exe" && opts.sanitize !== true) {
    const refusal = nativeCodegenTargetRefusal();
    if (refusal !== null)
      return {
        ok: false,
        diagnostics: [nativeCodegenDiag("SC3002", refusal, entryPath)],
        sourceTexts: new Map(),
      };
  }
  let ffi: FfiProfile | null = null;
  let ffiProfileBytes: Uint8Array | null = null;
  if (opts.ffiProfilePath !== undefined) {
    const ffiProfilePath = resolve(opts.ffiProfilePath);
    const loaded = loadFfiProfile(ffiProfilePath);
    if (!loaded.ok) {
      return { ok: false, diagnostics: loaded.diagnostics, sourceTexts: new Map() };
    }
    ffi = loaded.profile;
    ffiProfileBytes = loaded.profileBytes;
  }
  let buildPlatform: string;
  if (outputKind === "exe") {
    // Target semantics are needed before choosing the helper/runtime-pack
    // path. Do not make them contingent on the legacy C-driver resolver:
    // an LLVM-owned WASI build deliberately needs no SCRIPTC_CC.
    try {
      buildPlatform = sourceTargetPlatform();
    } catch (err) {
      return {
        ok: false,
        diagnostics: [
          {
            code: "SC3002",
            message: err instanceof Error ? err.message : String(err),
            loc: { file: entryPath, start: 0, end: 0 },
          },
        ],
        sourceTexts: new Map(),
      };
    }
  } else {
    try {
      buildPlatform = sourceTargetPlatform();
    } catch (err) {
      return {
        ok: false,
        diagnostics: [
          {
            code: "SC3002",
            message: err instanceof Error ? err.message : String(err),
            loc: { file: entryPath, start: 0, end: 0 },
          },
        ],
        sourceTexts: new Map(),
      };
    }
    if (outputKind === "asm" || outputKind === "obj") {
      const refusal = nativeCodegenTargetRefusal();
      if (refusal !== null) {
        return {
          ok: false,
          diagnostics: [nativeCodegenDiag("SC3002", refusal, entryPath)],
          sourceTexts: new Map(),
        };
      }
      if (opts.sanitize === true) {
        return {
          ok: false,
          diagnostics: [
            nativeCodegenDiag(
              "SC3002",
              `--sanitize is not supported with --emit=${outputKind}; AddressSanitizer instrumentation parity is not available in the LLVM native helper yet`,
              entryPath,
            ),
          ],
          sourceTexts: new Map(),
        };
      }
    }
  }
  const targetCpuRefusal = targetCpuTargetRefusal(
    opts.targetCpu,
    buildPlatform,
    nativeCodegenTarget()?.architecture ?? process.arch,
  );
  if (targetCpuRefusal !== null) {
    return {
      ok: false,
      diagnostics: [nativeCodegenDiag("SC3002", targetCpuRefusal, entryPath)],
      sourceTexts: new Map(),
    };
  }
  const staticRefusal = staticLinkRefusal({
    staticLink: opts.staticLink,
    outputKind,
    sanitize: opts.sanitize ?? false,
    target: nativeCodegenTarget(),
  });
  if (staticRefusal !== null) {
    return {
      ok: false,
      diagnostics: [nativeCodegenDiag("SC3002", staticRefusal, entryPath)],
      sourceTexts: new Map(),
    };
  }
  try {
    windowsSubsystemLinkerArgs(buildPlatform, opts.windowsSubsystem);
  } catch (err) {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag("SC3002", err instanceof Error ? err.message : String(err), entryPath),
      ],
      sourceTexts: new Map(),
    };
  }
  const profileRefusal = nativeProfileRefusal({
    ...opts,
    outputKind,
    optimization: opts.optimization ?? "release",
    sanitize: opts.sanitize ?? false,
    platform: buildPlatform,
  });
  let profile: NativeProfileOptions | undefined;
  let functionLayoutDigest: string | undefined;
  try {
    if (profileRefusal !== null) throw new Error(profileRefusal);
    profile = await readNativeProfile(opts);
    functionLayoutDigest = await functionLayoutKey(opts);
  } catch (err) {
    return {
      ok: false,
      diagnostics: [
        nativeCodegenDiag("SC3002", err instanceof Error ? err.message : String(err), entryPath),
      ],
      sourceTexts: new Map(),
    };
  }
  // A build that records block counts reuses no cached executable.
  const cacheRoot =
    outputKind === "exe" && provenanceSources() === null && profile?.recordBlocks === undefined
      ? await prepareBuildCacheRoot(buildCacheRoot())
      : null;
  configureLibDiagnostics(cacheRoot);
  let earlyCacheOptions: EarlyExecutableCacheOptions | null = null;
  if (outputKind === "exe") {
    const helperObjectRoute =
      opts.nativeProgramObject === true || usesPrecompiledRuntimePack(opts, "llvm");
    // An attribution build emits different code, so it is its own cache entry.
    const jsIcWays = debugJsIcWays();
    const routeOptions: Omit<
      EarlyExecutableCacheOptions,
      "implementation" | "implementationDependencies" | "nativeEnvironment"
    > = {
      entryPath,
      outDir: opts.outDir,
      outPath: opts.outPath,
      emitIr: opts.emitIr ?? false,
      ...(opts.fromModule === undefined ? {} : { moduleDigest: opts.fromModule.digest }),
      sanitize: opts.sanitize ?? false,
      ...(opts.verifyCheckedFacts === true ? { verifyCheckedFacts: true as const } : {}),
      backend: "llvm",
      ...optimizationField(opts.optimization),
      ...(opts.debugInfo === undefined ? {} : { debugInfo: opts.debugInfo }),
      ...(opts.strip ? { strip: true as const } : {}),
      ...(opts.strict === true ? { strict: true as const } : {}),
      ...(opts.staticLink === true ? { staticLink: true as const } : {}),
      ...(opts.windowsSubsystem === "gui" ? { windowsSubsystem: "gui" as const } : {}),
      ...(opts.detachedExit === true ? { detachedExit: true as const } : {}),
      ...(opts.stdoutBuffering === true ? { stdoutBuffering: true as const } : {}),
      // Calls into Node record the libnode pack; their entries record its
      // identity (node-islands/libnode.ts) and a hit requires it unchanged.
      libnodeIdentity: () => libnodeCacheKey(opts.libnode, process.env, dirname(entryPath)),
      ...(opts.largePages === true ? { largePages: true as const } : {}),
      ...(opts.hugeText === false ? { noHugeText: true as const } : {}),
      ...(opts.exceptions === "rare" ? { exceptions: "rare" as const } : {}),
      ...targetCpuField(opts.targetCpu),
      ...(opts.cpuDispatch === true ? { cpuDispatch: true as const } : {}),
      ...(buildPlatform === "wasi" && opts.wasmSimd === false ? { wasmSimd: false as const } : {}),
      ...(profile === undefined ? {} : { profile: nativeProfileKey(profile) }),
      ...(functionLayoutDigest === undefined ? {} : { functionLayout: functionLayoutDigest }),
      ...checkerField(),
      ...(youngNurseryRequested() ? { youngNursery: true as const } : {}),
      ...(opts.tier === "static-only" ? { tier: "static-only" as const } : {}),
      ...(nodeIslandOptionsKey(opts.nodeIslands) !== ""
        ? { nodeIslands: nodeIslandOptionsKey(opts.nodeIslands) }
        : {}),
      ...(heapCensusRequested() ? { heapCensus: true as const } : {}),
      npmStatic: opts.npmStatic ?? null,
      ...(opts.define !== undefined ? { define: JSON.stringify(opts.define) } : {}),
      ...(shapeOverlayEnabled() ? { shapeOverlay: true as const } : {}),
      ...(jsInferenceEnabled() && process.env["SCRIPTC_SHAPE_OVERLAY"] !== "0"
        ? { jsInference: true as const }
        : {}),
      ...(jsIcWays === null ? {} : { jsIcWays }),
      ...(dynIndexFastpath() ? { dynIndexFastpath: true as const } : {}),
      ffiProfile:
        opts.ffiProfilePath === undefined || ffiProfileBytes === null
          ? null
          : { path: opts.ffiProfilePath, bytes: ffiProfileBytes },
      target: `${process.env["SCRIPTC_TARGET"] ?? "native"}:${buildPlatform}:${process.arch}:${
        opts.nativeProgramObject === true
          ? "helper-object"
          : helperObjectRoute
            ? "runtime-pack"
            : "driver-tu"
      }`,
      compiler: [
        helperObjectRoute
          ? resolvePlatformLinker(process.env, nativeCodegenTarget()?.defaultLinker)
          : (process.env["SCRIPTC_CC"] ?? "clang"),
      ],
      nodeVersion: process.version,
    };
    // The frontend process prepares the first build of an invocation (preparesInChildProcess).
    // Started here, it loads the compiler while this process computes the rest of the cache key.
    if (
      frontendProcess !== undefined &&
      !(await hasEarlyExecutableNativeBuild(cacheRoot, routeOptions))
    )
      frontendProcess.start();
    // Package content and native driver discovery are independent inputs to
    // the same cache key. Start both before waiting so edits do not pay their
    // filesystem and subprocess latency serially.
    const [implementation, nativeEnvironment] = await Promise.all([
      compilerImplementationIdentity(),
      helperObjectRoute
        ? executableLinkerEnvironmentFingerprint(process.env, nativeCodegenTarget())
        : executableNativeEnvironmentFingerprint(),
    ]);
    earlyCacheOptions = {
      ...routeOptions,
      nativeEnvironment,
      implementation: implementation.digest,
      implementationDependencies: implementation.dependencies,
    };
    shapeOverlayMemo = shapeOverlayMemoDir(cacheRoot, implementation.digest);
    setShapeOverlayMemoDir(shapeOverlayMemo);
  }
  // A cache hit emits no module, so it would write no representation report,
  // and it runs no frontend, so it would write or read no lowered program.
  // SCRIPTC_UNITS=observe reports from a lowering a hit would skip, so it
  // never reads the cache (it still writes its own unit store entries).
  const cachedHit =
    earlyCacheOptions === null ||
    representationReportPath() !== null ||
    usesLoweredProgram(opts) ||
    unitsObserving()
      ? null
      : await readEarlyExecutableCache(cacheRoot, earlyCacheOptions);
  // A --libnode=beside build that calls into Node places its island modules
  // next to the executable from the lowered module, which a cache hit does
  // not have: such builds take the full path.
  const earlyHit =
    cachedHit !== null && cachedHit.native.nodeIsland === true && opts.libnode === "beside"
      ? null
      : cachedHit;
  if (earlyHit !== null) {
    timing("executable-cache-hit");
    if (earlyCacheOptions === null) {
      throw new InternalCompilerError("executable cache hit without executable cache options");
    }
    // A cached build repeats the warnings it reported: the code they name is
    // unchanged (the entry proved its inputs), and a hit that skipped
    // lowering must not hide a diagnostic.
    if (warningSink !== undefined && earlyHit.warnings !== undefined) {
      warningSink.warnings = earlyHit.warnings;
      warningSink.sourceTexts = warningSourceTexts(earlyHit.warnings, earlyHit.warningSources);
    }
    if (warningSink !== undefined && earlyHit.islands !== undefined)
      warningSink.islands = earlyHit.islands;
    const executableCacheOptions = earlyCacheOptions;
    // Route/proof metadata is independently evictable. A full-compiler
    // fallback that still finds the validated payload repairs that lightweight
    // index so the next identical CLI invocation can avoid this module graph.
    await publishEarlyExecutableRoute(cacheRoot, executableCacheOptions).catch(() => undefined);
    if (earlyHit.executableRestored) {
      // The executable came back from the cache without a link, so the data
      // files its Intl program loads at RUN time (ICU's icudt78l.dat) are not
      // beside it yet; a cache hit that links gets them from the linker.
      await installRuntimeDataBesideExecutable(earlyHit.native, opts.outPath);
      await pruneBuildCache(cacheRoot);
      timing("complete");
      return {
        ok: true,
        artifact: {
          kind: "exe",
          path: opts.outPath,
          translationUnitPath: earlyHit.llvmPath,
          backend: earlyHit.native.backend,
          ...(earlyHit.profileMatch === undefined ? {} : { profileMatch: earlyHit.profileMatch }),
        },
        binaryPath: opts.outPath,
        llvmPath: earlyHit.llvmPath,
        backend: earlyHit.native.backend,
        ...(earlyHit.irPath === undefined ? {} : { irPath: earlyHit.irPath }),
      };
    }
    // The build's private copies of the cached LLVM text and IR (BuildSources).
    const hitSources: BuildSources = {
      llvmPath: earlyHit.llvmPath,
      llvmSourcePath: earlyHit.llvmSourcePath ?? earlyHit.llvmPath,
      irPath: earlyHit.irPath,
      irSourcePath: earlyHit.irSourcePath,
      llvmPathCurrent: earlyHit.llvmPathCurrent,
      irPathCurrent: earlyHit.irPathCurrent,
    };
    // What the native build compiles and the cache publishes: hitSources, or their staged copies.
    let nativeSources = hitSources;
    let stagedDir: string | null = null;
    let nativeInputPath = hitSources.llvmSourcePath;
    let nativeProgramObject: NativeProgramObject | null = null;
    const useRuntimePack =
      opts.nativeProgramObject === true ||
      usesPrecompiledRuntimePack(opts, earlyHit.native.backend);
    try {
      if (useRuntimePack) {
        if (earlyHit.native.backend !== "llvm") {
          throw new InternalCompilerError(
            "native program-object cache hit restored a non-LLVM translation unit",
          );
        }
        try {
          nativeProgramObject = await emitNativeProgramObject(
            entryPath,
            opts,
            // A large program's LLVM exceeds the engine's string limit as one
            // string; the emitter takes it in parts, as on a cold build.
            await readTextParts(hitSources.llvmSourcePath),
            profile,
          );
          nativeInputPath = nativeProgramObject.linkPath;
        } catch (err) {
          if (!(err instanceof NativeCodegenError)) throw err;
          return {
            ok: false,
            diagnostics: [nativeCodegenDiag(err.diagnosticCode, err.message, entryPath)],
            sourceTexts: new Map(),
          };
        }
      } else {
        const staged = await stageDriverBuildSources(hitSources);
        stagedDir = staged.dir;
        nativeSources = staged.sources;
        nativeInputPath = nativeSources.llvmSourcePath;
      }
      const startupSymbols = await startupSymbolsOfModule(opts, nativeSources.llvmSourcePath);
      await compileExecutableNative(
        earlyHit.native,
        nativeInputPath,
        opts.outPath,
        opts.sanitize ?? false,
        ffi,
        opts.windowsSubsystem,
        opts.strip,
        opts.staticLink === true,
        null,
        nativeProgramObject?.dependencies,
        opts.nativeProgramObject === true
          ? undefined
          : async ({ dependencies, symbolOrder }) => {
              await publishEarlyExecutableCache(cacheRoot, executableCacheOptions, {
                ...earlyHit,
                llvmPath: nativeSources.llvmSourcePath,
                ...(nativeSources.irSourcePath === undefined
                  ? {}
                  : { irPath: nativeSources.irSourcePath }),
                executableRestored: true,
                nativeDependencies: dependencies,
                ...(symbolOrder === undefined ? {} : { symbolOrder }),
                frontend: earlyHit.frontend,
                ...(earlyHit.warningSources === undefined
                  ? {}
                  : { warningTexts: new Map(Object.entries(earlyHit.warningSources)) }),
                ...profileMatchField(nativeProgramObject),
                ...partitionsField(nativeProgramObject),
              });
            },
        nativeProgramObject?.partitionPaths,
        profile?.generate !== undefined,
        hitSources.llvmPath,
        nativeProfileLayout(profile),
        opts.hugeText !== false,
        startupSymbols,
      );
      if (nativeProgramObject !== null && opts.nativeProgramObject === true) {
        await rename(nativeProgramObject.linkPath, nativeProgramObject.artifactPath);
      }
    } catch (err) {
      if (err instanceof RuntimePackError) {
        return {
          ok: false,
          diagnostics: [runtimePackDiagnostic(err, entryPath)],
          sourceTexts: new Map(),
        };
      }
      if (err instanceof CcCompileError) {
        return {
          ok: false,
          diagnostics: [
            ffi !== null
              ? ffiNativeBuildDiag(ffiNativeBuildDetail(err), opts.ffiProfilePath ?? entryPath)
              : nativeCodegenDiag("SC3004", err.message, entryPath),
          ],
          sourceTexts: new Map(),
        };
      }
      if (err instanceof NativeCodegenError) {
        return {
          ok: false,
          diagnostics: [nativeCodegenDiag(err.diagnosticCode, err.message, entryPath)],
          sourceTexts: new Map(),
        };
      }
      throw err;
    } finally {
      if (nativeProgramObject !== null) {
        await removeNativeProgramObject(
          nativeProgramObject.linkPath,
          nativeProgramObject.partitionPaths,
        );
      }
      if (stagedDir === null) await installBuildSources(hitSources);
      else await rm(stagedDir, { recursive: true, force: true });
    }
    await pruneBuildCache(cacheRoot);
    return {
      ok: true,
      artifact: {
        kind: "exe",
        path: opts.outPath,
        translationUnitPath: earlyHit.llvmPath,
        backend: earlyHit.native.backend,
        ...profileMatchField(nativeProgramObject),
      },
      binaryPath: opts.outPath,
      llvmPath: earlyHit.llvmPath,
      backend: earlyHit.native.backend,
      ...(earlyHit.irPath === undefined ? {} : { irPath: earlyHit.irPath }),
    };
  }
  timing("executable-cache-miss");
  const prepared =
    frontendProcess?.started === true
      ? await prepareExecutableInputInChild(
          frontendProcess,
          entryPath,
          opts,
          ffi,
          buildPlatform,
          timing,
          { start: timingStart, previous: Date.now() },
          frontendInputs,
          warningSink,
        )
      : await prepareExecutableInput(entryPath, opts, ffi, buildPlatform, timing, warningSink);
  if ("ok" in prepared) return prepared;
  const buildSources: BuildSources = {
    llvmPath: prepared.llvmPath,
    llvmSourcePath: prepared.llvmSourcePath,
    irPath: prepared.irPath,
    irSourcePath: prepared.irSourcePath,
  };
  const { llvmSource, llvmPath, irPath } = prepared;
  const { nativeFeatures, programSplit, sourceTexts } = prepared;
  // What the native build compiles and the cache publishes: buildSources, or their staged copies.
  let { llvmSourcePath, irSourcePath } = buildSources;
  let stagedDir: string | null = null;
  const backend = "llvm" as const;
  await mkdir(dirname(opts.outPath), { recursive: true });
  if (earlyCacheOptions === null) {
    throw new InternalCompilerError("executable emission without executable cache options");
  }
  const executableCacheOptions = earlyCacheOptions;
  let publishedExecutable = false;
  let nativeProgramObject: NativeProgramObject | null = null;
  try {
    const useRuntimePack =
      opts.nativeProgramObject === true || usesPrecompiledRuntimePack(opts, backend);
    if (useRuntimePack) {
      if (backend !== "llvm" || llvmSource === null) {
        throw new InternalCompilerError(
          "native program-object validation requires the LLVM backend",
        );
      }
      try {
        nativeProgramObject = await emitNativeProgramObject(entryPath, opts, llvmSource, profile);
        timing("native-object");
        await recordEarlyExecutableNativeBuild(cacheRoot, executableCacheOptions).catch(
          () => undefined,
        );
      } catch (err) {
        if (!(err instanceof NativeCodegenError)) throw err;
        return {
          ok: false,
          diagnostics: [nativeCodegenDiag(err.diagnosticCode, err.message, entryPath)],
          sourceTexts,
        };
      }
    } else {
      const staged = await stageDriverBuildSources(buildSources);
      stagedDir = staged.dir;
      ({ llvmSourcePath, irSourcePath } = staged.sources);
    }
    const startupSymbols = await startupSymbolsOfModule(opts, llvmSourcePath);
    await compileExecutableNative(
      nativeFeatures,
      nativeProgramObject?.linkPath ?? llvmSourcePath,
      opts.outPath,
      opts.sanitize ?? false,
      ffi,
      opts.windowsSubsystem,
      opts.strip,
      opts.staticLink === true,
      programSplit,
      nativeProgramObject?.dependencies,
      opts.nativeProgramObject === true
        ? undefined
        : async ({ dependencies, symbolOrder }) => {
            await publishEarlyExecutableCache(cacheRoot, executableCacheOptions, {
              llvmPath: llvmSourcePath,
              native: nativeFeatures,
              executableRestored: true,
              nativeDependencies: dependencies,
              ...(symbolOrder === undefined ? {} : { symbolOrder }),
              frontend: frontendInputs.snapshot(),
              ...(irSourcePath === undefined ? {} : { irPath: irSourcePath }),
              ...warningFields(warningSink),
              ...islandFields(warningSink),
              ...profileMatchField(nativeProgramObject),
              ...partitionsField(nativeProgramObject),
            });
            publishedExecutable = true;
          },
      nativeProgramObject?.partitionPaths,
      profile?.generate !== undefined,
      llvmPath,
      nativeProfileLayout(profile),
      opts.hugeText !== false,
      startupSymbols,
    );
    timing("native-link");
    if (nativeProgramObject !== null && opts.nativeProgramObject === true) {
      await rename(nativeProgramObject.linkPath, nativeProgramObject.artifactPath);
    }
    if (!publishedExecutable) {
      await publishEarlyExecutableCache(cacheRoot, executableCacheOptions, {
        llvmPath: llvmSourcePath,
        native: nativeFeatures,
        executableRestored: false,
        frontend: frontendInputs.snapshot(),
        ...(irSourcePath === undefined ? {} : { irPath: irSourcePath }),
        ...warningFields(warningSink),
        ...islandFields(warningSink),
        ...profileMatchField(nativeProgramObject),
        ...partitionsField(nativeProgramObject),
      }).catch(() => undefined);
    }
  } catch (err) {
    if (err instanceof RuntimePackError) {
      return { ok: false, diagnostics: [runtimePackDiagnostic(err, entryPath)], sourceTexts };
    }
    if (err instanceof CcCompileError) {
      return {
        ok: false,
        diagnostics: [
          ffi !== null
            ? ffiNativeBuildDiag(ffiNativeBuildDetail(err), opts.ffiProfilePath ?? entryPath)
            : nativeCodegenDiag("SC3004", err.message, entryPath),
        ],
        sourceTexts,
      };
    }
    if (err instanceof NativeCodegenError) {
      return {
        ok: false,
        diagnostics: [nativeCodegenDiag(err.diagnosticCode, err.message, entryPath)],
        sourceTexts,
      };
    }
    throw err;
  } finally {
    if (nativeProgramObject !== null) {
      await removeNativeProgramObject(
        nativeProgramObject.linkPath,
        nativeProgramObject.partitionPaths,
      );
    }
    if (stagedDir === null) await installBuildSources(buildSources);
    else await rm(stagedDir, { recursive: true, force: true });
  }
  await pruneBuildCache(cacheRoot);
  timing("complete");
  return {
    ok: true,
    artifact: {
      kind: "exe",
      path: opts.outPath,
      translationUnitPath: llvmPath,
      backend,
      ...profileMatchField(nativeProgramObject),
    },
    binaryPath: opts.outPath,
    llvmPath,
    backend,
    ...(irPath !== undefined ? { irPath } : {}),
  };
}

/* ── library emission mode ───────────────────────────────────────────────
 * `scriptc build --lib --profile <file>`: compile the profile's ONE entry module
 * to a linkable static archive (<name>.lib.a) exporting exactly the
 * profile-declared C-ABI symbols — no main, no event loop, no signal
 * handlers, traps to the host's registered sink. The profile pins the
 * emission; there is no fallback concept on this path (an out-of-tier
 * program under emission "llvm" reports SC3001). */

function libraryNativeFeatures(mod: IrModule, backend: "llvm"): EarlyLibraryNativeFeatures {
  const features = moduleRuntimeFeatures(mod);
  // The key set lives once, in NativeLinkFeatures: start from the shared
  // all-off link list and turn on what this program links, so this function
  // spells no list of keys of its own.
  const out: EarlyLibraryNativeFeatures = {
    ...noLinkFeatures(),
    backend,
    mutableBuffers: features.mutableBuffers,
    fnMemberProps: features.fnMemberProps,
  };
  out.regex = features.regex;
  out.assert = features.assert;
  out.inspect = features.inspect;
  out.symbol = features.symbol;
  out.bigint = features.bigint;
  out.searchParams = features.searchParams;
  out.emitter = features.emitter;
  out.zlib = features.zlib;
  out.x509 = features.x509;
  out.copying = features.copying;
  out.textDecoderLegacy = features.legacyTextDecoder;
  out.bigintBytes = features.bigintBytes;
  // scr_json.c's object model build reads inherited members through
  // scr_dyn_inherited_read (scr_dyn_invoke.c), so a program that reaches the
  // object model through a JavaScript-only fact links that unit too.
  out.dynInvoke = features.dynInvoke || jsObjectModelFact(features);
  if (features.ints) out.ints = true;
  // Native util parsing and comparison select scr_util.c and
  // scr_util_compare.c; the archive must carry both or the embedder's link
  // fails on scr_util_is_deep_strict_equal.
  out.parseArgs = features.parseArgs;
  // A JavaScript source's Object(primitive) selects scr_js_wrapper.c; the
  // archive must carry the unit or the embedder's link fails on
  // scr_js_wrapper_to_object.
  out.primitiveWrapper = features.primitiveWrapper;
  if (features.dynAsync) out.dynAsync = true;
  // A promise inspection reads a rejected promise's reason through
  // scr_async_dyn.c (scr_inspect.c), so an archive whose only checked-dynamic
  // promise work is the inspection carries the unit too.
  if (features.inspPromise) out.inspPromise = true;
  if (features.fspAsync) out.fspAsync = true;
  // A library that can create a proxy links the proxy unit and its
  // initializer installs the table (scr_dyn_proxy_ops.h); the executable
  // lane selects the same unit from the same fact.
  if (features.proxy) out.proxy = true;
  if (features.recordSourceGet) out.recordSourceGet = true;
  if (features.tracebacks) out.tracebacks = true;
  if (features.floatDigits) out.floatDigits = true;
  if (features.processFeatures) out.processFeatures = true;
  if (features.arrJoinStr) out.arrJoinStr = true;
  if (features.dynBuffer) out.dynBuffer = true;
  if (features.dynTier) out.dynTier = true;
  if (features.hostAbsentGlobals) out.hostAbsentGlobals = true;
  // A checked cast of a dynamic value calls the adoption unit, and an
  // instanceof on one reads the prototype unit. The archive must carry
  // both or the embedder's link fails on the symbols.
  if (features.declAdopt) out.declAdopt = true;
  if (features.classTestPrototype) out.classTestPrototype = true;
  // assert.ifError's inspect table: the archive compiles the
  // SCR_ASSERT_INSPECT_OPS build of scr_inspect.c and its initializer calls
  // scr_inspect_install(), without a constructor.
  if (features.assertIfErrorDyn) out.assertIfErrorDyn = true;
  if (mod.lib?.identity !== undefined) out.buildId = mod.lib.identity.buildId;
  return out;
}

async function compileLibraryNative(
  profile: LibraryProfile,
  llvmPath: string,
  archivePath: string,
  sanitize: boolean,
  features: EarlyLibraryNativeFeatures,
): Promise<void> {
  const wasmTarget = nativeCodegenTarget();
  if (wasmTarget?.platform === "wasi") {
    await compilePackedLibrary(
      {
        cPath: llvmPath,
        outPath: archivePath,
        optimization: profile.optimization,
        ...(profile.hostLoop !== null ? { hostLoop: true } : {}),
        ...features,
      },
      wasmTarget,
      libraryWasmExports(profile),
    );
    return;
  }
  const localizeSymbols = libraryLocalizeSymbols(profile);
  let identityLlvmSource: string | undefined;
  let programSource: string | undefined;
  if (
    profile.sidecar !== null ||
    (profile.emission === "llvm" && profile.optimization === "dev" && !sanitize)
  ) {
    const publicSource = await readFile(llvmPath, "utf8");
    programSource = publicSource;
  }
  if (profile.sidecar !== null) {
    if (features.buildId === undefined)
      throw new InternalCompilerError("library identity TU has no build id");
    const withoutIdentity = stripLibraryIdentity(programSource!);
    if (withoutIdentity === programSource) {
      throw new InternalCompilerError("generated public library TU has no identity region");
    }
    programSource = withoutIdentity;
    identityLlvmSource = emitLibraryIdentityLines(
      {
        buildIdSymbol: profile.sidecar.buildIdSymbol,
        abiVersionSymbol: profile.sidecar.abiVersionSymbol,
        buildId: features.buildId,
        abiVersion: profile.sidecar.abiVersion,
      },
      "",
    ).join("\n");
  }
  const llvmSplit =
    profile.emission === "llvm" &&
    profile.optimization === "dev" &&
    !sanitize &&
    programSource !== undefined
      ? splitLlvmLibraryProgram(programSource)
      : null;
  const packTarget = !sanitize ? nativeCodegenTarget() : null;
  if (!sanitize && packTarget === null)
    throw new NativeCodegenError(
      "SC3002",
      nativeCodegenTargetRefusal() ?? "unsupported library target",
    );
  const archiveOptions: Parameters<typeof compileExternalCLibrary>[0] = {
    cPath: llvmPath,
    ...(programSource !== undefined ? { programSource } : {}),
    ...(identityLlvmSource !== undefined ? { identityLlvmSource } : {}),
    ...(llvmSplit !== null
      ? {
          programShards: llvmSplit.shards,
          programPublicSymbols: llvmSplit.publicSymbols,
        }
      : {}),
    outPath: archivePath,
    cacheIdentity: "scriptc-generated-library-v1",
    sanitize,
    optimization: profile.optimization,
    ...(localizeSymbols !== undefined ? { localizeSymbols } : {}),
    ...(profile.instancePerThread ? { threadInstances: true } : {}),
    ...(profile.hostLoop !== null ? { hostLoop: true } : {}),
  };
  // The record's link features are turned on here; their names live in the
  // interface (and in noLinkFeatures()), not as a list in this literal.
  archiveOptions.regex = features.regex;
  archiveOptions.assert = features.assert;
  archiveOptions.inspect = features.inspect;
  archiveOptions.symbol = features.symbol;
  archiveOptions.bigint = features.bigint;
  archiveOptions.searchParams = features.searchParams;
  archiveOptions.emitter = features.emitter;
  archiveOptions.zlib = features.zlib;
  archiveOptions.x509 = features.x509;
  archiveOptions.copying = features.copying;
  archiveOptions.textDecoderLegacy = features.textDecoderLegacy;
  archiveOptions.bigintBytes = features.bigintBytes;
  archiveOptions.dynInvoke = features.dynInvoke;
  if (features.dynAsync === true) archiveOptions.dynAsync = true;
  // A promise inspection's scr_inspect.c build reads a rejected promise's
  // reason through scr_async_dyn.c, so the archive carries the unit even when
  // the program has no other checked-dynamic promise work.
  if (features.inspPromise === true) archiveOptions.inspPromise = true;
  if (features.fspAsync === true) archiveOptions.fspAsync = true;
  if (features.recordSourceGet === true) archiveOptions.recordSourceGet = true;
  if (features.processFeatures === true) archiveOptions.processFeatures = true;
  if (features.arrJoinStr === true) archiveOptions.arrJoinStr = true;
  if (features.dynBuffer === true) archiveOptions.dynBuffer = true;
  if (features.dynTier === true) archiveOptions.dynTier = true;
  if (features.hostAbsentGlobals === true) archiveOptions.hostAbsentGlobals = true;
  // A library whose program can call assert.ifError with a non-Error value
  // compiles the SCR_ASSERT_INSPECT_OPS build of scr_inspect.c and calls
  // scr_inspect_install from its initializer (libraryNativeFeatures); the
  // archive must carry the same flag or the installer is not defined for an
  // embedder to link.
  if (features.assertIfErrorDyn === true) archiveOptions.assertIfErrorDyn = true;
  // A dynamic record cast adopts through scr_decl_adopt.c and an instanceof
  // on a checked-dynamic value walks scr_dyn_class_test.c; the archive must
  // carry both units or the embedder's link fails on the symbols.
  if (features.declAdopt === true) archiveOptions.declAdopt = true;
  if (features.classTestPrototype === true) archiveOptions.classTestPrototype = true;
  if (features.mutableBuffers === true) archiveOptions.mutableBuffers = true;
  // The library initializer calls scr_dyn_proxy_install when the program can
  // create a proxy, so the archive must carry scr_dyn_proxy_ops.c or the
  // embedder's link fails on the symbol.
  if (features.proxy === true) archiveOptions.proxy = true;
  if (features.fnMemberProps === true) archiveOptions.fnMemberProps = true;
  // A library whose program calls util.isDeepStrictEqual (or another util
  // entry) names the comparison unit; the archive must carry it or the
  // embedder's link fails on the symbol.
  if (features.parseArgs === true) archiveOptions.parseArgs = true;
  // A JavaScript source's Object(primitive) names the wrapper unit; the
  // archive must carry it or the embedder's link fails on the symbol.
  if (features.primitiveWrapper === true) archiveOptions.primitiveWrapper = true;
  if (packTarget !== null) await compilePackedLibrary(archiveOptions, packTarget);
  else await compileExternalCLibrary(archiveOptions);
}

async function emitSemanticLibraryHit(
  hit: SemanticLibraryCacheHit,
  profile: LibraryProfile,
  opts: CompileLibraryOptions,
  archivePath: string,
  cacheRoot: string | null,
  cacheOptions: EarlyLibraryCacheOptions,
  timing: (phase: string, detail?: Record<string, unknown>) => void,
): Promise<CompileLibraryResult> {
  const mod = hit.mod;
  const rootDir = dirname(resolve(opts.profilePath));
  let sidecarJson = hit.sidecarJson;
  if (profile.sidecar !== null) {
    if (mod.lib?.identity === undefined || sidecarJson === null) {
      throw new InternalCompilerError("semantic library cache lost sidecar identity metadata");
    }
    const modules = canonicalModuleGraph(rootDir, hit.sourceTexts);
    const { buildId, sourceHash } = libraryIdentityHashes(
      compilerReleaseVersion(),
      profile.profileBytes,
      modules,
    );
    mod.lib.identity.buildId = buildId;
    hit.native.buildId = buildId;
    sidecarJson = updateSidecarIdentity(sidecarJson, buildId, sourceHash);
  }
  const validation = validateModule(mod);
  if (validation.length > 0) {
    return {
      ok: false,
      diagnostics: validation.map((violation) => iceDiag(violation.message, violation.loc)),
      sourceTexts: hit.sourceTexts,
    };
  }
  await mkdir(opts.outDir, { recursive: true });
  const stem = basename(profile.entry).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
  const llvmPath = join(opts.outDir, `${stem}.lib.ll`);
  let translationUnit = hit.translationUnit;
  if (profile.sidecar !== null) {
    translationUnit = replaceLibraryIdentity(translationUnit, mod.lib!.identity!);
  }
  await writeFile(llvmPath, translationUnit);
  timing("semantic-tu-restore", { output_bytes: Buffer.byteLength(translationUnit) });
  let irPath: string | undefined;
  if (opts.emitIr) {
    irPath = join(opts.outDir, `${stem}.lib.ir.json`);
    await writeTextParts(irPath, serializeModuleParts(mod, compilerOwnedFileRoots()));
  }
  await compileLibraryNative(profile, llvmPath, archivePath, opts.sanitize ?? false, hit.native);
  timing("native-archive");
  let sidecarPath: string | undefined;
  if (sidecarJson !== null) {
    sidecarPath =
      profile.sidecar!.path !== null
        ? resolve(dirname(archivePath), profile.sidecar!.path)
        : `${archivePath}.contract.json`;
    await writeFile(sidecarPath, sidecarJson);
  }
  await publishEarlyLibraryCache(cacheRoot, cacheOptions, {
    llvmPath,
    native: hit.native,
    frontend: hit.frontend,
    semantic: { mod, sources: hit.sourceTexts },
    ...(irPath !== undefined ? { irPath } : {}),
    ...(sidecarPath !== undefined ? { sidecarPath } : {}),
  }).catch(() => undefined);
  await pruneBuildCache(cacheRoot);
  timing("semantic-cache-publish");
  timing("complete");
  return {
    ok: true,
    archivePath,
    llvmPath,
    backend: profile.emission,
    ...(irPath !== undefined ? { irPath } : {}),
    ...(sidecarPath !== undefined ? { sidecarPath } : {}),
  };
}

export async function compileLibrary(opts: CompileLibraryOptions): Promise<CompileLibraryResult> {
  clearCompileSessionCaches();
  const frontendInputs = new FrontendInputTracker();
  try {
    return await frontendInputs.run(() => compileLibraryTracked(opts, frontendInputs));
  } catch (error) {
    if (error instanceof RuntimePackError)
      return {
        ok: false,
        diagnostics: [runtimePackDiagnostic(error, opts.profilePath)],
        sourceTexts: new Map(),
      };
    if (error instanceof NativeCodegenError)
      return {
        ok: false,
        diagnostics: [nativeCodegenDiag(error.diagnosticCode, error.message, opts.profilePath)],
        sourceTexts: new Map(),
      };
    throw error;
  }
}

async function compileLibraryTracked(
  opts: CompileLibraryOptions,
  frontendInputs: FrontendInputTracker,
): Promise<CompileLibraryResult> {
  const timingOn = process.env["SCRIPTC_TIMING"] === "1";
  const timingStart = performance.now();
  let timingLast = timingStart;
  const timing = (phase: string, detail: Record<string, unknown> = {}): void => {
    if (!timingOn) return;
    const now = performance.now();
    process.stderr.write(
      `scriptc timing ${JSON.stringify({
        phase,
        phase_ms: Math.round((now - timingLast) * 10) / 10,
        total_ms: Math.round((now - timingStart) * 10) / 10,
        ...timingProcessMetrics(),
        ...detail,
      })}\n`,
    );
    timingLast = now;
  };
  const loadedProfile = loadLibraryProfile(resolve(opts.profilePath));
  timing("profile-load");
  if (!loadedProfile.ok) {
    return { ok: false, diagnostics: loadedProfile.diagnostics, sourceTexts: new Map() };
  }
  const profile = loadedProfile.profile;
  const entryPath = profile.entry;
  const profileDir = dirname(resolve(opts.profilePath));
  for (let directory = dirname(entryPath); ; directory = dirname(directory)) {
    for (const name of ["tsconfig.json", "package.json"]) {
      // Project configuration and package-realm metadata can affect the
      // frontend even when TypeScript did not request their bytes through
      // its delegated filesystem callbacks (tsgo may read them server-side).
      frontendInputs.run(() => {
        const path = join(directory, name);
        trackedReadFile(path);
      });
    }
    if (directory === profileDir || dirname(directory) === directory) break;
  }
  // Mobile-target admission first — a pure env/host check, so a refused
  // pairing never reaches toolchain discovery. iOS targets (device and
  // simulator) build on darwin hosts only: the Apple SDK sysroot and the
  // Mach-O localization linker live there. Android builds from any host
  // with an NDK; a near-miss mobile spelling refuses with the supported
  // set named.
  {
    const mobileRefusal = mobileTargetRefusal(process.env["SCRIPTC_TARGET"] ?? "");
    if (mobileRefusal !== null) {
      return {
        ok: false,
        diagnostics: decorateLibraryRefusals(
          [{ code: "SC3002", message: mobileRefusal, loc: { file: entryPath, start: 0, end: 0 } }],
          profile,
        ),
        sourceTexts: new Map(),
      };
    }
  }

  const buildPlatform = buildTargetPlatform();
  const archivePath =
    opts.outPath ??
    join(
      opts.outDir,
      `${basename(entryPath).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "")}${buildPlatform === "wasi" ? ".wasm" : ".lib.a"}`,
    );
  if (buildPlatform === "wasi") {
    const refusal = libraryWasmRefusal(profile, opts.sanitize ?? false);
    if (refusal !== null) return { ok: false, diagnostics: [refusal], sourceTexts: new Map() };
  }

  // Multi-instance library mode (abi.localize_runtime) localizes per
  // OBJECT FORMAT: ELF and COFF archives localize from any host (cross
  // ELF merges through the cross driver's own lld; COFF merges and
  // demotes in process — see native-toolchain.ts's localizeLibraryObjects), and Mach-O
  // localization runs the macOS host linker, so macos and ios targets
  // admit darwin hosts only (the mobile admission above already refused
  // an ios triple off darwin). Everything else refuses before frontend/
  // backend work, naming the pairing. WASI refuses localization above:
  // each WebAssembly.Instance already owns its runtime state.
  if (profile.localizeRuntime && buildPlatform !== "wasi") {
    const packTarget = nativeCodegenTarget();
    const driver = opts.sanitize
      ? resolveCc()
      : {
          target: packTarget?.llvmTriple ?? process.env["SCRIPTC_TARGET"] ?? null,
        };
    const platform = buildPlatform;
    const targetArch = driver.target?.split("-", 1)[0] ?? null;
    // Native Linux retains its host-binutils implementation. Cross ELF is
    // rebuilt in process and currently accepts the two verified ELF64,
    // little-endian architectures; COFF is rebuilt in process and accepts
    // AMD64 only. Keep this preflight in lockstep with object-localize.ts so
    // unsupported object classes refuse before frontend/backend work.
    const supported =
      (platform === "linux" &&
        (driver.target === null || targetArch === "x86_64" || targetArch === "aarch64")) ||
      (platform === "win32" &&
        (driver.target === null ? process.arch === "x64" : targetArch === "x86_64")) ||
      (platform === "darwin" && process.platform === "darwin");
    if (!supported) {
      const subject =
        platform === "win32"
          ? "runtime-localized (multi-instance) library archives (COFF localization currently requires x86_64)"
          : platform === "linux" && driver.target !== null
            ? "runtime-localized (multi-instance) library archives (cross-ELF localization currently requires x86_64 or aarch64)"
            : platform === "darwin"
              ? `runtime-localized (multi-instance) library archives on ${process.platform} hosts (Mach-O localization runs the macOS host linker)`
              : "runtime-localized (multi-instance) library archives";
      return {
        ok: false,
        diagnostics: decorateLibraryRefusals(
          [
            targetRefusalDiag(process.env["SCRIPTC_TARGET"] || driver.target || platform, subject, {
              file: entryPath,
              start: 0,
              end: 0,
            }),
          ],
          profile,
        ),
        sourceTexts: new Map(),
      };
    }
  }

  const cacheRoot =
    provenanceSources() === null ? await prepareBuildCacheRoot(buildCacheRoot()) : null;
  const earlyCacheOptions: EarlyLibraryCacheOptions = {
    profilePath: opts.profilePath,
    profileBytes: profile.profileBytes,
    entryPath,
    outDir: opts.outDir,
    ...(opts.outPath !== undefined ? { outPath: opts.outPath } : {}),
    emitIr: opts.emitIr ?? false,
    sanitize: opts.sanitize ?? false,
    ...(buildPlatform === "wasi" && opts.wasmSimd === false ? { wasmSimd: false as const } : {}),
    target: `${process.env["SCRIPTC_TARGET"] ?? "native"}:${buildPlatform}:${process.arch}`,
    compiler: [process.env["SCRIPTC_CC"] ?? "clang"],
    nodeVersion: process.version,
    implementation: await libraryFrontendImplementationFingerprint(),
  };
  const earlyHit = await readEarlyLibraryCache(
    cacheRoot,
    earlyCacheOptions,
    profile.sidecar === null ? undefined : profile.sidecar.path,
  );
  if (earlyHit !== null) {
    timing("early-cache-hit");
    await compileLibraryNative(
      profile,
      earlyHit.llvmPath,
      archivePath,
      opts.sanitize ?? false,
      earlyHit.native,
    );
    timing("native-archive");
    timing("complete");
    return {
      ok: true,
      archivePath,
      llvmPath: earlyHit.llvmPath,
      backend: earlyHit.native.backend,
      ...(earlyHit.irPath !== undefined ? { irPath: earlyHit.irPath } : {}),
      ...(earlyHit.sidecarPath !== undefined ? { sidecarPath: earlyHit.sidecarPath } : {}),
    };
  }
  timing("early-cache-miss");
  const semanticHit = await readSemanticLibraryCache(
    cacheRoot,
    earlyCacheOptions,
    profile.sidecar === null ? undefined : profile.sidecar.path,
    // A dev library's translation unit carries the sources it was emitted
    // from, so a cached one is reusable only when no edit moved a source
    // position the frontend read (a comment or whitespace edit does).
    carriesDebugSources(profile.optimization, false),
  );
  if (semanticHit !== null) {
    timing("semantic-cache-hit", { changed_sources: semanticHit.changedSources.length });
    return emitSemanticLibraryHit(
      semanticHit,
      profile,
      opts,
      archivePath,
      cacheRoot,
      earlyCacheOptions,
      timing,
    );
  }
  timing("semantic-cache-miss");

  const prepared = prepareLibrary(
    profile,
    opts.profilePath,
    compilerReleaseVersion(),
    buildPlatform,
    nodeFrontend,
    timing,
  );
  if (!prepared.ok) return prepared;
  const { mod, sourceTexts, sidecarJson } = prepared;
  const fail = (diagnostics: ScrDiagnostic[]): CompileLibraryResult => ({
    ok: false,
    diagnostics: decorateLibraryRefusals(diagnostics, profile),
    sourceTexts,
  });

  await mkdir(opts.outDir, { recursive: true });
  const stem = basename(entryPath).replace(/\.(ts|mts|cts|js|mjs|cjs)$/, "");
  const llvmPath = join(opts.outDir, `${stem}.lib.ll`);
  try {
    const ll = emitLlvmModuleSource(mod, {
      targetTriple: emissionTriple(),
      dataLayout: emissionTargetLayout(),
      pointerBits: buildPlatform === "wasi" ? 32 : 64,
      wasi: buildPlatform === "wasi",
      objectAudit: opts.sanitize === true,
      sanitizeAttributes: opts.sanitize === true,
      timing,
      ...inlineRcOption(profile.optimization, opts.sanitize === true),
      // A dev library carries the sources a dev executable does, so native
      // debuggers and stack frames name the TypeScript lines.
      ...(carriesDebugSources(profile.optimization, false) ? { debugSources: sourceTexts } : {}),
      ...(profile.filePrefixMap.length === 0 ? {} : { sourcePathMap: profile }),
      ...wasmSimdField(buildPlatform, opts.wasmSimd),
    });
    timing("llvm-emit", {
      output_bytes:
        typeof ll === "string"
          ? Buffer.byteLength(ll)
          : ll.reduce(
              (bytes, part) =>
                bytes + (isFileTextPart(part) ? part.length : Buffer.byteLength(part)),
              0,
            ),
    });
    await writeTextParts(llvmPath, ll);
    timing("llvm-write");
  } catch (err) {
    if (!(err instanceof LlvmUnsupportedError)) throw err;
    return fail(llvmRefusalDiags(err, entryPath));
  }

  let irPath: string | undefined;
  if (opts.emitIr) {
    irPath = join(opts.outDir, `${stem}.lib.ir.json`);
    await writeTextParts(irPath, serializeModuleParts(mod, compilerOwnedFileRoots()));
  }

  const nativeFeatures = libraryNativeFeatures(mod, profile.emission);
  await compileLibraryNative(
    profile,
    llvmPath,
    archivePath,
    opts.sanitize ?? false,
    nativeFeatures,
  );
  timing("native-archive");

  // The sidecar lands beside the compiled object, written by the same
  // invocation (profile-declared name; the neutral default when the
  // profile states none is <out>.contract.json).
  let sidecarPath: string | undefined;
  if (sidecarJson !== null) {
    sidecarPath =
      profile.sidecar!.path !== null
        ? resolve(dirname(archivePath), profile.sidecar!.path)
        : `${archivePath}.contract.json`;
    await writeFile(sidecarPath, sidecarJson);
  }
  const earlyPublish: EarlyLibraryCachePublish = {
    llvmPath,
    native: nativeFeatures,
    frontend: frontendInputs.snapshot(),
    semantic: { mod, sources: sourceTexts },
    ...(irPath !== undefined ? { irPath } : {}),
    ...(sidecarPath !== undefined ? { sidecarPath } : {}),
  };
  await publishEarlyLibraryCache(cacheRoot, earlyCacheOptions, earlyPublish).catch(() => undefined);
  await pruneBuildCache(cacheRoot);
  timing("early-cache-publish");
  timing("complete");
  return {
    ok: true,
    archivePath,
    llvmPath,
    backend: profile.emission,
    ...(irPath !== undefined ? { irPath } : {}),
    ...(sidecarPath !== undefined ? { sidecarPath } : {}),
  };
}
