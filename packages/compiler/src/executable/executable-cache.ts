import { createHash } from "node:crypto";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { ScrDiagnostic } from "../diagnostics/diagnostic.js";
import { REQUIRED_LINK_FEATURES } from "../backend/native-link-info-core.js";
import type { NativeProfileMatch } from "../backend/native-profile.js";
import type { FrontendInputSnapshot } from "../frontend/input-tracker.js";
import { frontendInputsStillMatch, validFrontendInputSnapshot } from "../frontend/input-tracker.js";
import { compilerReleaseVersion } from "../library/sidecar.js";
import { nativeArtifactDependenciesStillMatch } from "../backend/native/artifact-stamps.js";
import {
  type NativeArtifactDependency,
  type NativeSymbolOrderState,
} from "../backend/native/contracts.js";
import { runtimeSymbolOrderRequired } from "../backend/linker.js";
import { optimizationKeyParts } from "../backend/optimization.js";
import {
  type TargetCpu,
  cpuDispatchKeyParts,
  targetCpuKeyParts,
  wasmSimdKeyParts,
} from "../backend/target-cpu.js";
import { laneShapesFromEnvironment, laneShapesKeyParts } from "../ir/lane-plans.js";
import { nativeBuildPartitions } from "../backend/native-codegen-core.js";
import { privateSiblingPath } from "../backend/build-cache.js";
import type { CompilerImplementationDependency } from "../library/compiler-self-identity.js";
import {
  installDarwinDebugSymbols,
  needsDarwinDebugSymbols,
  readDarwinDebugSymbols,
} from "../backend/debug-symbols.js";
import {
  compilerImplementationDependenciesStillMatch,
  compilerImplementationRoot,
} from "../library/compiler-self-identity.js";
import {
  cacheKey as sharedCacheKey,
  digest,
  frontendOutputExclusions,
  installBytes,
  outputPaths,
  readCachedFile,
  stampIntegrity as sharedStampIntegrity,
  stampPath as sharedStampPath,
  validNativeFeatures as validSharedNativeFeatures,
} from "../library/cache-primitives.js";

interface CachedExecutableFile {
  name: string;
  digest: string;
}

export interface EarlyExecutableNativeFeatures {
  backend: "llvm";
  /** Omitted is the historical release posture. */
  optimization?: "dev" | "speed";
  workers?: boolean;
  youngNursery?: boolean;
  /** `--large-pages` links scr_text_pages.c. */
  largePages?: boolean;
  regex: boolean;
  copying: boolean;
  textDecoderLegacy: boolean;
  bigintBytes: boolean;
  fileHandle: boolean;
  fetch: boolean;
  proxy?: boolean;
  urlPattern?: boolean;
  webSocket?: boolean;
  eventTarget?: boolean;
  wasm?: boolean;
  /** WebAssembly.compileStreaming and instantiateStreaming:
   * scr_wasm_streaming.c with the fetch unit. */
  wasmStreaming?: boolean;
  /** The stack-switching build of scr_wasm.c (SCR_WASM_JSPI). */
  wasmJspi?: boolean;
  /** The Node-API addon host (scr_napi.c) and the executable's exported
   * napi_* symbols: a program that loads an addon through process.dlopen. */
  napi?: boolean;
  warningReplace?: boolean;
  promiseRejectDyn?: boolean;
  jsObjectModel?: boolean;
  /** The buffer views registry: scr_js_buffers.c and mutable bytes headers. */
  mutableBuffers: boolean;
  fsFlags?: boolean;
  inspPromise?: boolean;
  fsExistsValue?: boolean;
  moduleCompileCache?: boolean;
  sourceMap?: boolean;
  /** A function's inherited member shadowed by an own data property:
   * SCR_FN_MEMBER_PROPS. */
  fnMemberProps?: boolean;
  /** The Proxy build of scr_json.c (scr_dyn_proxy.c). */
  nativeProxy?: boolean;
  fsBytesWrites?: boolean;
  fspAsync?: boolean;
  strdecDyn?: boolean;
  processExtras?: boolean;
  /** Error-taking write completion callbacks: SCR_STREAM_WRITE_ERRORS. */
  streamWriteErrors?: boolean;
  /** A process output stream held as a value: with Node islands,
   * SCR_NODE_ISLAND_STDIO and scr_node_island_stdio.c. */
  stdioObject?: boolean;
  /** The process stream object's color methods: SCR_TTY_COLORS and
   * scr_tty_colors.c. */
  ttyColors?: boolean;
  /** A Console built with inspectOptions or colorMode. */
  consoleOptions?: boolean;
  /** pipe()'s listeners and Node's unpipe: scr_stream_pipe_events.c. */
  streamPipeEvents?: boolean;
  /** fs stream options that can hold a signal: SCR_FS_STREAM_SIGNAL. */
  fsStreamSignal?: boolean;
  /** The IncomingMessage body bridge, the http unit's only code that
   * reaches the stream unit: SCR_HTTP_BODY_ITER. */
  httpBodyIter?: boolean;
  /** assert.ifError: the SCR_ASSERT_INSPECT_OPS build of scr_inspect.c. */
  assertIfErrorDyn?: boolean;
  /** Inspection over options the program passes at run time: the
   * SCR_INSPECT_CALLBACKS build of scr_inspect.c. */
  inspectRuntimeOptions?: boolean;
  /** The spawnSync result's `.error` errnoException fields: SCR_CHILD_ERR_FIELDS. */
  childErrorFields?: boolean;
  /** A child output stream's flowing state: SCR_CHILD_STREAM_FLOW. */
  childStreamFlow?: boolean;
  nodeIsland?: boolean;
  moduleNamespace?: boolean;
  moduleNamespaceDyn?: boolean;
  moduleClass?: boolean;
  primitiveWrapper?: boolean;
  iteratorProto?: boolean;
  zlib: boolean;
  brotli?: boolean;
  zstd?: boolean;
  assert: boolean;
  inspect: boolean;
  dynInvoke: boolean;
  dc: boolean;
  dynAsync: boolean;
  fsOpenAsBlob?: boolean;
  dynTier?: boolean;
  streamDyn?: boolean;
  handleProps?: boolean;
  childLifecycle?: boolean;
  /** process.features as a value: scr_process_features.c. */
  processFeatures?: boolean;
  islandChild?: boolean;
  childOptionExt?: boolean;
  /** node:cluster's module surface links scr_cluster.c. */
  cluster?: boolean;
  spawnCaptureBytes?: boolean;
  declAdopt?: boolean;
  typeOrigins?: boolean;
  conversionTrace?: boolean;
  dynForAwait?: boolean;
  dynArrayIter?: boolean;
  dynCollections?: boolean;
  dynIntegrityQueries?: boolean;
  reflectProtoTarget?: boolean;
  classTestPrototype?: boolean;
  recordSourceDelete?: boolean;
  recordViewFrozen?: boolean;
  genBind?: boolean;
  genReceiver?: boolean;
  /** Native i64/u64 accessors and formatting (scr_ints.c). Absent (false)
   * otherwise. */
  ints?: boolean;
  /** The kept-source read of a record-to-record conversion:
   * scr_record_source_get.c. Absent (false) otherwise. */
  recordSourceGet?: boolean;
  /** Captured stack frames (scr_traceback.c). */
  tracebacks?: boolean;
  /** Decimal digit forms for float formatting (scr_float_digits.c). */
  floatDigits?: boolean;
  /** A join of an array of strings: scr_arr_join_str.c. Absent (false)
   * otherwise. */
  arrJoinStr?: boolean;
  eventsOnceSignal?: boolean;
  mime?: boolean;
  /** node:sqlite: scr_sqlite.c and the vendored SQLite archive. */
  sqlite?: boolean;
  webStreams?: boolean;
  /** filehandle.readableWebStream: scr_fs_web_stream.c. */
  fsWebStream?: boolean;
  fsUtf8Stream?: boolean;
  webBodies?: boolean;
  abortSignal?: boolean;
  utilTiming?: boolean;
  utilMarkPromiseAsHandled?: boolean;
  utilTraceSigInt?: boolean;
  dynBuffer?: boolean;
  fsPathValue?: boolean;
  builtinValues?: boolean;
  computedRequire?: boolean;
  events: boolean;
  emitter: boolean;
  symbol: boolean;
  bigint: boolean;
  /** BigIntStats member reads: scr_stats_bigint.c. Absent (false) otherwise. */
  bigstats?: boolean;
  /** A standard library prototype object read as a value in a JavaScript
   * source: scr_dyn_stdlib_prototype.c. */
  stdlibPrototypeValue?: boolean;
  /** DataView.prototype read as a value in a JavaScript source:
   * scr_data_view_proto.c. */
  dataViewPrototypeValue?: boolean;
  /** Promise statics with a foreign constructor: scr_js_promise_generic.c. */
  promiseGeneric?: boolean;
  /** A computed read of the global object, or `… in globalThis`:
   * scr_global_host_absent.c. */
  hostAbsentGlobals?: boolean;
  /** A runtimeFence that stands for a deferred diagnostic:
   * scr_deferred_fence.c. */
  deferredFence?: boolean;
  /** `fn.constructor = value` on a function value: scr_dyn_fn_own.c. */
  functionOwnWrite?: boolean;
  searchParams: boolean;
  qs: boolean;
  utilPromisify: boolean;
  dynBuiltinClass: boolean;
  dynBuiltinStream: boolean;
  /** Array.prototype methods over array-like receivers: scr_dyn_array_like.c. */
  arrayLikeDispatch?: boolean;
  /** A builtin prototype method (String's trim family, RegExp's exec/test/
   * toString) as a function value:
   * scr_dyn_builtin_methods.c. */
  builtinMethodValue?: boolean;
  parseArgs: boolean;
  stream: boolean;
  net: boolean;
  http: boolean;
  http2: boolean;
  dgram: boolean;
  dnsPromises: boolean;
  dnsResolve: boolean;
  dgramDyn: boolean;
  textCodecDyn: boolean;
  watch: boolean;
  watchFile: boolean;
  /** fsPromises.watch: scr_watch_async.c (with scr_watch.c). */
  watchEvents: boolean;
  foreignFfi: boolean;
  nodeTest: boolean;
  tls: boolean;
  cipher: boolean;
  ecdh: boolean;
  argon2: boolean;
  mlkem: boolean;
  dh: boolean;
  pki: boolean;
  ed25519: boolean;
  x509: boolean;
  perfLoop: boolean;
  tlsCa: boolean;
  webcrypto: boolean;
  /** Intl over ICU (scr_intl.c, the ICU archive and its data file). */
  intl?: boolean;
}

interface EarlyExecutableCacheStamp {
  version: 2;
  key: string;
  frontend: FrontendInputSnapshot;
  files: {
    translationUnit: CachedExecutableFile;
    ir: CachedExecutableFile | null;
    executable: CachedExecutableFile | null;
    debugSymbols?: CachedExecutableFile;
  };
  nativeDependencies: NativeArtifactDependency[] | null;
  native: EarlyExecutableNativeFeatures;
  /** Every warning the build reported (SC6xxx divergences and performance
   * notes, SC8001/SC8020/SC8023 Node island notices, SC803x type patches),
   * which a cache hit repeats exactly. */
  warnings?: ScrDiagnostic[];
  /** The text the build's warnings were located in, for each file whose text
   * on disk differs from it (a JSX file the frontend rewrote), by path. A hit
   * frames a warning whose file is absent here from the file on disk. */
  warningSources?: Record<string, string>;
  /** The Node islands the build ran, which a cache hit reports again. */
  islands?: { packages: string[]; modules: string[] };
  /** Programs that call into Node.js: the libnode pack identity the build
   * recorded (EarlyExecutableCacheOptions.libnodeIdentity). */
  libnode?: string;
  /** How a --profile-use build's profile matched, which a cache hit reports. */
  profileMatch?: NativeProfileMatch;
  /** Whether the link that produced the executable applied the symbol ordering
   * file the program needed. CI fails a link that drops one, so its reader
   * must not restore an entry that recorded the drop. */
  symbolOrder?: NativeSymbolOrderState;
  /** The partitions the executable was linked from (native-codegen-core.ts
   * nativeBuildPartitions; one for a module small enough to stay whole, and
   * left out of a link of a single native object). Part of the entry rather
   * than of the key: the count follows from the cached translation unit, so a
   * hit can derive it again. */
  partitions?: number;
  integrity: string;
}

export interface EarlyExecutableCacheOptions {
  entryPath: string;
  outDir: string;
  outPath: string;
  emitIr: boolean;
  /** The digest of a module supplied without the frontend
   * (CompileOptions.fromModule); omitted for every other build. */
  moduleDigest?: string;
  sanitize: boolean;
  /** Omitted preserves historical cache keys; set when checked facts are
   * actively verified at run time. */
  verifyCheckedFacts?: true;
  backend: "llvm";
  /** Omitted is the historical release posture and preserves v1 keys. */
  optimization?: "dev" | "speed";
  /** Omitted retains the unstripped executable's historical cache key. */
  strip?: true;
  /** The dev build's debug info: line tables or locals too. Omitted is the
   * default, line tables. */
  debugInfo?: "full" | "line-tables";
  /** Omitted unless --strict is set: strict mode's own diagnostics (SC6107)
   * make its result a different build, so it is its own cache entry. */
  strict?: true;
  /** Omitted unless --static is set. */
  staticLink?: true;
  /** Omitted for the default Windows console subsystem. */
  windowsSubsystem?: "gui";
  /** Omitted unless --detached-exit is set. */
  detachedExit?: true;
  /** Omitted unless --stdout-buffering is set. */
  stdoutBuffering?: true;
  /** The identity of the libnode pack a program that calls into Node.js
   * records (node-islands/libnode.ts libnodeCacheKey), or undefined when the
   * build names none. Not part of the key: an entry of a program that calls
   * into Node records it, and a hit requires the same identity, so the pack
   * settings never change the key of a program that does not. */
  libnodeIdentity?: () => string | undefined;
  /** Omitted unless --large-pages is set. */
  largePages?: true;
  /** Omitted unless the build links without huge text (CompileOptions.hugeText). */
  noHugeText?: true;
  /** Omitted unless --exceptions=rare is set. */
  exceptions?: "rare";
  /** Omitted for the x86-64 baseline (`--target-cpu`). */
  targetCpu?: TargetCpu;
  /** Omitted for builds without runtime CPU dispatch. */
  cpuDispatch?: true;
  /** Omitted for a WASI module with its default SIMD128 target feature. */
  wasmSimd?: false;
  /** Omitted without --profile-generate/--profile-use; otherwise the
   * pattern, or the digest of the profile's bytes. */
  profile?: string;
  /** Omitted without a function layout; otherwise the digest of its bytes. */
  functionLayout?: string;
  /** Omitted for the tsgo checker; otherwise the tsc-ts executable's file
   * identity (frontend/ts7/checker-backend.ts checkerCacheIdentity). */
  checker?: string;
  /** Omitted unless SCRIPTC_YOUNG_NURSERY=1 (backend/young-nursery.ts). */
  youngNursery?: true;
  /** Omitted for the default tier policy (`--tier=auto`), which keeps the
   * keys it had. `static-only` refuses programs that `auto` compiles, so
   * its verdict must not be answered from an `auto` entry. */
  tier?: "static-only";
  /** Omitted unless SCRIPTC_HEAP_CENSUS is set (backend/llvm/heap-census.ts). */
  heapCensus?: true;
  npmStatic: readonly string[] | "auto" | null;
  /** Omitted without --define; otherwise its values as JSON. */
  define?: string;
  /** Omitted for the default Node island policy; else nodeIslandOptionsKey. */
  nodeIslands?: string;
  /** Omitted unless shape inference's overlay compiles the packages
   * (frontend/shape-inference). */
  shapeOverlay?: true;
  /** Omitted unless shape inference types the program's own JavaScript
   * (SCRIPTC_INFER_JS=1, frontend/js-inference.ts). */
  jsInference?: true;
  /** Omitted unless SCRIPTC_DEBUG_JS_IC_WAYS asks for an attribution build,
   * which emits a different number of inline cache ways
   * (backend/llvm/js-ic.ts). */
  jsIcWays?: 0 | 1 | 2;
  /** Omitted unless computed-access sites index integral numbers without
   * forming the property key (on by default; SCRIPTC_DYN_INDEX_FASTPATH=0
   * opts out) (backend/llvm/js-ic.ts). */
  dynIndexFastpath?: true;
  /** Raw manifest identity: path and bytes. Native archives remain under the
   * stricter native cache's independent dependency validation. */
  ffiProfile: { path: string; bytes: Uint8Array } | null;
  target: string;
  compiler: string[];
  nativeEnvironment: string;
  nodeVersion: string;
  implementation: string;
  implementationDependencies: CompilerImplementationDependency[];
}

export type EarlyExecutableRouteOptions = Omit<
  EarlyExecutableCacheOptions,
  "implementation" | "implementationDependencies" | "nativeEnvironment"
> & {
  /** Discovery waits until a complete payload and its frontend proof match. */
  nativeEnvironment: string | (() => Promise<string>);
};

interface EarlyExecutableRouteStamp {
  version: 2;
  key: string;
  implementation: string;
  nativeEnvironment: string;
  integrity: string;
}

interface EarlyExecutableImplementationProof {
  version: 1;
  implementation: string;
  dependencies: CompilerImplementationDependency[];
  integrity: string;
}

export interface EarlyExecutableCacheHit {
  llvmPath: string;
  irPath?: string;
  /** When the executable was not restored: private copies of the cached LLVM text and IR beside
   * llvmPath and irPath, which the build compiles from and installs at those names when it is done
   * (index.ts BuildSources). A restored executable needs no compile, and its files are installed at
   * llvmPath and irPath. */
  llvmSourcePath?: string;
  irSourcePath?: string;
  /** llvmPath (irPath) already holds the cached bytes: the build leaves it as it is. */
  llvmPathCurrent?: true;
  irPathCurrent?: true;
  /** True when the final executable was restored after native dependencies
   * validated. False restores only frontend artifacts and must call compileC. */
  executableRestored: boolean;
  native: EarlyExecutableNativeFeatures;
  frontend: FrontendInputSnapshot;
  /** The warnings the build reported, repeated on a hit. */
  warnings?: ScrDiagnostic[];
  /** The texts the build's warnings point into, for the files whose text on
   * disk differs from the text the warnings were located in (a JSX file the
   * frontend rewrote). A hit re-reads every other file. */
  warningSources?: Record<string, string>;
  /** The Node islands the build ran, repeated on a hit. */
  islands?: { packages: string[]; modules: string[] };
  /** How a --profile-use build's profile matched, reported again on a hit. */
  profileMatch?: NativeProfileMatch;
}

export interface EarlyExecutableCachePublish extends EarlyExecutableCacheHit {
  nativeDependencies?: NativeArtifactDependency[];
  /** Set when the link had a symbol ordering file to apply. */
  symbolOrder?: NativeSymbolOrderState;
  /** The partitions the native helper compiled, when the build divided the
   * module; omitted when it linked one object. */
  partitions?: number;
  /** The texts the build's warnings were located in, by file. The entry keeps
   * the ones that differ from the file on disk (a JSX file the frontend
   * rewrote), so a hit frames the warnings as the build did. */
  warningTexts?: ReadonlyMap<string, string>;
}

function isIslands(value: unknown): value is { packages: string[]; modules: string[] } {
  if (typeof value !== "object" || value === null) return false;
  const islands = value as Record<string, unknown>;
  return (
    Array.isArray(islands.packages) &&
    Array.isArray(islands.modules) &&
    [...islands.packages, ...islands.modules].every((item) => typeof item === "string")
  );
}

/** The build's warnings as its cache entry holds them: the JSON of the
 * diagnostics its warning sink produced. */
function isWarnings(value: unknown): value is ScrDiagnostic[] {
  return (
    Array.isArray(value) &&
    value.every((item) => {
      if (typeof item !== "object" || item === null) return false;
      const warning = item as Record<string, unknown>;
      const loc = warning.loc as Record<string, unknown> | undefined;
      return (
        typeof warning.code === "string" &&
        typeof warning.message === "string" &&
        typeof loc === "object" &&
        loc !== null &&
        typeof loc.file === "string" &&
        typeof loc.start === "number" &&
        typeof loc.end === "number"
      );
    })
  );
}

/** The texts a cache entry keeps for its warnings: one string per file, read
 * back as the map the frames render from. */
function isWarningSources(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((text) => typeof text === "string")
  );
}

function isProfileMatch(value: unknown): value is NativeProfileMatch {
  if (typeof value !== "object" || value === null) return false;
  const match = value as Record<string, unknown>;
  return ["annotated", "mismatched", "missing", "recovered", "unknownPartitions"].every((key) => {
    const count = match[key];
    return typeof count === "number" && Number.isInteger(count) && count >= 0;
  });
}

/** The keys a cached record always spells: the required keys of the link
 * features it is built from (executableNativeFeatures in index.ts), and
 * mutableBuffers, which the record spells where the link features leave it
 * out when off. */
const BOOLEAN_NATIVE_KEYS: readonly (keyof EarlyExecutableNativeFeatures)[] = [
  ...REQUIRED_LINK_FEATURES,
  "mutableBuffers",
];

function validNativeFeatures(value: unknown): value is EarlyExecutableNativeFeatures {
  return validSharedNativeFeatures<EarlyExecutableNativeFeatures>(
    value,
    BOOLEAN_NATIVE_KEYS,
    (native) =>
      (native.optimization === undefined ||
        native.optimization === "dev" ||
        native.optimization === "speed") &&
      (native.workers === undefined || typeof native.workers === "boolean") &&
      (native.youngNursery === undefined || typeof native.youngNursery === "boolean"),
  );
}

function validSymbolOrder(value: unknown): value is NativeSymbolOrderState {
  if (value === null || typeof value !== "object") return false;
  const order = value as Record<string, unknown>;
  return typeof order.required === "boolean" && typeof order.applied === "boolean";
}

function cacheKey(options: EarlyExecutableCacheOptions): string {
  const ffiParts: (string | Uint8Array)[] =
    options.ffiProfile === null
      ? ["<ffi-off>"]
      : [resolve(options.ffiProfile.path), options.ffiProfile.bytes];
  return sharedCacheKey("early-executable-v1", [
    resolve(options.entryPath),
    resolve(options.outDir),
    resolve(options.outPath),
    options.emitIr ? "emit-ir" : "no-ir",
    ...(options.moduleDigest === undefined ? [] : [`module:${options.moduleDigest}`]),
    options.sanitize ? "sanitize" : "plain",
    ...(options.verifyCheckedFacts ? ["verify-checked-facts"] : []),
    "static",
    options.backend,
    ...optimizationKeyParts(options.optimization),
    ...(options.debugInfo === undefined ? [] : [`debug-info:${options.debugInfo}`]),
    ...(options.strip ? ["strip"] : []),
    ...(options.strict ? ["strict"] : []),
    ...(options.staticLink ? ["static-link"] : []),
    ...(options.windowsSubsystem === "gui" ? ["windows-subsystem-gui"] : []),
    ...(options.detachedExit ? ["detached-exit"] : []),
    ...(options.stdoutBuffering ? ["stdout-buffering"] : []),
    ...(options.largePages ? ["large-pages"] : []),
    ...(options.noHugeText ? ["no-huge-text"] : []),
    ...(options.exceptions === "rare" ? ["exceptions-rare"] : []),
    ...targetCpuKeyParts(options.targetCpu),
    ...cpuDispatchKeyParts(options.cpuDispatch),
    ...wasmSimdKeyParts(options.wasmSimd),
    ...laneShapesKeyParts(laneShapesFromEnvironment()),
    ...(options.profile !== undefined ? [options.profile] : []),
    ...(options.functionLayout !== undefined ? [`layout:${options.functionLayout}`] : []),
    ...(options.checker !== undefined ? [`checker:${options.checker}`] : []),
    ...(options.youngNursery ? ["young-nursery"] : []),
    ...(options.tier === "static-only" ? ["tier-static-only"] : []),
    ...(options.nodeIslands !== undefined ? [`node-islands:${options.nodeIslands}`] : []),
    ...(options.heapCensus ? ["heap-census"] : []),
    ...(options.shapeOverlay ? ["shape-overlay"] : []),
    ...(options.jsInference ? ["js-inference"] : []),
    ...(options.jsIcWays !== undefined ? [`js-ic-ways:${options.jsIcWays}`] : []),
    ...(options.dynIndexFastpath ? ["dyn-index-fastpath"] : []),
    options.npmStatic === null
      ? "<npm-static-off>"
      : options.npmStatic === "auto"
        ? "<npm-static-auto>"
        : JSON.stringify(options.npmStatic),
    ...(options.define !== undefined ? [`define:${options.define}`] : []),
    options.target,
    options.compiler.join("\x1f"),
    options.nativeEnvironment,
    options.nodeVersion,
    options.implementation,
    ...ffiParts,
  ]);
}

function routeKey(options: Omit<EarlyExecutableRouteOptions, "nativeEnvironment">): string {
  const hash = createHash("sha256")
    .update("early-executable-route-v2\0")
    .update(compilerReleaseVersion())
    .update("\0")
    .update(compilerImplementationRoot())
    .update("\0")
    .update(resolve(options.entryPath))
    .update("\0")
    .update(resolve(options.outDir))
    .update("\0")
    .update(resolve(options.outPath))
    .update("\0")
    .update(options.emitIr ? "emit-ir" : "no-ir")
    .update("\0");
  if (options.moduleDigest !== undefined) hash.update(`module:${options.moduleDigest}\0`);
  hash.update(options.sanitize ? "sanitize" : "plain").update("\0");
  if (options.verifyCheckedFacts) hash.update("verify-checked-facts\0");
  hash.update("static").update("\0").update(options.backend).update("\0");
  for (const part of optimizationKeyParts(options.optimization)) hash.update(`${part}\0`);
  if (options.debugInfo !== undefined) hash.update(`debug-info:${options.debugInfo}\0`);
  if (options.strip) hash.update("strip\0");
  if (options.strict) hash.update("strict\0");
  if (options.staticLink) hash.update("static-link\0");
  if (options.windowsSubsystem === "gui") hash.update("windows-subsystem-gui\0");
  if (options.detachedExit) hash.update("detached-exit\0");
  if (options.stdoutBuffering) hash.update("stdout-buffering\0");
  if (options.largePages) hash.update("large-pages\0");
  if (options.noHugeText) hash.update("no-huge-text\0");
  if (options.exceptions === "rare") hash.update("exceptions-rare\0");
  for (const part of targetCpuKeyParts(options.targetCpu)) hash.update(`${part}\0`);
  for (const part of cpuDispatchKeyParts(options.cpuDispatch)) hash.update(`${part}\0`);
  for (const part of wasmSimdKeyParts(options.wasmSimd)) hash.update(`${part}\0`);
  for (const part of laneShapesKeyParts(laneShapesFromEnvironment())) hash.update(`${part}\0`);
  if (options.profile !== undefined) hash.update(`${options.profile}\0`);
  if (options.functionLayout !== undefined) hash.update(`layout:${options.functionLayout}\0`);
  if (options.checker !== undefined) hash.update(`checker:${options.checker}\0`);
  if (options.youngNursery) hash.update("young-nursery\0");
  if (options.tier === "static-only") hash.update("tier-static-only\0");
  if (options.nodeIslands !== undefined) hash.update(`node-islands:${options.nodeIslands}\0`);
  if (options.heapCensus) hash.update("heap-census\0");
  if (options.shapeOverlay) hash.update("shape-overlay\0");
  if (options.jsInference) hash.update("js-inference\0");
  if (options.jsIcWays !== undefined) hash.update(`js-ic-ways:${options.jsIcWays}\0`);
  if (options.dynIndexFastpath) hash.update("dyn-index-fastpath\0");
  hash
    .update(
      options.npmStatic === null
        ? "<npm-static-off>"
        : options.npmStatic === "auto"
          ? "<npm-static-auto>"
          : JSON.stringify(options.npmStatic),
    )
    .update("\0");
  if (options.define !== undefined) hash.update(`define:${options.define}\0`);
  hash
    .update(options.target)
    .update("\0")
    .update(options.compiler.join("\x1f"))
    .update("\0")
    .update(options.nodeVersion)
    .update("\0");
  if (options.ffiProfile === null) {
    hash.update("<ffi-off>");
  } else {
    hash.update(resolve(options.ffiProfile.path)).update("\0").update(options.ffiProfile.bytes);
  }
  return hash.digest("hex");
}

/** The two keys a build's cache entries are stored under: the entry's and
 * the route's (the launcher's shortcut to it). For tests of what the keys
 * cover; a build option that changes the verdict or the output must change
 * both. */
export function earlyExecutableCacheKeys(options: EarlyExecutableCacheOptions): {
  entry: string;
  route: string;
} {
  return { entry: cacheKey(options), route: routeKey(options) };
}

function routePath(
  root: string,
  options: Omit<EarlyExecutableRouteOptions, "nativeEnvironment">,
): string {
  return join(root, "early-exe-route", routeKey(options));
}

function nativeBuildMarkerPath(
  root: string,
  options: Omit<EarlyExecutableRouteOptions, "nativeEnvironment">,
): string {
  return join(root, "early-exe-native-build", routeKey(options));
}

/** Records that a build of the invocation `options` emitted its native program object, so the
 * native helper's partition cache holds its partitions. Unlike the route, the record does not
 * depend on the build publishing its executable. */
export async function recordEarlyExecutableNativeBuild(
  root: string | null,
  options: Omit<EarlyExecutableRouteOptions, "nativeEnvironment">,
): Promise<void> {
  if (root === null) return;
  const marker = nativeBuildMarkerPath(root, options);
  await mkdir(dirname(marker), { recursive: true, mode: 0o700 });
  await writeFile(marker, "", { mode: 0o600 });
}

/** Whether an earlier build of the invocation `options` recorded its native program object
 * (`recordEarlyExecutableNativeBuild`). False when there is no cache. */
export async function hasEarlyExecutableNativeBuild(
  root: string | null,
  options: Omit<EarlyExecutableRouteOptions, "nativeEnvironment">,
): Promise<boolean> {
  if (root === null) return false;
  return stat(nativeBuildMarkerPath(root, options)).then(
    (info) => info.isFile(),
    () => false,
  );
}

function routeIntegrity(stamp: Omit<EarlyExecutableRouteStamp, "integrity">): string {
  return createHash("sha256")
    .update("early-executable-route-stamp-v2\0")
    .update(JSON.stringify(stamp))
    .digest("hex");
}

function implementationProofPath(root: string, implementation: string): string {
  const install = createHash("sha256")
    .update("early-executable-install-v1\0")
    .update(compilerImplementationRoot())
    .digest("hex");
  return join(root, "early-exe-implementation", install, implementation);
}

function implementationProofIntegrity(
  proof: Omit<EarlyExecutableImplementationProof, "integrity">,
): string {
  return createHash("sha256")
    .update("early-executable-implementation-proof-v1\0")
    .update(JSON.stringify(proof))
    .digest("hex");
}

async function installCacheMetadata(source: string, destination: string): Promise<void> {
  await rename(source, destination).catch(async () => {
    // Windows does not replace an existing destination with rename(). Route
    // and implementation-proof files are republished on every full compile,
    // so use the same replacement fallback as the payload cache below.
    await rm(destination, { force: true });
    await rename(source, destination);
  });
}

function stampPath(root: string, options: EarlyExecutableCacheOptions): string {
  return sharedStampPath(root, "early-exe", cacheKey(options));
}

function stampIntegrity(stamp: Omit<EarlyExecutableCacheStamp, "integrity">): string {
  return sharedStampIntegrity("early-executable-stamp-v1", stamp);
}

function executableFrontendOutputExclusions(
  options: EarlyExecutableCacheOptions,
  backend: "llvm",
): ReturnType<typeof frontendOutputExclusions> {
  return frontendOutputExclusions(options, backend, "", [
    options.outPath,
    `${options.outPath}.dSYM`,
  ]);
}

/** Ordinary source/configuration edits are cheap misses before driver
 * discovery. Replay declaration-file bytes and resolution metadata in the
 * final complete proof instead of twice. */
function routedFrontendCandidate(frontend: FrontendInputSnapshot): FrontendInputSnapshot {
  return {
    ...frontend,
    probes: frontend.probes.filter(
      (probe) => probe.op === "file" && !/\.d\.(?:ts|mts|cts)$/.test(probe.path),
    ),
  };
}

async function fileMatches(
  destination: string,
  expectedDigest: string,
  expectedMode?: number,
): Promise<boolean> {
  try {
    if (expectedMode !== undefined) {
      const info = await stat(destination);
      if (!info.isFile() || (info.mode & 0o777) !== expectedMode) return false;
    }
    return digest(await readFile(destination)) === expectedDigest;
  } catch {
    return false;
  }
}

async function installExecutable(bytes: Uint8Array, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true });
  const tmp = join(
    dirname(destination),
    `.scriptc-exe-bin-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await writeFile(tmp, bytes, { mode: 0o600 });
    await chmod(tmp, 0o777 & ~process.umask());
    await rename(tmp, destination);
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

export async function readEarlyExecutableCache(
  root: string | null,
  options: EarlyExecutableCacheOptions,
): Promise<EarlyExecutableCacheHit | null> {
  return readExecutableCache(root, options);
}

async function readExecutableCache(
  root: string | null,
  options: EarlyExecutableCacheOptions,
  validateRoute?: () => Promise<boolean>,
): Promise<EarlyExecutableCacheHit | null> {
  if (root === null) return null;
  const path = stampPath(root, options);
  try {
    const stamp = JSON.parse(await readFile(path, "utf8")) as EarlyExecutableCacheStamp;
    const { integrity, ...unsigned } = stamp;
    if (
      stamp.version !== 2 ||
      stamp.key !== cacheKey(options) ||
      !validFrontendInputSnapshot(stamp.frontend) ||
      !validNativeFeatures(stamp.native) ||
      stamp.files?.translationUnit?.name !== "program.tu" ||
      !/^[0-9a-f]{64}$/.test(stamp.files.translationUnit.digest) ||
      (stamp.files.ir !== null &&
        (stamp.files.ir?.name !== "program.ir.json" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.ir.digest))) ||
      (stamp.files.executable !== null &&
        (stamp.files.executable?.name !== "program.bin" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.executable.digest))) ||
      (stamp.files.debugSymbols !== undefined &&
        (stamp.files.executable === null ||
          stamp.files.debugSymbols.name !== "program.dsym" ||
          !/^[0-9a-f]{64}$/.test(stamp.files.debugSymbols.digest))) ||
      (stamp.files.executable !== null &&
        needsDarwinDebugSymbols(
          options.target.split(":")[1] ?? "",
          options.optimization,
          options.strip,
        ) !==
          (stamp.files.debugSymbols !== undefined)) ||
      (stamp.files.executable === null) !== (stamp.nativeDependencies === null) ||
      (stamp.nativeDependencies !== null && !Array.isArray(stamp.nativeDependencies)) ||
      (stamp.partitions !== undefined &&
        (!Number.isInteger(stamp.partitions) || stamp.partitions < 1)) ||
      (stamp.symbolOrder !== undefined && !validSymbolOrder(stamp.symbolOrder)) ||
      (stamp.files.ir !== null) !== options.emitIr ||
      stampIntegrity(unsigned) !== integrity ||
      (stamp.native.nodeIsland === true &&
        (stamp.libnode ?? "") !== (options.libnodeIdentity?.() ?? "")) ||
      !frontendInputsStillMatch(
        validateRoute === undefined ? stamp.frontend : routedFrontendCandidate(stamp.frontend),
        executableFrontendOutputExclusions(options, stamp.native.backend),
      )
    )
      return null;

    // A link that dropped the symbol ordering file the program needed is a
    // warning outside CI and an error in it. CI must not answer such a build
    // from an entry a local link published, or the failure would never run:
    // the build relinks and reports it.
    if (
      stamp.files.executable !== null &&
      stamp.symbolOrder?.required === true &&
      !stamp.symbolOrder.applied &&
      runtimeSymbolOrderRequired()
    )
      return null;

    // Startup may defer driver discovery until the source/configuration proof
    // matches. A frontend-only entry cannot serve that route, so it should
    // fall through without probing a driver the full compiler will probe too.
    if (validateRoute !== undefined && stamp.files.executable === null) return null;
    const directory = dirname(path);
    const [translationUnit, ir, executable, debugSymbols] = await Promise.all([
      readCachedFile(
        join(directory, stamp.files.translationUnit.name),
        stamp.files.translationUnit.digest,
      ),
      stamp.files.ir === null
        ? Promise.resolve(null)
        : readCachedFile(join(directory, stamp.files.ir.name), stamp.files.ir.digest),
      stamp.files.executable === null
        ? Promise.resolve(null)
        : readCachedFile(
            join(directory, stamp.files.executable.name),
            stamp.files.executable.digest,
          ),
      stamp.files.debugSymbols === undefined
        ? Promise.resolve(null)
        : readCachedFile(
            join(directory, stamp.files.debugSymbols.name),
            stamp.files.debugSymbols.digest,
          ),
    ]);
    if (
      translationUnit === null ||
      (stamp.files.ir !== null && ir === null) ||
      (stamp.files.executable !== null && executable === null) ||
      (stamp.files.debugSymbols !== undefined && debugSymbols === null)
    )
      return null;
    // A module's partition count follows from its text and, above the size
    // that keeps it whole, the host's thread count (nativeProgramPartitions),
    // and the executable is linked from those partitions: one built for
    // another count is not the executable this host builds, so it is a miss.
    // A module small enough to stay one partition gets that count on every
    // host and keeps hitting, and so does one a --cpu-dispatch build keeps
    // whole (nativeBuildPartitions).
    if (
      stamp.partitions !== undefined &&
      stamp.partitions !==
        nativeBuildPartitions(translationUnit.length, {
          cpuDispatch: options.cpuDispatch === true,
          unoptimized: options.optimization === "dev",
        })
    )
      return null;

    if (validateRoute !== undefined) {
      if (!(await validateRoute())) return null;
      // The compiler proof is checked AFTER deferred discovery by the routed
      // reader. Recheck source/configuration bytes here too before restoring.
      if (
        !frontendInputsStillMatch(
          stamp.frontend,
          executableFrontendOutputExclusions(options, stamp.native.backend),
        )
      )
        return null;
    }
    // Validate the native proof before restoring frontend artifacts: replacing
    // a TU can update its output directory metadata, which is itself part of
    // compileC's same-output dependency snapshot.
    let executableRestored =
      executable !== null &&
      stamp.nativeDependencies !== null &&
      (await nativeArtifactDependenciesStillMatch(stamp.nativeDependencies)) &&
      // Recheck after hashing every dependency: a concurrent tool/runtime
      // update must not win the window immediately before installation.
      (await nativeArtifactDependenciesStillMatch(stamp.nativeDependencies));
    if (validateRoute !== undefined && !executableRestored) return null;
    const paths = outputPaths(options, stamp.native.backend);
    if (executableRestored) {
      try {
        if (debugSymbols !== null) await installDarwinDebugSymbols(debugSymbols, options.outPath);
        const expectedMode = 0o777 & ~process.umask();
        if (!(await fileMatches(options.outPath, stamp.files.executable!.digest, expectedMode))) {
          await installExecutable(executable!, options.outPath);
        }
        if (debugSymbols === null && options.target.split(":")[1] === "darwin") {
          await rm(`${options.outPath}.dSYM`, { recursive: true, force: true });
        }
      } catch {
        executableRestored = false;
      }
    }
    // A build that compiles from the cached translation unit compiles its own copy: a concurrent
    // build of another program with the same entry name may replace the shared names meanwhile.
    let llvmSourcePath: string | undefined;
    let irSourcePath: string | undefined;
    let llvmPathCurrent = false;
    let irPathCurrent = false;
    if (executableRestored) {
      if (!(await fileMatches(paths.llvmPath, stamp.files.translationUnit.digest)))
        await installBytes(translationUnit, paths.llvmPath);
      if (
        ir !== null &&
        stamp.files.ir !== null &&
        !(await fileMatches(paths.irPath, stamp.files.ir.digest))
      )
        await installBytes(ir, paths.irPath);
    } else {
      // The extension keeps clang reading the copy as LLVM IR rather than as a linker input.
      llvmSourcePath = `${privateSiblingPath(paths.llvmPath, "llvm")}.ll`;
      await installBytes(translationUnit, llvmSourcePath);
      llvmPathCurrent = await fileMatches(paths.llvmPath, stamp.files.translationUnit.digest);
      if (ir !== null && stamp.files.ir !== null) {
        irSourcePath = privateSiblingPath(paths.irPath, "ir");
        await installBytes(ir, irSourcePath);
        irPathCurrent = await fileMatches(paths.irPath, stamp.files.ir.digest);
      }
    }
    const now = new Date();
    await Promise.all(
      [
        path,
        join(directory, stamp.files.translationUnit.name),
        ...(stamp.files.ir === null ? [] : [join(directory, stamp.files.ir.name)]),
        ...(stamp.files.executable === null ? [] : [join(directory, stamp.files.executable.name)]),
        ...(stamp.files.debugSymbols === undefined
          ? []
          : [join(directory, stamp.files.debugSymbols.name)]),
      ].map((cachePath) => utimes(cachePath, now, now).catch(() => undefined)),
    );
    return {
      llvmPath: paths.llvmPath,
      native: stamp.native,
      executableRestored,
      frontend: stamp.frontend,
      ...(isWarnings(stamp.warnings) && stamp.warnings.length > 0
        ? { warnings: stamp.warnings }
        : {}),
      ...(isWarningSources(stamp.warningSources) ? { warningSources: stamp.warningSources } : {}),
      ...(isIslands(stamp.islands) ? { islands: stamp.islands } : {}),
      ...(isProfileMatch(stamp.profileMatch) ? { profileMatch: stamp.profileMatch } : {}),
      ...(ir === null ? {} : { irPath: paths.irPath }),
      ...(llvmSourcePath === undefined ? {} : { llvmSourcePath }),
      ...(irSourcePath === undefined ? {} : { irSourcePath }),
      ...(llvmPathCurrent ? { llvmPathCurrent: true as const } : {}),
      ...(irPathCurrent ? { irPathCurrent: true as const } : {}),
    };
  } catch {
    return null;
  }
}

/** Follow the exact-invocation route without hashing/importing the complete
 * compiler package. Source/configuration misses skip deferred driver discovery;
 * a hit still proves the current native environment before restoring output.
 * The route is only an index: the full payload key retains that environment. */
export async function readRoutedExecutableCache(
  root: string | null,
  options: EarlyExecutableRouteOptions,
): Promise<EarlyExecutableCacheHit | null> {
  if (root === null) return null;
  try {
    const routeFile = routePath(root, options);
    const route = JSON.parse(await readFile(routeFile, "utf8")) as EarlyExecutableRouteStamp;
    const { integrity, ...unsigned } = route;
    if (
      route.version !== 2 ||
      !/^[0-9a-f]{64}$/.test(route.key) ||
      !/^[0-9a-f]{64}$/.test(route.implementation) ||
      typeof route.nativeEnvironment !== "string" ||
      (typeof options.nativeEnvironment === "string" &&
        options.nativeEnvironment !== route.nativeEnvironment) ||
      routeIntegrity(unsigned) !== integrity
    )
      return null;
    const proofFile = implementationProofPath(root, route.implementation);
    const proof = JSON.parse(
      await readFile(proofFile, "utf8"),
    ) as EarlyExecutableImplementationProof;
    const { integrity: proofIntegrity, ...proofUnsigned } = proof;
    if (
      proof.version !== 1 ||
      proof.implementation !== route.implementation ||
      !Array.isArray(proof.dependencies) ||
      implementationProofIntegrity(proofUnsigned) !== proofIntegrity
    )
      return null;
    const complete: EarlyExecutableCacheOptions = {
      ...options,
      nativeEnvironment: route.nativeEnvironment,
      implementation: route.implementation,
      implementationDependencies: proof.dependencies,
    };
    if (cacheKey(complete) !== route.key) return null;
    const hit = await readExecutableCache(root, complete, async () => {
      const environment =
        typeof options.nativeEnvironment === "function"
          ? await options.nativeEnvironment()
          : options.nativeEnvironment;
      return (
        environment === route.nativeEnvironment &&
        (await compilerImplementationDependenciesStillMatch(proof.dependencies))
      );
    });
    if (hit?.executableRestored !== true) return null;
    const now = new Date();
    await Promise.all(
      [routeFile, proofFile].map((cachePath) => utimes(cachePath, now, now).catch(() => undefined)),
    );
    return hit;
  } catch {
    return null;
  }
}

/** Publish the lightweight lookup metadata for an already-validated payload.
 * Full-compiler cache hits call this as a repair path: route/proof files can be
 * evicted independently of the larger executable entry, and one fallback
 * lookup should make later CLI invocations lightweight again. */
export async function publishEarlyExecutableRoute(
  root: string | null,
  options: EarlyExecutableCacheOptions,
): Promise<void> {
  if (root === null) return;
  const proofDestination = implementationProofPath(root, options.implementation);
  const proofUnsigned: Omit<EarlyExecutableImplementationProof, "integrity"> = {
    version: 1,
    implementation: options.implementation,
    dependencies: options.implementationDependencies,
  };
  const proof: EarlyExecutableImplementationProof = {
    ...proofUnsigned,
    integrity: implementationProofIntegrity(proofUnsigned),
  };
  await mkdir(dirname(proofDestination), { recursive: true, mode: 0o700 });
  const proofTmp = `${proofDestination}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    await writeFile(proofTmp, `${JSON.stringify(proof)}\n`, { mode: 0o600 });
    await installCacheMetadata(proofTmp, proofDestination);
  } finally {
    await rm(proofTmp, { force: true }).catch(() => undefined);
  }

  const routeOptions: EarlyExecutableRouteOptions = options;
  const routeDestination = routePath(root, routeOptions);
  const routeUnsigned: Omit<EarlyExecutableRouteStamp, "integrity"> = {
    version: 2,
    key: cacheKey(options),
    implementation: options.implementation,
    nativeEnvironment: options.nativeEnvironment,
  };
  const route: EarlyExecutableRouteStamp = {
    ...routeUnsigned,
    integrity: routeIntegrity(routeUnsigned),
  };
  await mkdir(dirname(routeDestination), { recursive: true, mode: 0o700 });
  const routeTmp = `${routeDestination}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    await writeFile(routeTmp, `${JSON.stringify(route)}\n`, { mode: 0o600 });
    await installCacheMetadata(routeTmp, routeDestination);
  } finally {
    await rm(routeTmp, { force: true }).catch(() => undefined);
  }
}

/** The warning texts a cache entry keeps: the ones a hit cannot read back
 * from disk, because the frontend rewrote the file (its JSX) before the
 * warnings were located in it. */
async function changedWarningTexts(
  texts: ReadonlyMap<string, string> | undefined,
): Promise<Record<string, string>> {
  const changed: Record<string, string> = {};
  for (const [file, text] of texts ?? []) {
    let onDisk: string | null = null;
    try {
      onDisk = await readFile(file, "utf8");
    } catch {
      // A file that no longer exists cannot be re-read; the entry keeps the
      // text the warnings were located in.
    }
    if (onDisk !== text) changed[file] = text;
  }
  return changed;
}

export async function publishEarlyExecutableCache(
  root: string | null,
  options: EarlyExecutableCacheOptions,
  result: EarlyExecutableCachePublish,
): Promise<void> {
  if (root === null || !result.frontend.stable) return;
  const destination = dirname(stampPath(root, options));
  const parent = dirname(destination);
  const stage = join(
    parent,
    `.tmp-${basename(destination).slice(0, 12)}-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  try {
    await mkdir(stage, { recursive: true, mode: 0o700 });
    const publishFile = async (source: string, name: string): Promise<CachedExecutableFile> => {
      const target = join(stage, name);
      await copyFile(source, target);
      await chmod(target, 0o600);
      return { name, digest: digest(await readFile(target)) };
    };
    const publishExecutable =
      result.nativeDependencies === undefined || !result.executableRestored
        ? Promise.resolve(null)
        : publishFile(options.outPath, "program.bin");
    const [translationUnit, ir, executable] = await Promise.all([
      publishFile(result.llvmPath, "program.tu"),
      result.irPath === undefined
        ? Promise.resolve(null)
        : publishFile(result.irPath, "program.ir.json"),
      publishExecutable,
    ]);
    let debugSymbols: CachedExecutableFile | undefined;
    if (
      executable !== null &&
      needsDarwinDebugSymbols(
        options.target.split(":")[1] ?? "",
        options.optimization,
        options.strip,
      )
    ) {
      const bytes = await readDarwinDebugSymbols(options.outPath);
      await writeFile(join(stage, "program.dsym"), bytes, { mode: 0o600 });
      debugSymbols = { name: "program.dsym", digest: digest(bytes) };
    }
    if (
      !frontendInputsStillMatch(
        result.frontend,
        executableFrontendOutputExclusions(options, result.native.backend),
      )
    )
      return;
    const warningSources = await changedWarningTexts(result.warningTexts);
    const unsigned: Omit<EarlyExecutableCacheStamp, "integrity"> = {
      version: 2,
      key: cacheKey(options),
      frontend: result.frontend,
      files: {
        translationUnit,
        ir,
        executable,
        ...(debugSymbols === undefined ? {} : { debugSymbols }),
      },
      nativeDependencies: executable === null ? null : result.nativeDependencies!,
      ...(result.symbolOrder === undefined ? {} : { symbolOrder: result.symbolOrder }),
      native: result.native,
      ...(executable !== null && result.partitions !== undefined
        ? { partitions: result.partitions }
        : {}),
      ...(result.warnings === undefined || result.warnings.length === 0
        ? {}
        : { warnings: result.warnings }),
      ...(Object.keys(warningSources).length === 0 ? {} : { warningSources }),
      ...(result.islands === undefined ? {} : { islands: result.islands }),
      ...(result.native.nodeIsland === true ? { libnode: options.libnodeIdentity?.() ?? "" } : {}),
      ...(result.profileMatch === undefined ? {} : { profileMatch: result.profileMatch }),
    };
    const stamp: EarlyExecutableCacheStamp = { ...unsigned, integrity: stampIntegrity(unsigned) };
    await writeFile(join(stage, "stamp.json"), `${JSON.stringify(stamp)}\n`, { mode: 0o600 });
    await mkdir(destination, { recursive: true, mode: 0o700 });
    const install = async (name: string): Promise<void> => {
      const source = join(stage, name);
      const target = join(destination, name);
      await rename(source, target).catch(async () => {
        await rm(target, { force: true });
        await rename(source, target);
      });
    };
    await install(translationUnit.name);
    if (ir !== null) await install(ir.name);
    if (executable !== null) await install(executable.name);
    if (debugSymbols !== undefined) await install(debugSymbols.name);
    await install("stamp.json");
    await publishEarlyExecutableRoute(root, options);
  } finally {
    await rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}
