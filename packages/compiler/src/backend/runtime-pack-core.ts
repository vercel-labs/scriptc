/** Runtime-pack schema and selection shared by compiler hosts. Filesystem
 * discovery, artifact verification and staging belong to the calling host. */
import { optimizationClass, type NativeOptimization } from "./optimization.js";
import type { NativeLinkFeatures } from "./native-link-info.js";
import { jsObjectModelFact } from "../ir/runtime-features.js";
import { RUNTIME_ABI_MARKER, RUNTIME_ABI_VERSION } from "./runtime-abi.js";
import type { NativeTargetSpec } from "./targets.js";

export const RUNTIME_PACK_SCHEMA = "scriptc.runtime-pack.v1" as const;
export const RUNTIME_PACK_FORMAT = 1 as const;

export type RuntimePredicate =
  | boolean
  | string
  | { all?: string[]; any?: string[]; not?: string[] };

export interface RuntimePackArtifact {
  path: string;
  sha256: string;
  size: number;
}

/** The sysroot files a link names explicitly. A glibc executable starts
 * through `Scrt1.o` and links the libc, libm, loader and resolv stubs, the
 * nonshared libc pieces and the static compiler-rt and unwinder archives; a
 * musl executable is static and starts through `crt1.o` or, when
 * position-independent, `rcrt1.o`. */
export type RuntimePackSysrootFileId =
  | "Scrt1.o"
  | "crt1.o"
  | "rcrt1.o"
  | "libSystem.tbd"
  | "crt2.obj"
  | "libmingw32.lib"
  | "zigc.lib"
  | "compiler_rt.lib"
  | "iphlpapi.lib"
  | "ws2_32.lib"
  | "advapi32.lib"
  | "bcrypt.lib"
  | "crypt32.lib"
  | "kernel32.lib"
  | "ntdll.lib"
  | "shell32.lib"
  | "user32.lib"
  | "api-ms-win-crt-conio-l1-1-0.lib"
  | "api-ms-win-crt-convert-l1-1-0.lib"
  | "api-ms-win-crt-environment-l1-1-0.lib"
  | "api-ms-win-crt-filesystem-l1-1-0.lib"
  | "api-ms-win-crt-heap-l1-1-0.lib"
  | "api-ms-win-crt-locale-l1-1-0.lib"
  | "api-ms-win-crt-math-l1-1-0.lib"
  | "api-ms-win-crt-multibyte-l1-1-0.lib"
  | "api-ms-win-crt-private-l1-1-0.lib"
  | "api-ms-win-crt-process-l1-1-0.lib"
  | "api-ms-win-crt-runtime-l1-1-0.lib"
  | "api-ms-win-crt-stdio-l1-1-0.lib"
  | "api-ms-win-crt-string-l1-1-0.lib"
  | "api-ms-win-crt-time-l1-1-0.lib"
  | "api-ms-win-crt-utility-l1-1-0.lib"
  | "libc.so.6"
  | "libm.so.6"
  | "libld.so.2"
  | "libresolv.so.2"
  | "libc_nonshared.a"
  | "libc.a"
  | "libcompiler_rt.a"
  | "libzigc.a"
  | "libunwind.a";

export interface RuntimePackSysrootFile extends RuntimePackArtifact {
  id: RuntimePackSysrootFileId;
}

/** The C library files a bundled link uses, built for this pack's target and
 * C library floor. `interpreter` is the program interpreter a dynamic glibc
 * executable names. */
export interface RuntimePackSysroot {
  libc: "glibc" | "musl" | "darwin" | "ucrt";
  /** The C library release the files are built for ("2.34", "1.2"). */
  version: string;
  interpreter?: string;
  files: RuntimePackSysrootFile[];
}

export interface RuntimePackVariant extends RuntimePackArtifact {
  id: string;
  when: Record<string, boolean>;
  defines: string[];
}

interface RuntimePackUnit {
  source: string;
  predicate: RuntimePredicate;
  variants: RuntimePackVariant[];
}

interface RuntimePackArchive extends RuntimePackArtifact {
  id: "libregexp" | "zlib" | "brotli" | "zstd" | "mbedtls" | "icu" | "mlkem";
  predicate: RuntimePredicate;
}

export type RuntimePackMode =
  | "executable"
  | "library"
  | "library-thread"
  | "library-host-loop"
  | "library-thread-host-loop";
export type RuntimePackFlavor =
  | "release"
  | "dev"
  | "speed"
  | "library-release"
  | "library-dev"
  | "library-thread-release"
  | "library-thread-dev"
  | "library-host-loop-release"
  | "library-host-loop-dev"
  | "library-thread-host-loop-release"
  | "library-thread-host-loop-dev";

interface RuntimePackFlavorManifest {
  optimization: "-O2" | "-O0";
  runtime_units: RuntimePackUnit[];
}

export interface RuntimePackManifest {
  schema: typeof RUNTIME_PACK_SCHEMA;
  format: typeof RUNTIME_PACK_FORMAT;
  package: string;
  version: string;
  /** The tree the pack was built from, recorded by the pack builder. The
   * compiler cites it when the pack cannot serve a feature the program
   * needs (SC3002), so a stale pack reads as one instead of as a bug. */
  built_from?: { commit: string; date: string; dirty: boolean };
  target: {
    name: NativeTargetSpec["name"];
    llvm_triple: NativeTargetSpec["llvmTriple"];
    architecture: NativeTargetSpec["architecture"];
    object_format: NativeTargetSpec["objectFormat"];
    minimum_os: NativeTargetSpec["minimumOs"];
  };
  runtime_abi: { version: number; marker: string };
  compiler: { command: string; identity: string; target: string };
  macros: {
    executable: string[];
    excluded: string[];
    sanitizer: "external-toolchain-required";
  };
  flavors: Partial<Record<RuntimePackFlavor, RuntimePackFlavorManifest>>;
  archives: RuntimePackArchive[];
  /** Files the linked executable needs at RUN time rather than at link time,
   * installed beside it on every build. ICU's data file (icudt78l.dat, 11.1
   * MiB) is the only one; Intl programs copy it, every other program links
   * neither ICU nor its data. */
  data?: RuntimePackArtifact[];
  /** C headers under one include root (`<root>/unicode/*.h`): the ICU C API
   * headers scr_intl.c includes, which a sanitized build compiles that unit
   * against (native/sanitizer.ts). Only a pack that ships ICU lists them. */
  headers?: RuntimePackArtifact[];
  /** The startup files, C library stubs and static archives a link can use
   * without a system compiler. Optional: a pack built without Zig has none,
   * and bundled linking falls back to the external driver there. */
  sysroot?: RuntimePackSysroot;
  system_libraries: { name: string; predicate: RuntimePredicate }[];
  licenses: { path: string; license: string }[];
}

export interface RuntimeFeatureSet extends NativeLinkFeatures {
  /** The tty color-depth tables: the stream object's getColorDepth/
   * hasColors, a Console built with inspectOptions/colorMode, or the console
   * unit itself, which the inspect unit links and whose colorMode and table
   * cells read the tables. */
  ttyColorTables?: boolean;
  workers: boolean;
  youngNursery: boolean;
  eventTarget: boolean;
  wasm: boolean;
  wasmStreaming: boolean;
  /** The WebAssembly stack-switching build of scr_wasm.c: a program that
   * uses WebAssembly.Suspending, WebAssembly.promising or SuspendError. */
  wasmJspi: boolean;
  dynTier: boolean;
  streamDyn: boolean;
  handleProps: boolean;
  childLifecycle: boolean;
  processFeatures: boolean;
  islandChild: boolean;
  childOptionExt: boolean;
  cluster: boolean;
  spawnCaptureBytes: boolean;
  childErrorFields: boolean;
  childStreamFlow: boolean;
  declAdopt: boolean;
  typeOrigins: boolean;
  conversionTrace: boolean;
  dynForAwait: boolean;
  dynArrayIter: boolean;
  dynCollections: boolean;
  dynIntegrityQueries: boolean;
  reflectProtoTarget: boolean;
  classTestPrototype: boolean;
  recordSourceDelete: boolean;
  recordViewFrozen: boolean;
  genBind: boolean;
  genReceiver: boolean;
  ints: boolean;
  recordSourceGet: boolean;
  tracebacks: boolean;
  floatDigits: boolean;
  arrJoinStr: boolean;
  eventsOnceSignal: boolean;
  mime: boolean;
  sqlite: boolean;
  largePages: boolean;
  webStreams: boolean;
  webBodies: boolean;
  abortSignal: boolean;
  utilTiming: boolean;
  utilMarkPromiseAsHandled: boolean;
  utilTraceSigInt: boolean;
  dynBuffer: boolean;
  fsPathValue: boolean;
  builtinValues: boolean;
  /** A standard library prototype object read as a value in a JavaScript
   * source (scr_dyn_stdlib_prototype.c). */
  stdlibPrototypeValue?: boolean;
  /** DataView.prototype read as a value in a JavaScript source
   * (scr_data_view_proto.c). */
  dataViewPrototypeValue?: boolean;
  /** A computed read of the global object, or `… in globalThis`
   * (scr_global_host_absent.c). */
  hostAbsentGlobals?: boolean;
  /** A runtimeFence that stands for a deferred diagnostic
   * (scr_deferred_fence.c). */
  deferredFence?: boolean;
  /** `fn.constructor = value` on a function value (scr_dyn_fn_own.c). */
  functionOwnWrite?: boolean;
  /** Array.prototype's generic algorithms over array-likes
   * (scr_dyn_array_like.c). */
  arrayLikeDispatch?: boolean;
  /** A builtin prototype method as a function value (String's trim family,
   * RegExp's exec/test/toString; scr_dyn_builtin_methods.c). */
  builtinMethodValue?: boolean;
  computedRequire: boolean;
  warningReplace: boolean;
  promiseRejectDyn: boolean;
  /** The uncaught-exception path needs no checked-dynamic support (plain
   * build of scr_exception.c). */
  plainErrorHandling?: boolean;
  /** The JavaScript object model build (t262-da §J): the runtime code every
   * feature reached only from JavaScript sources shares, the
   * SCR_JS_OBJECT_MODEL build of the units those features touch. Implies
   * dynTier. */
  jsObjectModel: boolean;
  /** The ArrayBuffer views registry (scr_js_buffers.c): selected when a
   * JavaScript source resizes, grows or detaches an ArrayBuffer. */
  mutableBuffers?: boolean;
  /** The program's write completion callbacks take the error argument:
   * the SCR_STREAM_WRITE_ERRORS build of the stream unit. */
  streamWriteErrors: boolean;
  /** The program holds a process output stream as a value: with Node
   * islands, scr_node_island_stdio.c and the SCR_NODE_ISLAND_STDIO build of
   * scr_node_island.c. */
  stdioObject: boolean;
  /** The program names a terminal color method of a process stream it
   * holds: scr_tty_colors.c and the SCR_TTY_COLORS build of the events
   * unit. */
  ttyColors: boolean;
  /** The program pipes or unpipes a stream: scr_stream_pipe_events.c. */
  streamPipeEvents: boolean;
  /** An fs stream's options can hold a `signal`: the SCR_FS_STREAM_SIGNAL
   * build of the fs stream unit. */
  fsStreamSignal: boolean;
  nodeIsland: boolean;
  brotli: boolean;
  zstd: boolean;
  moduleNamespace: boolean;
  moduleNamespaceDyn: boolean;
  primitiveWrapper: boolean;
  iteratorProto: boolean;
  nativeFetch: boolean;
  /** The program links scr_async_dyn.c, the one unit that makes a promise
   * adapter: it selects the scr_map.c build whose checked-dynamic key of a
   * boxed promise is the identity cell the adapters share. */
  dynPromiseKeys: boolean;
  abortSignalOnly: boolean;
  netEffective: boolean;
  httpEffective: boolean;
  tlsEffective: boolean;
  tlsCaEffective: boolean;
  zlibEffective: boolean;
}

export class RuntimePackError extends Error {
  constructor(
    message: string,
    readonly code: "missing" | "invalid" | "unsupported",
    readonly hint?: string,
  ) {
    super(message);
    this.name = "RuntimePackError";
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validPredicate(value: unknown): value is RuntimePredicate {
  if (typeof value === "boolean" || typeof value === "string") return true;
  const item = object(value);
  if (item === null) return false;
  const keys = Object.keys(item);
  if (keys.some((key) => key !== "all" && key !== "any" && key !== "not")) return false;
  return (
    keys.length > 0 &&
    keys.every(
      (key) =>
        Array.isArray(item[key]) &&
        (item[key] as unknown[]).every((feature) => typeof feature === "string"),
    )
  );
}

function validBuiltFrom(value: unknown): boolean {
  const item = object(value);
  return (
    item !== null &&
    typeof item.commit === "string" &&
    item.commit.length > 0 &&
    typeof item.date === "string" &&
    typeof item.dirty === "boolean"
  );
}

function validArtifact(value: unknown): value is RuntimePackArtifact {
  const item = object(value);
  return (
    item !== null &&
    typeof item.path === "string" &&
    !item.path.startsWith("/") &&
    !item.path.split(/[\\/]/).includes("..") &&
    validDigest(item.sha256) &&
    typeof item.size === "number" &&
    Number.isInteger(item.size) &&
    item.size >= 0
  );
}

const SYSROOT_FILE_IDS: readonly RuntimePackSysrootFileId[] = [
  "Scrt1.o",
  "crt1.o",
  "rcrt1.o",
  "libSystem.tbd",
  "crt2.obj",
  "libmingw32.lib",
  "zigc.lib",
  "compiler_rt.lib",
  "iphlpapi.lib",
  "ws2_32.lib",
  "advapi32.lib",
  "bcrypt.lib",
  "crypt32.lib",
  "kernel32.lib",
  "ntdll.lib",
  "shell32.lib",
  "user32.lib",
  "api-ms-win-crt-conio-l1-1-0.lib",
  "api-ms-win-crt-convert-l1-1-0.lib",
  "api-ms-win-crt-environment-l1-1-0.lib",
  "api-ms-win-crt-filesystem-l1-1-0.lib",
  "api-ms-win-crt-heap-l1-1-0.lib",
  "api-ms-win-crt-locale-l1-1-0.lib",
  "api-ms-win-crt-math-l1-1-0.lib",
  "api-ms-win-crt-multibyte-l1-1-0.lib",
  "api-ms-win-crt-private-l1-1-0.lib",
  "api-ms-win-crt-process-l1-1-0.lib",
  "api-ms-win-crt-runtime-l1-1-0.lib",
  "api-ms-win-crt-stdio-l1-1-0.lib",
  "api-ms-win-crt-string-l1-1-0.lib",
  "api-ms-win-crt-time-l1-1-0.lib",
  "api-ms-win-crt-utility-l1-1-0.lib",
  "libc.so.6",
  "libm.so.6",
  "libld.so.2",
  "libresolv.so.2",
  "libc_nonshared.a",
  "libc.a",
  "libcompiler_rt.a",
  "libzigc.a",
  "libunwind.a",
];

function validSysroot(value: unknown): value is RuntimePackSysroot {
  const sysroot = object(value);
  if (
    sysroot === null ||
    (sysroot.libc !== "glibc" &&
      sysroot.libc !== "musl" &&
      sysroot.libc !== "darwin" &&
      sysroot.libc !== "ucrt") ||
    typeof sysroot.version !== "string" ||
    sysroot.version === "" ||
    (sysroot.interpreter !== undefined && typeof sysroot.interpreter !== "string") ||
    !Array.isArray(sysroot.files) ||
    sysroot.files.length === 0
  )
    return false;
  const ids = new Set<string>();
  return sysroot.files.every((raw) => {
    const file = object(raw);
    if (
      !validArtifact(raw) ||
      typeof file?.id !== "string" ||
      !SYSROOT_FILE_IDS.includes(file.id as RuntimePackSysrootFileId) ||
      ids.has(file.id)
    )
      return false;
    ids.add(file.id);
    return true;
  });
}

export function parseRuntimePackManifest(value: unknown): RuntimePackManifest {
  const manifest = object(value);
  const target = object(manifest?.target);
  const abi = object(manifest?.runtime_abi);
  const compiler = object(manifest?.compiler);
  const macros = object(manifest?.macros);
  const flavors = object(manifest?.flavors);
  const validFlavor = (value: unknown, optimization: string): boolean => {
    const flavor = object(value);
    return (
      flavor?.optimization === optimization &&
      Array.isArray(flavor.runtime_units) &&
      flavor.runtime_units.every((raw) => {
        const unit = object(raw);
        return (
          typeof unit?.source === "string" &&
          validPredicate(unit.predicate) &&
          Array.isArray(unit.variants) &&
          unit.variants.length > 0 &&
          unit.variants.every((variantRaw) => {
            const variant = object(variantRaw);
            const when = object(variant?.when);
            return (
              validArtifact(variantRaw) &&
              typeof variant?.id === "string" &&
              when !== null &&
              Object.values(when).every((entry) => typeof entry === "boolean") &&
              Array.isArray(variant.defines) &&
              variant.defines.every((entry) => typeof entry === "string")
            );
          })
        );
      })
    );
  };
  if (
    manifest?.schema !== RUNTIME_PACK_SCHEMA ||
    manifest.format !== RUNTIME_PACK_FORMAT ||
    typeof manifest.package !== "string" ||
    typeof manifest.version !== "string" ||
    (manifest.built_from !== undefined && !validBuiltFrom(manifest.built_from)) ||
    !isRuntimePackTarget(target) ||
    abi?.version !== RUNTIME_ABI_VERSION ||
    abi.marker !== RUNTIME_ABI_MARKER ||
    typeof compiler?.command !== "string" ||
    typeof compiler.identity !== "string" ||
    compiler.target !== target?.llvm_triple ||
    !Array.isArray(macros?.executable) ||
    !macros.executable.every((entry) => typeof entry === "string") ||
    !Array.isArray(macros.excluded) ||
    !macros.excluded.every((entry) => typeof entry === "string") ||
    macros.sanitizer !== "external-toolchain-required" ||
    flavors === null ||
    Object.keys(flavors).length === 0 ||
    Object.keys(flavors).some(
      (name) =>
        ![
          "release",
          "dev",
          "speed",
          "library-release",
          "library-dev",
          "library-thread-release",
          "library-thread-dev",
          "library-host-loop-release",
          "library-host-loop-dev",
          "library-thread-host-loop-release",
          "library-thread-host-loop-dev",
        ].includes(name),
    ) ||
    ((flavors.release !== undefined || flavors.dev !== undefined) &&
      (!validFlavor(flavors.release, "-O2") || !validFlavor(flavors.dev, "-O0"))) ||
    // The speed flavor is an optional companion of the executable flavors.
    (flavors.speed !== undefined && flavors.release === undefined) ||
    Object.entries(flavors).some(
      ([name, flavor]) => !validFlavor(flavor, name.endsWith("dev") ? "-O0" : "-O2"),
    ) ||
    !Array.isArray(manifest.archives) ||
    !manifest.archives.every((raw) => {
      const archive = object(raw);
      return (
        validArtifact(raw) && typeof archive?.id === "string" && validPredicate(archive.predicate)
      );
    }) ||
    (manifest.data !== undefined &&
      (!Array.isArray(manifest.data) || !manifest.data.every(validArtifact))) ||
    (manifest.headers !== undefined &&
      (!Array.isArray(manifest.headers) || !manifest.headers.every(validArtifact))) ||
    (manifest.sysroot !== undefined && !validSysroot(manifest.sysroot)) ||
    !Array.isArray(manifest.system_libraries) ||
    !manifest.system_libraries.every((raw) => {
      const library = object(raw);
      return typeof library?.name === "string" && validPredicate(library.predicate);
    }) ||
    !Array.isArray(manifest.licenses) ||
    !manifest.licenses.every((raw) => {
      const license = object(raw);
      return typeof license?.path === "string" && typeof license.license === "string";
    })
  )
    throw new RuntimePackError(
      "installed runtime-pack.json is malformed or incompatible",
      "invalid",
    );
  return manifest as unknown as RuntimePackManifest;
}

function isRuntimePackTarget(target: Record<string, unknown> | null): boolean {
  return (
    target !== null &&
    typeof target.name === "string" &&
    typeof target.llvm_triple === "string" &&
    (target.architecture === "arm64" ||
      target.architecture === "x64" ||
      target.architecture === "wasm32") &&
    (target.object_format === "macho" ||
      target.object_format === "elf" ||
      target.object_format === "coff" ||
      target.object_format === "wasm") &&
    typeof target.minimum_os === "string"
  );
}

export function effectiveRuntimeFeatures(
  features: NativeLinkFeatures,
  _env: NodeJS.ProcessEnv = process.env,
): RuntimeFeatureSet {
  const nativeFetch = features.fetch;
  const netEffective = features.net || nativeFetch;
  const httpEffective = features.http || nativeFetch;
  const tlsEffective = features.tls || nativeFetch;
  const tlsCaEffective = features.tlsCa || tlsEffective;
  // scr_tls.c builds its peer-certificate object for tls.connect's
  // checkServerIdentity through scr_tls_x509.c (and scr_x509.c), so every
  // effective TLS link carries the x509 feature.
  const x509Effective = features.x509 || tlsEffective;
  // The JavaScript object model build (t262-da §J): the features reached only
  // from JavaScript sources OR into one define and one runtime feature, so
  // their migrations share one build of each unit they touch instead of one
  // build column per feature.
  const jsObjectModel = jsObjectModelFact(features);
  // A Node island can hand its own AbortSignal to any native receiver of
  // one, and a native signal then stands for it (scr_node_island_abort.c):
  // a program with islands and a receiver links the signal unit too.
  const abortSignal =
    features.abortSignal === true ||
    (features.nodeIsland === true && features.eventTarget === true);
  return {
    ...features,
    x509: x509Effective,
    workers: features.workers === true,
    staticLink: features.staticLink === true,
    youngNursery: features.youngNursery === true,
    eventTarget: features.eventTarget === true,
    wasm: features.wasm === true,
    wasmStreaming: features.wasmStreaming === true,
    wasmJspi: features.wasmJspi === true,
    // The JavaScript object model build's code is the dynamic tier's, so a
    // program with it links the dynamic-tier units too.
    dynTier: features.dynTier === true || jsObjectModel,
    // scr_json.c's object model build (and scr_dyn_handle_props.c) reads a
    // descriptor's inherited members through scr_dyn_inherited_read, which
    // scr_dyn_invoke.c defines. A program can reach the object model through
    // a JavaScript-only fact (a mutable buffer, a BigInt view, a handle's own
    // properties) with no dyn feature of its own, so the object model links
    // the dyn-invoke unit whichever fact named it.
    dynInvoke: features.dynInvoke === true || jsObjectModel,
    streamDyn: features.streamDyn === true,
    handleProps: features.handleProps === true,
    childLifecycle: features.childLifecycle === true,
    processFeatures: features.processFeatures === true,
    islandChild: features.islandChild === true,
    childOptionExt: features.childOptionExt === true,
    cluster: features.cluster === true,
    spawnCaptureBytes: features.spawnCaptureBytes === true,
    childErrorFields: features.childErrorFields === true,
    childStreamFlow: features.childStreamFlow === true,
    declAdopt: features.declAdopt === true,
    typeOrigins: features.typeOrigins === true,
    conversionTrace: features.conversionTrace === true,
    dynForAwait: features.dynForAwait === true,
    dynArrayIter: features.dynArrayIter === true,
    dynCollections: features.dynCollections === true,
    dynIntegrityQueries: features.dynIntegrityQueries === true,
    reflectProtoTarget: features.reflectProtoTarget === true,
    classTestPrototype: features.classTestPrototype === true,
    recordSourceDelete: features.recordSourceDelete === true,
    recordViewFrozen: features.recordViewFrozen === true,
    genBind: features.genBind === true,
    genReceiver: features.genReceiver === true,
    ints: features.ints === true,
    recordSourceGet: features.recordSourceGet === true,
    tracebacks: features.tracebacks === true,
    floatDigits: features.floatDigits === true,
    arrJoinStr: features.arrJoinStr === true,
    eventsOnceSignal: features.eventsOnceSignal === true,
    mime: features.mime === true,
    sqlite: features.sqlite === true,
    napi: features.napi === true,
    largePages: features.largePages === true,
    webStreams: features.webStreams === true,
    webBodies: features.webBodies === true,
    abortSignal,
    utilTiming: features.utilTiming === true,
    utilMarkPromiseAsHandled: features.utilMarkPromiseAsHandled === true,
    utilTraceSigInt: features.utilTraceSigInt === true,
    dynBuffer: features.dynBuffer === true,
    fsPathValue: features.fsPathValue === true,
    builtinValues: features.builtinValues === true,
    stdlibPrototypeValue: features.stdlibPrototypeValue === true,
    dataViewPrototypeValue: features.dataViewPrototypeValue === true,
    hostAbsentGlobals: features.hostAbsentGlobals === true,
    deferredFence: features.deferredFence === true,
    functionOwnWrite: features.functionOwnWrite === true,
    // The Proxy implementation build of scr_json.c (scr_dyn_proxy.c).
    nativeProxy: features.nativeProxy === true,
    arrayLikeDispatch: features.arrayLikeDispatch === true,
    builtinMethodValue: features.builtinMethodValue === true,
    computedRequire: features.computedRequire === true,
    warningReplace: features.warningReplace === true,
    promiseRejectDyn: features.promiseRejectDyn === true,
    plainErrorHandling: features.plainErrorHandling === true,
    jsObjectModel,
    mutableBuffers: features.mutableBuffers === true,
    bigintBytes: features.bigintBytes === true,
    streamWriteErrors: features.streamWriteErrors === true,
    stdioObject: features.stdioObject === true,
    ttyColors: features.ttyColors === true,
    // The tty color-depth tables: the stream object's color methods, a
    // Console built with inspectOptions/colorMode reading colorMode 'auto',
    // or the console unit, which the inspect unit links and which reads the
    // tables wherever it answers colorMode and inspects table cells.
    ttyColorTables:
      (features.events === true && features.ttyColors === true) ||
      features.consoleOptions === true ||
      features.inspect === true,
    streamPipeEvents: features.streamPipeEvents === true,
    fsStreamSignal: features.fsStreamSignal === true,
    nodeIsland: features.nodeIsland === true,
    brotli: features.brotli === true,
    zstd: features.zstd === true,
    moduleNamespace: features.moduleNamespace === true,
    moduleNamespaceDyn: features.moduleNamespaceDyn === true,
    primitiveWrapper: features.primitiveWrapper === true,
    iteratorProto: features.iteratorProto === true,
    nativeFetch,
    // The predicate of scr_async_dyn.c in runtime-pack-matrix.mjs.
    dynPromiseKeys:
      features.dynAsync ||
      features.dynInvoke ||
      features.dc ||
      features.fileHandle ||
      nativeFetch ||
      features.nodeIsland === true ||
      features.nodeTest ||
      // A promise inspection reads a rejected promise's reason through the
      // unit, so a program whose only checked-dynamic promise work is the
      // inspection links it and needs the map build that keys a boxed
      // promise by its adapter's identity cell.
      features.inspPromise === true ||
      // The stub resolver settles its promise results through the unit.
      features.dnsResolve,
    // The fetch unit has AbortController and AbortSignal; scr_abort.c is
    // the same implementation without the fetch transport.
    abortSignalOnly: abortSignal && !nativeFetch,
    netEffective,
    httpEffective,
    tlsEffective,
    tlsCaEffective,
    zlibEffective: features.zlib || nativeFetch,
  };
}

export function evaluateRuntimePredicate(predicate: RuntimePredicate, features: object): boolean {
  const values = features as Record<string, boolean>;
  if (typeof predicate === "boolean") return predicate;
  if (typeof predicate === "string") return values[predicate] === true;
  return (
    (predicate.all?.every((name) => values[name] === true) ?? true) &&
    (predicate.any?.some((name) => values[name] === true) ?? true) &&
    (predicate.not?.every((name) => values[name] !== true) ?? true)
  );
}

function selectVariant(unit: RuntimePackUnit, features: RuntimeFeatureSet): RuntimePackVariant {
  const matches = unit.variants.filter((variant) =>
    Object.entries(variant.when).every(
      ([name, expected]) => features[name as keyof RuntimeFeatureSet] === expected,
    ),
  );
  matches.sort(
    (a, b) => Object.keys(b.when).length - Object.keys(a.when).length || a.id.localeCompare(b.id),
  );
  const selected = matches[0];
  if (selected === undefined) {
    throw new RuntimePackError(`runtime pack has no variant for ${unit.source}`, "invalid");
  }
  if ((features.workers === true) !== selected.defines.includes("SCR_WORKERS")) {
    throw new RuntimePackError(
      `runtime pack has an incompatible thread-state variant for ${unit.source}; reinstall the matching runtime package`,
      "invalid",
    );
  }
  return selected;
}

/** Validate package and target identity before selecting any native input. */
export function validateRuntimePackIdentity(
  manifest: RuntimePackManifest,
  packageName: string | undefined,
  packageVersion: string | undefined,
  target: NativeTargetSpec,
  compilerVersion: string,
): void {
  if (
    packageName !== target.runtimePackPackage ||
    manifest.package !== target.runtimePackPackage ||
    packageVersion !== compilerVersion ||
    manifest.version !== compilerVersion
  ) {
    throw new RuntimePackError(
      `runtime pack version mismatch: expected ${target.runtimePackPackage}@${compilerVersion}, found package ${packageName}@${packageVersion} with manifest ${manifest.package}@${manifest.version}`,
      "invalid",
    );
  }
  // A component target links the core target's pack: its manifest names the
  // core target (wasm32-wasip2 -> wasm32-wasi), and every other identity
  // field comes from the same spec spread.
  if (
    manifest.target.name !== (target.runtimePackTargetName ?? target.name) ||
    manifest.target.llvm_triple !== target.llvmTriple ||
    manifest.target.architecture !== target.architecture ||
    manifest.target.object_format !== target.objectFormat ||
    manifest.target.minimum_os !== target.minimumOs
  )
    throw new RuntimePackError(`runtime pack does not support target ${target.name}`, "invalid");
}

export interface RuntimePackArtifacts {
  features: RuntimeFeatureSet;
  /** Selected unit variants. */
  runtime: RuntimePackArtifact[];
  archives: RuntimePackArtifact[];
  /** Files to install beside the executable (ICU's data file for Intl). */
  data: RuntimePackArtifact[];
  /** The pack's sysroot when it ships one (Linux packs built with Zig). */
  sysroot?: RuntimePackSysroot;
  systemLibraries: string[];
}

/** The manifest flavor a posture links. Speed selects the executable `speed`
 * flavor when the pack ships one (size-for-speed runtime objects) and the
 * release flavor otherwise; library modes have no speed flavor and link
 * their release objects. */
export function runtimePackFlavorKey(
  manifest: RuntimePackManifest,
  optimization: NativeOptimization,
  mode: RuntimePackMode = "executable",
): RuntimePackFlavor {
  const optimized = optimizationClass(optimization);
  if (mode === "library") return optimized === "release" ? "library-release" : "library-dev";
  if (mode === "library-thread")
    return optimized === "release" ? "library-thread-release" : "library-thread-dev";
  if (mode === "library-host-loop")
    return optimized === "release" ? "library-host-loop-release" : "library-host-loop-dev";
  if (mode === "library-thread-host-loop")
    return optimized === "release"
      ? "library-thread-host-loop-release"
      : "library-thread-host-loop-dev";
  if (optimization === "speed" && manifest.flavors.speed !== undefined) return "speed";
  return optimized;
}

/** The warning for a build that asks for the speed posture from a pack that
 * ships no `speed` flavor: it links the release runtime objects instead
 * (runtimePackFlavorKey), which costs run time. Null when the pack has the
 * flavor or the build is a library one, where speed is not a posture. The
 * pack gains the flavor when it is built on a host that has the LLVM codegen
 * helper (runtime-pack-common/scripts/build.mjs). */
export function speedFlavorFallbackWarning(
  manifest: RuntimePackManifest,
  optimization: NativeOptimization,
  mode: RuntimePackMode = "executable",
): string | null {
  if (mode !== "executable" || optimization !== "speed" || manifest.flavors.speed !== undefined)
    return null;
  return (
    `scriptc: warning: --optimization=speed, but runtime pack ${manifest.package}@${manifest.version} ` +
    `has no "speed" flavor; linking its release runtime objects instead, which costs run time. ` +
    `Build the pack on a host with the LLVM codegen helper ` +
    `(packages/llvm-linux-x64-gnu/bin/scriptc-llvm-codegen, or name one with SCRIPTC_LLVM_CODEGEN) ` +
    `to include the flavor.\n`
  );
}

/** Pack directories whose speed-flavor fallback has been reported, so a build
 * that selects more than once prints it once. */
const reportedSpeedFallbacks = new Set<string>();

/** Print the speed-flavor fallback warning for one selection, once per pack
 * directory. The caller passes the warning it computed (or read from a stored
 * selection), so a build that skips the manifest still reports it. */
export function reportSpeedFlavorFallback(root: string, warning: string | null): void {
  if (warning === null || reportedSpeedFallbacks.has(root)) return;
  reportedSpeedFallbacks.add(root);
  process.stderr.write(warning);
}

/** The units a flavor links for `features`, each with its selected
 * variant. Variants of one unit can share an artifact file (the pack stores
 * identical objects once), so a variant is identified by its unit and id,
 * not by its path. */
export function selectedRuntimeUnits(
  flavor: RuntimePackFlavorManifest,
  features: RuntimeFeatureSet,
): { source: string; variant: RuntimePackVariant }[] {
  return flavor.runtime_units
    .filter((unit) => evaluateRuntimePredicate(unit.predicate, features))
    .map((unit) => ({ source: unit.source, variant: selectVariant(unit, features) }));
}

/** Selection is deterministic and independent of installation paths. Both
 * hosts verify and privately stage exactly these artifacts before linking. */
export function selectRuntimePackArtifacts(
  manifest: RuntimePackManifest,
  requested: NativeLinkFeatures,
  flavor: NativeOptimization,
  env: NodeJS.ProcessEnv = process.env,
  mode: RuntimePackMode = "executable",
): RuntimePackArtifacts {
  const features = effectiveRuntimeFeatures(requested, env);
  if (features.workers && (mode !== "executable" || manifest.target.object_format === "wasm"))
    throw new RuntimePackError("worker threads require a native static executable", "unsupported");
  const key = runtimePackFlavorKey(manifest, flavor, mode);
  const selectedFlavor = manifest.flavors[key];
  if (selectedFlavor === undefined)
    throw new RuntimePackError(
      `runtime pack has no ${key} flavor; reinstall the matching runtime package`,
      "invalid",
    );
  // Intl wants a pack that can answer it: one that links the ICU objects it
  // builds (linux-x64-gnu), or one whose host carries ICU and the pack's data
  // (macos-arm64). Say so instead of linking a program whose scr_intl.c
  // references would go undefined.
  if (
    features.intl === true &&
    !selectedFlavor.runtime_units.some((unit) => unit.source === "scr_intl.c")
  ) {
    const provenance = manifest.built_from;
    const built =
      provenance === undefined
        ? "built from an unrecorded revision"
        : provenance.date.length > 0
          ? `built from ${provenance.commit} on ${provenance.date}${provenance.dirty ? " (with uncommitted changes)" : ""}`
          : `built from ${provenance.commit}${provenance.dirty ? " (with uncommitted changes)" : ""}`;
    throw new RuntimePackError(
      `the ${manifest.target.name} runtime pack ${built} has no Intl support: it carries no ICU, and only the linux-x64-gnu, macos-arm64 and macos-x64 runtime packs (@scriptc/runtime-linux-x64-gnu, @scriptc/runtime-darwin-arm64, @scriptc/runtime-darwin-x64) provide Intl`,
      "unsupported",
      `Intl needs an ICU the pack can reach: linux-x64-gnu builds it into the pack, and the macOS packs use the one macOS ships with the pack's own data file. Windows' system ICU is an older release than Node's, so Intl there stays a refusal. Intl is reached here through the import graph (possibly a dependency's), not necessarily at this site: build for x86_64-linux-gnu, arm64-apple-macos or x86_64-apple-macos with the matching runtime package, or remove the Intl use from the program's graph. scriptc coverage lists the Intl members a program reaches.`,
    );
  }
  return {
    features,
    runtime: selectedRuntimeUnits(selectedFlavor, features).map(({ variant }) => variant),
    archives: manifest.archives.filter((archive) =>
      evaluateRuntimePredicate(archive.predicate, features),
    ),
    // ICU's data file is 11.1 MiB: only a program that links ICU installs it.
    data: features.intl === true ? (manifest.data ?? []) : [],
    ...(manifest.sysroot === undefined ? {} : { sysroot: manifest.sysroot }),
    systemLibraries: manifest.system_libraries
      .filter((entry) => evaluateRuntimePredicate(entry.predicate, features))
      .map((entry) => entry.name),
  };
}
