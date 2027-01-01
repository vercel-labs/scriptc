/** Runtime requirements derived from the lowered program, shared by compiler hosts. */
import { type IrModule } from "../ir/ir.js";
import {
  jsObjectModelFact,
  moduleRuntimeFeatures,
  type RuntimeFeatures,
} from "../ir/runtime-features.js";
import { hasForeignFfiCallback } from "./ffi-callbacks.js";
import type { NativeLinkFeatures } from "./native-link-info.js";
import { withRequiredLinkFeatures } from "./native-link-info-core.js";
import { youngNurseryRequested } from "./young-nursery.js";
import { observesStacks, uncaughtValuesAreNative } from "./stack-observations.js";

/** Whether a build hands the program's sources to the emitter
 * (LlvmTargetOptions.debugSources): `--optimization dev` without
 * `--strip`. Such a build keeps positions in its stack frames and passes
 * each checked conversion's position to its failure path. */
export function carriesDebugSources(
  optimization: "release" | "dev" | "speed" | undefined,
  strip: boolean | undefined,
): boolean {
  return optimization === "dev" && strip !== true;
}

/** `debugSources`: the build carries debug sources (carriesDebugSources),
 * so its checked conversions call the report of their failures. */
export function executableLinkFeatures(
  mod: IrModule,
  largePages = false,
  debugSources = false,
  coff = false,
  /** The module's runtime features when the caller already computed them
   * (the LLVM emitter does, in its one walk of the module). */
  knownRuntimeFeatures?: RuntimeFeatures,
): NativeLinkFeatures {
  const features = knownRuntimeFeatures ?? moduleRuntimeFeatures(mod);
  // A Node island can hand its own AbortSignal to any native receiver of one,
  // and a native signal then stands for it (scr_node_island_abort.c); a
  // FileHandle web stream reaches the stream machinery's signals too.
  // A message's `signal` is the only dynamic handle member whose dispatch
  // reaches the abort unit, and only node:http has one: the dynamic-read
  // facts select it only in a program that uses http.
  // The request body's Readable bridge (the SCR_HTTP_BODY_ITER build of
  // scr_http.c) is only linked when the program reaches an IncomingMessage's
  // Symbol.asyncIterator through a typed for-await over the message
  // (http.reqBodyStream). Nothing else reaches it: the checked-dynamic tier
  // answers no message's Symbol.asyncIterator, so a dynamic for-await or a
  // dynamic member read links no bridge.
  const httpBodyIter = features.httpBodyIter;
  // assert.ifError reaches the inspect unit's scr_insp_dyn through a pointer
  // the unit installs in this build only; without a call the dyn renderer
  // and the whole dyn tier drop out of a program that only logs records.
  const assertIfErrorDyn = features.assertIfErrorDyn;
  const abortSignal =
    features.abortSignal ||
    (features.httpSignal && features.http) ||
    (features.dynSignalKey && features.http) ||
    features.fsWebStream ||
    (features.nodeIsland && features.eventTarget);
  // The JavaScript object model build follows from its own fact or from the
  // facts that share its define (a BigInt view, a mutable buffer, a handle's
  // own properties). scr_json.c's object model build reads inherited
  // members through scr_dyn_inherited_read, which scr_dyn_invoke.c defines,
  // so the link carries that unit whichever fact named the object model.
  const jsObjectModel = jsObjectModelFact(features);
  // A feature that calls into another feature's units links those too
  // (LINK_FEATURE_REQUIREMENTS), whichever fact selected it.
  const linked = withRequiredLinkFeatures({
    ...(mod.workers ? { workers: true } : {}),
    ...(largePages ? { largePages: true } : {}),
    ...(debugSources && mod.lib === undefined ? { conversionTrace: true } : {}),
    ...(youngNurseryRequested() && mod.lib === undefined ? { youngNursery: true } : {}),
    regex: features.regex,
    copying: features.copying,
    textDecoderLegacy: features.legacyTextDecoder,
    bigintBytes: features.bigintBytes,
    fileHandle: features.fileHandle,
    fetch: features.fetch,
    ...(features.eventTarget || features.fsWebStream ? { eventTarget: true } : {}),
    ...(features.wasm ? { wasm: true } : {}),
    ...(features.wasmStreaming ? { wasmStreaming: true } : {}),
    ...(features.wasmJspi ? { wasmJspi: true } : {}),
    // A program that loads a Node-API addon: links scr_napi.c and exports
    // the napi_* ABI from the executable's dynamic symbol table.
    ...(features.napi ? { napi: true } : {}),
    ...(features.warningReplace ? { warningReplace: true } : {}),
    ...(features.promiseRejectDyn ? { promiseRejectDyn: true } : {}),
    ...(jsObjectModel ? { jsObjectModel: true } : {}),
    mutableBuffers: features.mutableBuffers,
    ...(features.fsFlags ? { fsFlags: true } : {}),
    ...(features.inspPromise ? { inspPromise: true } : {}),
    ...(features.fsExistsValue ? { fsExistsValue: true } : {}),
    ...(features.moduleCompileCache ? { moduleCompileCache: true } : {}),
    ...(features.sourceMap ? { sourceMap: true } : {}),
    ...(features.fnMemberProps ? { fnMemberProps: true } : {}),
    ...(features.fsBytesWrites ? { fsBytesWrites: true } : {}),
    ...(features.fspAsync ? { fspAsync: true } : {}),
    ...(features.strdecDyn ? { strdecDyn: true } : {}),
    ...(features.processExtras ? { processExtras: true } : {}),
    ...(features.streamWriteErrors ? { streamWriteErrors: true } : {}),
    ...(features.stdioObject ? { stdioObject: true } : {}),
    ...(features.ttyColors ? { ttyColors: true } : {}),
    ...(features.consoleOptions ? { consoleOptions: true } : {}),
    ...(features.streamPipeEvents ? { streamPipeEvents: true } : {}),
    ...(httpBodyIter ? { httpBodyIter: true } : {}),
    ...(assertIfErrorDyn ? { assertIfErrorDyn: true } : {}),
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
    assert: features.assert,
    inspect: features.inspect,
    dynInvoke: features.dynInvoke || features.fsWebStream || features.fsOpenAsBlob || jsObjectModel,
    ...(features.nativeProxy ? { nativeProxy: true } : {}),
    dc: features.dc,
    dynAsync: features.dynAsync,
    ...(features.promiseGeneric ? { promiseGeneric: true } : {}),
    ...(features.dynTier ? { dynTier: true } : {}),
    ...(!observesStacks(mod) &&
    uncaughtValuesAreNative(mod) &&
    !features.dynTier &&
    !features.dynAsync &&
    !features.nodeIsland &&
    mod.workers !== true
      ? { plainErrorHandling: true }
      : {}),
    ...(features.streamDyn ? { streamDyn: true } : {}),
    ...(features.handleProps ? { handleProps: true } : {}),
    ...(features.childLifecycle ? { childLifecycle: true } : {}),
    ...(features.processFeatures ? { processFeatures: true } : {}),
    // A child process an island made, in a native ChildProcess slot
    // (scr_node_island_child.c): a program with both islands and child_process.
    ...(features.nodeIsland && features.childProcess ? { islandChild: true } : {}),
    ...(features.childOptionExt ? { childOptionExt: true } : {}),
    ...(features.cluster ? { cluster: true } : {}),
    ...(features.spawnCaptureBytes ? { spawnCaptureBytes: true } : {}),
    ...(features.childErrorFields ? { childErrorFields: true } : {}),
    ...(features.childStreamFlow ? { childStreamFlow: true } : {}),
    ...(features.declAdopt ? { declAdopt: true } : {}),
    ...(features.typeOrigins ? { typeOrigins: true } : {}),
    ...(features.dynForAwait ? { dynForAwait: true } : {}),
    ...(features.dynArrayIter ? { dynArrayIter: true } : {}),
    ...(features.dynCollections ? { dynCollections: true } : {}),
    ...(features.dynIntegrityQueries ? { dynIntegrityQueries: true } : {}),
    ...(features.reflectProtoTarget ? { reflectProtoTarget: true } : {}),
    ...(features.classTestPrototype ? { classTestPrototype: true } : {}),
    ...(features.recordSourceDelete ? { recordSourceDelete: true } : {}),
    ...(features.recordViewFrozen ? { recordViewFrozen: true } : {}),
    ...(features.rejectionEvents || features.processEvents || features.nodeIsland
      ? { rejectionEvents: true }
      : {}),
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
    ...(features.webStreams || features.fsWebStream ? { webStreams: true } : {}),
    ...(features.fsWebStream ? { fsWebStream: true } : {}),
    ...(features.fsUtf8Stream ? { fsUtf8Stream: true } : {}),
    ...(features.webBodies ? { webBodies: true } : {}),
    ...(abortSignal ? { abortSignal: true } : {}),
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
    // Island code's signal and exit listeners join the events unit's
    // registries (scope-B NI-3).
    events: features.processEvents || features.nodeIsland === true,
    emitter: features.emitter,
    // util.inspect's function value carries
    // Symbol.for('nodejs.util.inspect.custom') (inspectFunctionValue) and
    // util.promisify consults Symbol.for('nodejs.util.promisify.custom')
    // (utilPromisify): both build their symbol in scr_symbol.c.
    symbol:
      features.symbol ||
      features.fsWebStream ||
      features.inspectFunctionValue === true ||
      features.utilPromisify === true ||
      features.http2,
    ...(features.fsOpenAsBlob ? { fsOpenAsBlob: true } : {}),
    bigint: features.bigint,
    ...(features.bigstats || features.fsOpenAsBlob ? { bigstats: true } : {}),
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
    watch: features.fsWatch || features.fsWatchEvents,
    watchFile: features.fsWatchFile,
    watchEvents: features.fsWatchEvents,
    foreignFfi: hasForeignFfiCallback(mod.ffiImports ?? []),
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
    // A TLS socket builds its peer-certificate object for tls.connect's
    // checkServerIdentity, so the x509 units ride the TLS feature.
    x509: features.x509 || features.tls,
    webcrypto: features.webcrypto,
    perfLoop: features.perfLoop,
    // The Proxy runtime's descriptor and set unit (scr_dyn_proxy_ops.c): the
    // emitted start-up installs its table, and the object model's object
    // spread and own-key enumeration reach a Proxy through it. A program that
    // compiles Proxy natively links the table too, whose entries are the same
    // native entry points the object model calls directly.
    ...(features.proxy ? { proxy: true } : {}),
    ...(features.urlPattern ? { urlPattern: true } : {}),
    ...(features.webSocket ? { webSocket: true } : {}),
    ...(features.icu ? { intl: true } : {}),
  });
  // COFF keeps scr_event_target.c's scr_dyn_invoke reference from the
  // retained events-helper functions (their COMDATs survive /OPT:REF), so a
  // Windows program that links the event-target unit links the dyn-invoke
  // unit too. ELF and Mach-O drop the unreachable caller and keep the
  // pay-for-use floor. dynInvoke requires no other unit.
  if (coff && linked.eventTarget) linked.dynInvoke = true;
  // COFF also keeps scr_async_dyn.c's process-listener introspection
  // functions (process.listenerCount, process.listeners and
  // process.removeAllListeners), which call the process event registries in
  // scr_events.c. A program that links that unit for any other reason
  // (util.parseArgs's dynamic values select the dyn-invoke unit, a held
  // http2 session type the async unit) keeps those functions on Windows, so
  // the events unit must link too. ELF and Mach-O drop the unreachable
  // callers and keep the pay-for-use floor. Every program that reaches the
  // functions selects the events unit with them (the PROCESS_EVENT lib fns).
  // The condition is scr_async_dyn.c's predicate in runtime-pack-matrix.mjs.
  if (
    coff &&
    (linked.dynAsync === true ||
      linked.dynInvoke === true ||
      linked.dc === true ||
      linked.fileHandle === true ||
      linked.fetch === true ||
      linked.nodeIsland === true ||
      linked.nodeTest === true ||
      linked.dnsResolve === true)
  )
    linked.events = true;
  // COFF keeps scr_perf.c's event-target callers as well: the timeline's
  // listener registration and its resource-timing tick call scr_et_*, and the
  // perf unit rides the async unit, so a program that links the async unit
  // for another reason (util's text styling links it for the styled
  // renderer) needs the event-target unit and the units it requires.
  if (coff && linked.dynAsync === true) linked.eventTarget = true;
  // COFF keeps every function of the fs write units too. scr_fs_path_value.c
  // has the untyped-descriptor write, which calls scr_fs_bytes_write.c, and
  // that unit has the checked-data options writes, which call
  // scr_fs_flags.c. A program that links the first unit of either pair for
  // another function (an untyped path, fs.promises.writeFile over a Buffer)
  // links the second on Windows. The pairs chain, so their order matters.
  if (coff && linked.fsPathValue === true) linked.fsBytesWrites = true;
  if (coff && linked.fsBytesWrites === true) linked.fsFlags = true;
  // The rules above add a unit after the requirement table ran, so it runs
  // once more over what they added.
  return withRequiredLinkFeatures(linked);
}
