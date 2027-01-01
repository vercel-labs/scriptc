import {
  BIGINT_BYTES_NAMES,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrModule,
  type IrRecordShape,
  type IrStmt,
  type IrType,
  type IrUnionDef,
} from "./ir.js";
import type { IrLibFn } from "./builtin-signatures.js";
import {
  isDirentShape,
  recordHandleCodecClass,
  RUNTIME_EMITTER_CLASS,
  RUNTIME_EVENT_CLASS,
  RUNTIME_EVENT_TARGET_CLASS,
  RUNTIME_STREAM_CLASSES,
} from "./ir.js";
import { everyModuleNode, everyStmtList } from "./traverse.js";
import { isDeferredDiagnosticFence } from "./deferred-fence.js";
import { eachNodeOfKinds, type IrNodeIndex } from "./node-index.js";
import { JsIcSites, hasJsIcSite } from "./js-ic.js";
import { TEXT_DECODER_STREAM_CLASS } from "./webstream-classes.js";

const DYN_BUFFER_NUM_METHODS: ReadonlySet<string> = new Set(
  ["read", "write"].flatMap((rw) => [
    ...["UInt", "Uint"].flatMap((u) =>
      ["8", "16LE", "16BE", "32LE", "32BE"].map((w) => `${rw}${u}${w}`),
    ),
    ...[
      "Int8",
      "Int16LE",
      "Int16BE",
      "Int32LE",
      "Int32BE",
      "FloatLE",
      "FloatBE",
      "DoubleLE",
      "DoubleBE",
    ].map((n) => `${rw}${n}`),
  ]),
);

/** The variable-width and BigInt reads and writes, which
 * scr_dyn_invoke_buffer_wide runs. */
const DYN_BUFFER_WIDE_METHODS: readonly string[] = ["read", "write"].flatMap((rw) => [
  ...["UIntLE", "UIntBE", "UintLE", "UintBE", "IntLE", "IntBE"].map((n) => `${rw}${n}`),
  ...["BigUInt64", "BigUint64", "BigInt64"].flatMap((n) => [`${rw}${n}LE`, `${rw}${n}BE`]),
]);

/** The Buffer.prototype members scr_dyn_invoke_buffer refuses on Buffer
 * receivers besides running the named ones: the per-encoding slices and
 * writes, and inspect. */
const DYN_BUFFER_FAMILY_METHODS: readonly string[] = [
  ...["ascii", "base64", "base64url", "latin1", "hex", "ucs2", "utf8"].flatMap((enc) => [
    `${enc}Slice`,
    `${enc}Write`,
  ]),
  "inspect",
];

/** The scr_bytes_dyn.c entry, one per method family, that a checked-dynamic
 * call of a Buffer.prototype method name routes to: the fixed-width reads and
 * writes (both "UInt" and "Uint" spellings), the variable-width and BigInt
 * ones, write, fill, toString, the searches, and the other Buffer-only
 * members. Each runs the method on a Buffer receiver and gives any other
 * receiver the ordinary dispatch. */
export const DYN_BUFFER_METHODS: ReadonlyMap<string, string> = new Map([
  ...[...DYN_BUFFER_NUM_METHODS].map((m): [string, string] => [m, "scr_dyn_invoke_buffer_num"]),
  ...DYN_BUFFER_WIDE_METHODS.map((m): [string, string] => [m, "scr_dyn_invoke_buffer_wide"]),
  ["write", "scr_dyn_invoke_buffer_write"],
  ["fill", "scr_dyn_invoke_buffer_fill"],
  ["toString", "scr_dyn_invoke_buffer_to_string"],
  ...["indexOf", "lastIndexOf", "includes"].map((m): [string, string] => [
    m,
    "scr_dyn_invoke_buffer_search",
  ]),
  ...[
    "toJSON",
    "equals",
    "compare",
    "copy",
    "swap16",
    "swap32",
    "swap64",
    ...DYN_BUFFER_FAMILY_METHODS,
  ].map((m): [string, string] => [m, "scr_dyn_invoke_buffer"]),
]);

const DYN_ASYNC_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  // A typed promise's resolve function given a promise (scr_resolve_adopt,
  // beside the checked-dynamic resolution it shares its target box with).
  "promise.adopt",
  // DEP0040 rides the dyn-async unit's warning machinery.
  "async.awaitDyn",
  // So does SlowBuffer's DEP0030.
  "buffer.slowBuffer",
  // The handle property table adopts child thenables through the dyn-async
  // unit.
  "handle.propsInstall",
  "child.propsResolve",
  "crypto.native",
  // The crypto global's object extends crypto.native's.
  "webcrypto.object",
  // Web streams settle their promises with dyn values.
  "webstream.class",
  "webstream.from",
  "webstream.tee",
  "webstream.instanceOf",
  "webstream.install",
  "dyn.promiseAll",
  "dyn.promiseAllSettled",
  "dyn.promiseAny",
  "dyn.promiseResolve",
  "assert.rejectsValue",
  // A promise boxed as a weak collection's key (scr_dyn_new_promise).
  "weakMap.promiseKey",
  // Formatting a checked-dynamic value from a retained snapshot boxes any
  // promise it holds (scr_dyn_new_promise, scr_dyn_promise_resolve).
  "insp.formatSnapshot",
  // sqlite.backup answers a promise minted by the dyn-async unit.
  "sqlite.backup",
  "disposable.asyncStackNew",
  "disposable.asyncStackIs",
  "disposable.asyncStackUseCallback",
  "disposable.asyncStackUseFallback",
  // The generic Promise statics build and settle their capability's promise
  // with dyn values (scr_dyn_new_promise, scr_dyn_promise_resolve).
  "promise.genericStatic",
  "fs.callbackCall",
  "fsp.cp",
  "fs.cpSync",
  "fs.callbackGlob",
  "fs.callbackValue",
  "process.deprecationFlag",
  // process.finalization reports its ExperimentalWarnings through this
  // unit's deferred warning queue.
  "process.finalization",
  "process.execve",
  "process.emit",
  "process.emitSignal",
  "process.emitError",
  "process.emitWarning",
  "process.emitWarningText",
  "process.offMultipleResolves",
  "process.offRejectionHandled",
  "process.offUncaughtException",
  "process.offUnhandledRejection",
  "process.offWarning",
  "process.onMultipleResolves",
  "process.onRejectionHandled",
  "process.onUncaughtException",
  "process.prependUncaughtException",
  "process.onUnhandledRejection",
  "process.onWorker",
  "process.offWorker",
  // The process listener introspection entry points live in this unit (they
  // dispatch to scr_events.c's signal/exit registries and these families);
  // naming one links both units so the calls need no weak references.
  "process.listeners",
  "process.listenerCount",
  "process.removeAllListeners",
  "process.removeAllListenersAll",
  "process.onWarning",
  "process.setDeprecationFlag",
  "process.setEmitWarning",
  // The uncaught-exception capture callback rides the same dispatch and
  // teardown machinery as the uncaughtException listeners.
  "process.hasUncaughtCapture",
  "process.setUncaughtCapture",
  "punycode.warn",
  // The require() form of the same report, which scr_async_dyn.c queues on
  // the next tick.
  "punycode.warnDeferred",
  // DEP0005 for the deprecated Buffer constructor.
  "buffer.deprecation",
  // DEP0094 for assert.fail's deprecated multi-argument form.
  "assert.failDeprecation",
  // util.aborted answers a checked-dynamic promise, and so do the
  // functions util.debounce and util.throttle return.
  "util.aborted",
  "util.debounce",
  "util.throttle",
  // util.markPromiseAsHandled reads the checked-dynamic promise box.
  "util.markPromiseAsHandled",
  "timers.immediatePromise",
  // A timer callback bound to its handle as `this`.
  "timers.thisCallback",
  // The performance timeline (scr_perf.c, linked with this unit for its
  // MaxPerformanceEntryBufferExceededWarning).
  "perf.clearMarks",
  "perf.clearMeasures",
  "perf.entries",
  "perf.entryDetail",
  "perf.entryDuration",
  "perf.entryKeep",
  "perf.entryName",
  "perf.entryRef",
  "perf.entryStart",
  "perf.entryType",
  "perf.mark",
  "perf.measure",
  // Resource timing entries and their buffer (scr_perf.c).
  "perf.resourceMark",
  "perf.resourceClear",
  "perf.resourceBufferSize",
  "perf.addListener",
  "perf.onHandlerSet",
  "perf.entryResourceNum",
  "perf.entryResourceStr",
  // new PerformanceMark and the PerformanceObserver family: their
  // callbacks run from an immediate (scr_perf.c).
  "perf.markNew",
  "perf.observerNew",
  "perf.observerObserve",
  "perf.observerDisconnect",
  "perf.observerTake",
  "perf.listEntries",
  // performance.timerify: the wrapper, its entry and the options histogram
  // (scr_perf.c; a program that only wraps a function still needs it).
  "perf.timerify",
  // Blob and File (scr_blob.c, linked with this unit, which boxes their
  // reads as dyn promises).
  "als.bindCallbackDyn",
  "als.disable",
  "als.enterWith",
  "als.exitRun",
  "als.get",
  "als.name",
  "als.new",
  "als.newOptions",
  "als.run",
  "als.snapshot",
  // The async_hooks hook registry and execution-id core (same unit: its
  // callbacks cross as checked-dynamic values).
  "ah.createHook",
  "ah.createHookParts",
  "ah.disable",
  "ah.providers",
  "ah.enable",
  "ah.executionId",
  "ah.executionResource",
  "ah.triggerId",
  // The RunScope handle withScope answers, and AsyncResource's registry
  // with its bound functions.
  "als.withScope",
  "ar.asyncId",
  "ar.newEmitter",
  "ar.bind",
  "ar.bindStatic",
  "ar.emitDestroy",
  "ar.new",
  "ar.runInScope",
  "ar.triggerAsyncId",

  // trace_events.Tracing handles (same unit: the checked-dynamic handle
  // table and the registry).
  "te.createTracing",
  "te.getEnabledCategories",
  "blob.arrayBuffer",
  "blob.bytes",
  "blob.fileNew",
  "blob.is",
  "blob.new",
  "blob.slice",
  "blob.text",
  // buffer.resolveObjectURL rebuilds a Blob handle from a registration.
  "buffer.resolveObjectURL",
  "dc.chanBindStore",
  "dc.chanBindStoreDyn",
  "dc.chanRunStores",
  "dc.chanUnbindStore",
  "util.callbackify",
  "util.promisifyDyn",
  "util.debuglog",
  "util.deprecate",
  "util.diff",
  "util.extend",
  "util.inherits",
  "util.inheritsPrototype",
  "util.isArrayDeprecated",
  "util.styleText",
]);

/** The libCalls that enter AsyncLocalStorage stores (RuntimeFeatures
 * asyncContext). */
const ASYNC_CONTEXT_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "als.enterWith",
  "als.exitRun",
  "als.run",
  // withScope installs a store exactly as enterWith does; a program whose
  // only store comes from it schedules its timers and completion callbacks
  // through the *_als entry points like any other store establishment.
  "als.withScope",
  // AsyncResource's calls run program code in the resource's context, so the
  // scheduling they do carries that context too.
  "ar.bind",
  "ar.bindStatic",
  "ar.runInScope",
  "dc.chanBindStore",
  "dc.chanBindStoreDyn",
  "dc.chanRunStores",
  // getTestContext() reads the test runner's entry in the same snapshot.
  "test.context",
  "test.hasContext",
]);

const LEGACY_URL_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "url.domainToASCII",
  "url.domainToUnicode",
  "url.legacyClass",
  "url.legacyFormat",
  "url.legacyParse",
  "url.legacyResolve",
]);

const UTIL_CALLABLE_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "util.callbackify",
  "util.debuglog",
  "util.deprecate",
  "util.diff",
  "util.extend",
  "util.inherits",
  "util.inheritsPrototype",
  "util.isArrayDeprecated",
]);

/** Entry points that link the regex unit: the regex and glob matchers (fs.glob's walk compiles its patterns with the glob matcher), and readline's terminal unit (scr_readline_tty.c), which measures with the regex unit's stripVTControlCharacters. */
const REGEX_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "dyn.nativeRegexIs",
  "fs.callbackGlob",
  "fs.globSync",
  "fs.globTypesSync",
  "fsp.globError",
  "fsp.globStrings",
  "fsp.globTypes",
  "path.matchesGlob",
  "path.win32MatchesGlob",
  // `slice.index` / `slice.input` on a match-slice-typed value reads the
  // match source through scr_regex_result_prop.
  "regex.resultProp",
  "regexp.escape",
  "rl.cursorPos",
  "rl.keypressStdin",
  "rl.keypressStream",
  "stdin.onKeypress",
  "util.stripVTControlCharacters",
]);

/** TextDecoder entry points over the legacy encodings. */
const LEGACY_TEXT_DECODER_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "text.decodeLegacy",
  "text.decodeLegacyOptions",
  "text.decodeStream",
]);

/** Whether a dgram createSocket call can read an options record (and with
 * it options.signal): the checked-dynamic view of an untyped value, or of
 * a boxed value that is not the bare type string. */
export function dgramCreateReadsSignal(arg: IrExpr | undefined): boolean {
  if (arg === undefined) return false;
  if (arg.kind !== "dynFrom") return true;
  return arg.value.type.kind !== "string";
}

/** Signal-taking readline, stream and timers/promises entry points, which register abort listeners. */
const ABORT_SIGNAL_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  // The typed AbortSignal/AbortController member calls run on the signal's
  // EventTarget core, so they select the event-target unit with the abort
  // unit.
  "abort.controllerSignal",
  "abort.controllerAbort",
  "abort.signalAborted",
  "abort.signalReason",
  "abort.signalOnAbort",
  "abort.signalOnAbortSet",
  "abort.signalThrowIfAborted",
  "abort.signalAddEventListener",
  "abort.signalRemoveEventListener",
  "abort.signalDispatchEvent",
  "abort.anyArray",
  "events.onceSignal",
  "events.onceAny",
  "fileHandle.createReadStreamSignal",
  "fileHandle.createWriteStreamSignal",
  "fs.createReadStreamSignal",
  "fs.createWriteStreamSignal",
  "http.clientSignal",
  // The net entries that read a signal option at run time (the socket and
  // server close on abort through events.addAbortListener).
  "net.connectDyn",
  "net.connectDynCb",
  "net.listenDyn",
  "net.listenDynCb",
  "http.requestDyn",
  "http.requestDynCb",
  "https.requestDyn",
  "https.requestDynCb",
  "https.requestFnDyn",
  "https.requestFnDynCb",
  "http.requestUrlDyn",
  "http.requestUrlDynCb",
  "https.requestUrlDyn",
  "https.requestUrlDynCb",
  "rl.createSignal",
  "rl.questionAsyncSignal",
  "sp.finishedOptsSignal",
  "sp.pipelineOptsSignal",
  "stream.addAbortSignal",
  "stream.addAbortSignalFn",
  "stream.finishedOptsSignal",
  "tp.schedulerWaitSignal",
  "tp.setImmediateSignal",
  "tp.setTimeoutSignal",
]);

/** Entry points that link the stream unit (with STREAM_LIB_PREFIXES). */
const STREAM_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "webstream.toWebReadable",
  "webstream.toWebReadableDyn",
  "webstream.toWebReadableOpts",
  "webstream.toWebReadableDynOpts",
  "webstream.writableFromWeb",
  "webstream.writableFromWebOpts",
  "webstream.writableToWeb",
  "webstream.writableToWebDyn",
  "webstream.toWebDuplex",
  "webstream.toWebDuplexDyn",
  "readable.iterator",
  "webstream.duplexFromWeb",
  "webstream.duplexFromWebOpts",
  "stream.getDefaultHwm",
  "stream.setDefaultHwm",
  "child.stdioStream",
  "stream.chunkDone",
  "stream.objectMode",
  "stream.decodeStrings",
  "stream.optionValues",
  "stream.checkEncodingOption",
  "stream.duplexFromGen",
  "stream.duplexFromGenNoSource",
  "stream.duplexFromDyn",
  "stream.composeStageDyn",
  "stream.composeTailDyn",
  "stream.duplexFromPromise",
  "stream.duplexFromAsyncFn",
  "stream.duplexFromAsyncFnNoSource",
  "stream.duplexFromGenSignal",
  "stream.duplexFromAsyncFnSignal",
  "fetch.readableFromWeb",
  "stream.duplexifyReadable",
  "stream.duplexifyWritable",
  "stream.duplexifyPair",
  "stream.duplexifyPairHalf",
  "stream.duplexPair",
  "stream.wrap",
  "stream.wrapDyn",
  "console.bind",
  "crypto.hashStream",
  "crypto.hashStreamPiped",
  "fileHandle.createReadStream",
  "fileHandle.createReadStreamSignal",
  "fileHandle.createWriteStream",
  "fileHandle.createWriteStreamSignal",
  "fs.streamIs",
  "fs.streamIsDyn",
  "fs.createReadStream",
  "fs.createReadStreamSignal",
  "fs.createWriteStream",
  "fs.createWriteStreamSignal",
  "rl.inputFromDyn",
  "rl.outputFromDyn",
  "sp.finished",
  "sp.pipeline",
  "sp.pipelineStages",
  "sp.pipelineStagesOpts",
  "stream.addAbortSignal",
  "stream.addAbortSignalFn",
  "stream.destroy",
  "stream.destroyErr",
  "stream.dynNative",
  "stream.dynNativePipe",
  "stream.errored",
  "stream.is",
  "stream.isDyn",
  "stream.stateDyn",
  "stream.asyncDispose",
  "stream.pipeDyn",
  "stream.prop",
  "stream.stdioWritable",
  "stream.unboxDyn",
  "stream.dynIterableSource",
  "stream.dynHandsValue",
  "stream.dynSourceValue",
  "stream.dynTransformResult",
  "stream.duplexBodyValue",
  "stream.unboxDynStage",
  "stream.handleStream",
  "stream.handleWritable",
  "stream.unpipeDyn",
  "stream.workerStdio",
]);

/** libCall name prefixes that link the stream unit. */
const STREAM_LIB_PREFIXES: readonly string[] = [
  "duplex.",
  "fs.fsStream",
  "passthrough.",
  "readable.",
  "sc.",
  "sp.finishedOpts",
  "sp.pipelineOpts",
  "stream.finishedOpts",
  "stream.pipelineStages",
  "stream.composeStages",
  "stream.set",
  "stream.duplexBodyValue",
  "transform.",
  "writable.",
  "zlib.stream",
  // The `info: true` one-shots answer the stream the call used: the
  // fabricated engine is a runtime Transform (scr_zlib_stream.c).
  "zlib.info",
];

/** The Readable operators and Readable.from over a compiled generator or a checked-dynamic iterator (scr_stream_ops.c), which await through the dyn-async unit (with READABLE_DYN_ASYNC_PREFIXES). */
const READABLE_DYN_ASYNC_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "webstream.toWebReadable",
  "webstream.toWebReadableDyn",
  "webstream.toWebReadableOpts",
  "webstream.toWebReadableDynOpts",
  "webstream.writableFromWeb",
  "webstream.writableFromWebOpts",
  "webstream.writableToWeb",
  "webstream.writableToWebDyn",
  "webstream.toWebDuplex",
  "webstream.toWebDuplexDyn",
  "readable.iterator",
  "webstream.duplexFromWeb",
  "webstream.duplexFromWebOpts",
  "readable.fromAsyncGen",
  "readable.fromAsyncIter",
  "readable.fromDone",
  "readable.fromDyn",
  "readable.fromIter",
  "stream.duplexFromGen",
  "stream.duplexFromGenNoSource",
  "stream.duplexFromDyn",
  "stream.composeStageDyn",
  "stream.composeTailDyn",
  "stream.duplexFromPromise",
  "stream.duplexFromAsyncFn",
  "stream.duplexFromAsyncFnNoSource",
  "stream.duplexFromGenSignal",
  "stream.duplexFromAsyncFnSignal",
  "stream.unboxDynStage",
  // The stream/consumers promise settles through the chunk list and
  // scr_blob.c's Blob constructor (blob()), so each consumer links the
  // checked-dynamic async unit that carries the blob unit with it. The
  // source of a consumer over an untyped value reads a web ReadableStream
  // through Readable.from's iterator.
  "sc.source",
  "sc.text",
  "sc.json",
  "sc.buffer",
  "sc.bytes",
  "sc.arrayBuffer",
  "sc.blob",
]);

/** libCall name prefixes of the Readable entry points that await through the dyn-async unit. */
const READABLE_DYN_ASYNC_PREFIXES: readonly string[] = ["readable.fromGen", "readable.op"];

/** The keyed-collection entry points of scr_dyn_collections.c: the
 * %Set.prototype%/%Map.prototype%/weak-collection prototypes, their member
 * values, the constructors' adder lookup and the ES2025 Set compositions.
 * The unit delegates prototype members through the dyn-invoke unit and
 * interns Symbol.iterator/Symbol.toStringTag through the symbol unit, so
 * every rule that selects this unit also selects those two. */
const DYN_COLLECTION_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "dyn.collectionMethod",
  "dyn.collectionPrototype",
  "dyn.collectionGetPrototype",
  "dyn.setCombine",
  "dyn.collectionForEach",
  "dyn.collectionConstruct",
  "dyn.setValues",
]);

/** Entry points that link the dyn-invoke unit. */
const DYN_INVOKE_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "dyn.arrayProtoCall",
  "dyn.arrayLikeProtoCall",
  "dyn.builtinPrototype",
  "dyn.arrayPrototype",
  "dyn.builtinFunction",
  "dyn.builtinMethod",
  "dyn.builtinMethodValue",
  "dyn.stdlibPrototype",
  "dyn.dataViewPrototype",
  "dyn.defineProperty",
  "dyn.reflectDefineProperty",
  "dyn.definePropertyShapes",
  "handle.propsDefineProps",
  // The table's member test reads inherited prototype members through
  // scr_dyn_invoke.c's scr_dyn_inherited_read.
  "handle.propsInstall",
  "child.propsDefine",
  "dyn.defineProps",
  "dyn.definePropsShapes",
  "dyn.definePrototypeProps",
  "dyn.functionApply",
  // Object.prototype.isPrototypeOf's walk and Function.prototype as a
  // value live in scr_dyn_invoke.c.
  "dyn.isPrototypeOf",
  "dyn.functionPrototype",
  "dyn.globalConstructor",
  "dyn.namespaceDefine",
  "dyn.namespaceNew",
  "dyn.objCreateWithProperties",
  "dyn.objCreateWithPropertiesShapes",
  "dyn.objectTag",
  "stream.dynNative",
  "stream.dynNativePipe",
  "stream.pipeDyn",
  "stream.unpipeDyn",
  ...DYN_COLLECTION_LIB_FNS,
]);

/** Member names whose constant-key dynamic reads answer the inherited Object.prototype member through the dyn-invoke unit. Mirrors expr-dynamic.ts INHERITED_OBJECT_MEMBERS (the IR layer does not import the backend). */
export const INHERITED_MEMBER_NAMES: ReadonlySet<string> = new Set([
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toString",
  "valueOf",
]);

/** Array.prototype's method names. A constant-key dynamic read of one on an array answers the method the array's implicit prototype installs, so the read links the dyn-invoke unit. Mirrors the method table in scr_dyn_invoke.c (runtime-registries.test.ts checks the two agree). */
export const ARRAY_PROTOTYPE_MEMBER_NAMES: ReadonlySet<string> = new Set([
  "at",
  "concat",
  "copyWithin",
  "fill",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "lastIndexOf",
  "pop",
  "push",
  "reverse",
  "shift",
  "unshift",
  "slice",
  "sort",
  "splice",
  "includes",
  "indexOf",
  "join",
  "keys",
  "entries",
  "values",
  "forEach",
  "filter",
  "flat",
  "flatMap",
  "map",
  "every",
  "some",
  "reduce",
  "reduceRight",
  "toReversed",
  "toSorted",
  "toSpliced",
  "with",
  "toLocaleString",
  "toString",
]);

/** Entry points that link the child-process unit (with CHILD_PROCESS_LIB_PREFIXES): the fork IPC channel on the process object. */
const CHILD_PROCESS_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "process.channel",
  "process.connected",
  "process.disconnect",
  "process.forkTarget",
  "process.ipcOpen",
  "process.onDisconnect",
  "process.onMessage",
  "process.send",
  "process.sendCb",
]);

/** libCall name prefixes that link the child-process unit. */
const CHILD_PROCESS_LIB_PREFIXES: readonly string[] = ["child.", "cp.", "spawnRes.", "writer."];

/** The entry points scr_dyn_builtin_class.c defines. The unit calls
 * listeners through the dyn-invoke unit, renders unhandled 'error'
 * payloads through the inspect unit, creates EventEmitter's private
 * symbols through the symbol unit and shares defaultMaxListeners with the
 * emitter unit, so each of them links all five. */
const BUILTIN_CLASS_LIB_FNS: readonly IrLibFn[] = [
  "dyn.builtinClass",
  // the stream classes, through scr_dyn_builtin_stream.c
  "dyn.builtinInstanceOf",
  "dyn.builtinStreamClass",
  "dyn.functionInstanceOf",
];

/** Entry points that link the symbol unit, besides the sym. and disposable. families. */
const SYMBOL_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  // Web streams answer async iteration through Symbol.asyncIterator.
  "webstream.class",
  "webstream.from",
  "webstream.instanceOf",
  "webstream.install",
  // A checked-dynamic async loop asks for Symbol.asyncIterator even when
  // the program never names it (a handle's own iterator member).
  "dyn.asyncIteratorOpen",
  "dyn.asyncIteratorWasSync",
  // EventEmitter's kShapeMode and kCapture properties
  ...BUILTIN_CLASS_LIB_FNS,
  "dyn.usingDispose",
  "dyn.usingMethod",
  "util.isDeepStrictEqual",
  // The Buffer function value's Symbol(kIsEncodingSymbol) member
  "buffer.constructor",
  "buffer.staticValue",
  "buffer.prototypeMember",
  ...DYN_COLLECTION_LIB_FNS,
  "buffer.prototypeObject",
  // A symbol event name's registry key (scr_str_symbol_key lives in the
  // string unit, but the emitter registry holds the symbol itself).
  "emitter.symName",
  // events.on's iterator answers Symbol.asyncIterator and reads
  // Symbol.for('nodejs.watermarkData'); a symbol event name keeps its
  // symbol identity.
  "event.on",
  "event.onEmitter",
  "events.onTyped",
  // The array-like unit reads a receiver's @@isConcatSpreadable through
  // scr_sym_well_known before it spreads that receiver's elements.
  "dyn.arrayLikeProtoCall",
  // process.ref/unref read the nodejs.ref / nodejs.unref symbols.
  "process.ref",
  "process.unref",
]);

/** Entry points that link the querystring unit. */
const QS_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "qs.parse",
  "qs.parseCustom",
  "qs.parseLive",
  "qs.parseLiveCustom",
  "qs.parseDyn",
  "qs.parseDynCustom",
  "qs.parseDynLive",
  "qs.parseDynLiveCustom",
  "qs.stringify",
  "qs.stringifyCustom",
  "qs.stringifyLive",
  "qs.stringifyLiveCustom",
  "qs.unescape",
  "qs.unescapeBuffer",
]);

/** Entry points that link the parseArgs unit. */
const PARSE_ARGS_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "util.isDeepStrictEqual",
  "util.parseArgs",
  "util.styleText",
]);

/** String methods whose Unicode tables live in the regex unit's libunicode. */
const CASE_MAPPING_STR_METHODS: ReadonlySet<string> = new Set([
  "normalize",
  "toLowerCase",
  "toUpperCase",
]);

/** Array methods that link the copying unit. */
const COPYING_ARR_METHODS: ReadonlySet<string> = new Set([
  "toReversed",
  "toSpliced",
  "with",
  "withUndefined",
]);

/** Typed-array methods that link the copying unit. */
const COPYING_BYTES_METHODS: ReadonlySet<string> = new Set([
  "join",
  "toArray",
  "toReversed",
  "with",
]);

/** Inspect types and expressions together in one traversal. This is a fresh
 * snapshot: callers may mutate an IR module between compilation passes. */
/** The checked-dynamic undefined value (dynUndefinedExpr). */
export function isDynUndefined(e: IrExpr): boolean {
  return e.kind === "dynFrom" && e.value.kind === "unitLit" && e.value.unit === "undefined";
}

/** With `nodes` (the module's node index), the scan reads the recorded
 * expressions and types instead of walking the module. */
/** Whether the module reads the well-known symbol `name`. A checked-dynamic
 * stream's [Symbol.asyncDispose]() reaches the runtime's disposal path
 * through that read, and the path boxes the promise it answers through the
 * checked-dynamic promise unit, so the unit has to be linked for a program
 * whose only async use is the disposal call. */
function readsWellKnownSymbol(mod: IrModule, name: string): boolean {
  let found = false;
  everyModuleNode(mod, {
    expr: (expr) => {
      if (expr.kind !== "libCall" || expr.fn !== "sym.wellKnown") return true;
      const arg = expr.args[0];
      if (arg !== undefined && arg.kind === "strLit" && arg.value === name) found = true;
      return !found;
    },
    stmt: () => !found,
    type: () => !found,
  });
  return found;
}

export function moduleRuntimeFeatures(mod: IrModule, nodes?: IrNodeIndex): RuntimeFeatures {
  return scanRuntimeFeatures(mod, undefined, nodes);
}

/** The module's record shapes, unions and class layouts by id. */
interface TypeTables {
  records: Map<string, IrRecordShape>;
  unions: Map<string, IrUnionDef>;
  classes: Map<string, IrClassDef>;
  /** mentionsDgramSocket's carriers, computed on first use. */
  dgramCarriers?: TypeCarriers;
  /** mentionsChild's carriers. */
  childCarriers?: TypeCarriers;
  /** mentionsTextCodec's and mentionsTextDecoder's carriers. */
  textCodecCarriers?: TypeCarriers;
  textDecoderCarriers?: TypeCarriers;
  /** mentionsU8Bytes's carriers. */
  u8BytesCarriers?: TypeCarriers;
  /** mentionsRegex's carriers. */
  regexCarriers?: TypeCarriers;
  /** Each record shape's codec class, by shape id (`codecClass`). */
  codecClasses?: Map<string, "TextEncoder" | "TextDecoder" | "StringDecoder" | null>;
}

/** Whether `t`, the record of a `Promise.withResolvers()`, holds a promise
 * of a checked-dynamic value. */
function resolversOfDyn(t: IrType, tables: TypeTables): boolean {
  if (t.kind !== "record") return false;
  const promise = tables.records.get(t.shapeId)?.fields.find((f) => f.name === "promise")?.type;
  return promise?.kind === "promise" && promise.inner.kind === "dyn";
}

/** Whether boxing a value of type `t` as dyn boxes a promise, which goes
 * through scr_async_dyn.c: a promise, a function whose result type holds
 * one, or a record, array, tuple, union, Map or Set that holds either. */
function boxesPromise(t: IrType, tables: TypeTables, seen: Set<string>): boolean {
  switch (t.kind) {
    case "promise":
      return true;
    case "func":
      // A boxed function converts its result to dyn, which boxes any promise
      // the result type holds.
      return boxesPromise(t.ret, tables, seen);
    case "array":
    case "set":
      return boxesPromise(t.elem, tables, seen);
    case "map":
      return boxesPromise(t.key, tables, seen) || boxesPromise(t.value, tables, seen);
    case "record": {
      if (seen.has(t.shapeId)) return false;
      seen.add(t.shapeId);
      const shape = tables.records.get(t.shapeId);
      return shape?.fields.some((f) => boxesPromise(f.type, tables, seen)) ?? false;
    }
    case "union": {
      if (seen.has(t.unionId)) return false;
      seen.add(t.unionId);
      const def = tables.unions.get(t.unionId);
      return def?.arms.some((a) => boxesPromise(a, tables, seen)) ?? false;
    }
    case "object": {
      // A boxed class instance exposes its fields as dyn values (Object.keys,
      // spread, inspection), boxing a promise any field holds. It
      // materializes inherited fields too, and the instance can be any
      // subclass.
      const key = `class:${t.className}`;
      if (seen.has(key)) return false;
      seen.add(key);
      const related = (def: IrClassDef): boolean => {
        for (
          let c: IrClassDef | undefined = def;
          c;
          c = c.base ? tables.classes.get(c.base) : undefined
        )
          if (c.name === t.className) return true;
        return false;
      };
      for (const def of tables.classes.values()) {
        if (!related(def)) continue;
        for (
          let c: IrClassDef | undefined = def;
          c;
          c = c.base ? tables.classes.get(c.base) : undefined
        )
          if (c.fields.some((f) => boxesPromise(f.type, tables, seen))) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

/** The record shapes, unions and classes whose values carry a leaf type
 * (directly or through other members), computed once per module and leaf. */
interface TypeCarriers {
  records: Set<string>;
  unions: Set<string>;
  anyClass: boolean;
}

/** The leaf a carrier set tracks: a dgram socket, a codec record. */
type CarrierLeaf = (t: IrType, tables: TypeTables) => boolean;

/** The work the carrier sets did since the last read: a type visited, a
 * shape classified by reading its fields, a member taken off the worklist or
 * a reverse edge walked. A scaling test reads this count for modules of
 * different sizes instead of timing them: a chain of members must cost one
 * visit per member, not one sweep per layer, and a shape met many times must
 * be classified once. */
let carrierProbeWork = 0;

/** The work the carrier sets did since the last read. */
export function takeCarrierProbeWork(): number {
  const work = carrierProbeWork;
  carrierProbeWork = 0;
  return work;
}

/** Whether `t` carries a leaf, given the carrier sets so far: structural
 * through functions (parameters and result), promises and collections;
 * named records, unions and class instances by the sets. */
function carriesLeaf(
  t: IrType,
  carriers: TypeCarriers,
  leaf: CarrierLeaf,
  tables: TypeTables,
): boolean {
  if (leaf(t, tables)) return true;
  switch (t.kind) {
    case "func":
      return (
        t.params.some((p) => carriesLeaf(p, carriers, leaf, tables)) ||
        carriesLeaf(t.ret, carriers, leaf, tables)
      );
    case "promise":
      return carriesLeaf(t.inner, carriers, leaf, tables);
    case "array":
    case "set":
      return carriesLeaf(t.elem, carriers, leaf, tables);
    case "map":
      return (
        carriesLeaf(t.key, carriers, leaf, tables) || carriesLeaf(t.value, carriers, leaf, tables)
      );
    case "record":
      return carriers.records.has(t.shapeId);
    case "union":
      return carriers.unions.has(t.unionId);
    case "object":
      // Any class may be the instance's runtime class or one of its bases.
      return carriers.anyClass;
    default:
      return false;
  }
}

/** A carrier set member's key: one record, one union, or the single class
 * aggregate (a class instance carries when any class's fields do). A record
 * and a union can share an id, so each key carries its own prefix. */
const RECORD_CARRIER = "record\u0000";
const UNION_CARRIER = "union\u0000";
const CLASS_CARRIER = "class";
const recordCarrier = (id: string): string => RECORD_CARRIER + id;
const unionCarrier = (id: string): string => UNION_CARRIER + id;

/** The module's carriers of `leaf`, propagated from the shapes that hold it
 * directly to the shapes that hold them: each member and each dependency is
 * visited once. A sweep over every shape until nothing changes would re-walk
 * the module once per layer, so a chain of records and unions that ends in
 * the leaf cost a sweep per member, quadratic in the module's types. */
function leafCarriers(tables: TypeTables, leaf: CarrierLeaf): TypeCarriers {
  const carriers: TypeCarriers = { records: new Set(), unions: new Set(), anyClass: false };
  /** The members that hold each member, so a member that carries reaches them. */
  const dependents = new Map<string, Set<string>>();
  const queue: string[] = [];
  /** Records that `into` carries whenever `from` does. */
  const link = (from: string, into: string): void => {
    let at = dependents.get(from);
    if (at === undefined) {
      at = new Set();
      dependents.set(from, at);
    }
    at.add(into);
  };
  /** Marks `key` as a carrier and queues it for its dependents, unless it was
   * already marked. */
  const mark = (key: string): void => {
    if (key === CLASS_CARRIER) {
      if (carriers.anyClass) return;
      carriers.anyClass = true;
    } else if (key.startsWith(RECORD_CARRIER)) {
      const id = key.slice(RECORD_CARRIER.length);
      if (carriers.records.has(id)) return;
      carriers.records.add(id);
    } else {
      const id = key.slice(UNION_CARRIER.length);
      if (carriers.unions.has(id)) return;
      carriers.unions.add(id);
    }
    queue.push(key);
  };
  /** Whether `t` holds the leaf, recording the member it holds it through as
   * a dependency of `into`. Walks the structural types (functions, promises
   * and collections) between the two; a named shape stops the walk. */
  const holds = (t: IrType, into: string): boolean => {
    carrierProbeWork++;
    if (leaf(t, tables)) return true;
    switch (t.kind) {
      case "func":
        return t.params.some((p) => holds(p, into)) || holds(t.ret, into);
      case "promise":
        return holds(t.inner, into);
      case "array":
      case "set":
        return holds(t.elem, into);
      case "map":
        return holds(t.key, into) || holds(t.value, into);
      case "record":
        link(recordCarrier(t.shapeId), into);
        return false;
      case "union":
        link(unionCarrier(t.unionId), into);
        return false;
      case "object":
        link(CLASS_CARRIER, into);
        return false;
      default:
        return false;
    }
  };
  for (const [id, shape] of tables.records) {
    const into = recordCarrier(id);
    let carries = leaf({ kind: "record", shapeId: id }, tables);
    for (const field of shape.fields) if (holds(field.type, into)) carries = true;
    if (carries) mark(into);
  }
  for (const [id, def] of tables.unions) {
    const into = unionCarrier(id);
    let carries = false;
    for (const arm of def.arms) if (holds(arm, into)) carries = true;
    if (carries) mark(into);
  }
  let anyClass = false;
  for (const def of tables.classes.values())
    for (const field of def.fields) if (holds(field.type, CLASS_CARRIER)) anyClass = true;
  if (anyClass) mark(CLASS_CARRIER);
  for (let i = 0; i < queue.length; i++) {
    carrierProbeWork++;
    for (const dependent of dependents.get(queue[i]!) ?? []) {
      carrierProbeWork++;
      mark(dependent);
    }
  }
  return carriers;
}

const dgramLeaf: CarrierLeaf = (t) => t.kind === "dgramSocket";

/** Whether converting a value of type `t` to or from dyn converts a dgram
 * socket, which goes through scr_dgram_dyn.c: the socket itself, or a
 * function, collection, record, union, promise or class instance that
 * carries one (boxed functions convert their parameters too). */
function mentionsDgramSocket(t: IrType, tables: TypeTables): boolean {
  tables.dgramCarriers ??= leafCarriers(tables, dgramLeaf);
  return carriesLeaf(t, tables.dgramCarriers, dgramLeaf, tables);
}

const childLeaf: CarrierLeaf = (t) => t.kind === "child";

/** Whether converting a value of type `t` to dyn boxes a ChildProcess: the
 * child itself, or a function, collection, record, union, promise or class
 * instance that carries one (the same carrier walk as dgram sockets). */
function mentionsChild(t: IrType, tables: TypeTables): boolean {
  tables.childCarriers ??= leafCarriers(tables, childLeaf);
  return carriesLeaf(t, tables.childCarriers, childLeaf, tables);
}

/** A record shape's codec class, classified once per shape: the check reads
 * every field of the shape, and each member that holds the shape asks again,
 * so a shape met from many members would pay that scan each time. A shape
 * that is no codec is cached too. */
function codecClass(
  shapeId: string,
  tables: TypeTables,
): "TextEncoder" | "TextDecoder" | "StringDecoder" | null {
  let classes = tables.codecClasses;
  if (classes === undefined) {
    classes = new Map();
    tables.codecClasses = classes;
  }
  let found = classes.get(shapeId);
  if (found === undefined) {
    const shape = tables.records.get(shapeId);
    // The classification reads the shape's fields, so it costs that many
    // steps; a probe that reads them at every reference pays it again.
    carrierProbeWork += (shape?.fields.length ?? 0) + 1;
    found = shape === undefined ? null : recordHandleCodecClass(shape);
    classes.set(shapeId, found);
  }
  return found;
}

const textCodecLeaf: CarrierLeaf = (t, tables) =>
  t.kind === "record" && codecClass(t.shapeId, tables) !== null;

const textDecoderLeaf: CarrierLeaf = (t, tables) =>
  t.kind === "record" && codecClass(t.shapeId, tables) === "TextDecoder";

/** Whether converting a value of type `t` to or from dyn converts a
 * TextEncoder, TextDecoder or StringDecoder record, which boxes it as a handle of
 * scr_text_codec_dyn.c (the same carrier walk as dgram sockets). */
function mentionsTextCodec(t: IrType, tables: TypeTables): boolean {
  tables.textCodecCarriers ??= leafCarriers(tables, textCodecLeaf);
  return carriesLeaf(t, tables.textCodecCarriers, textCodecLeaf, tables);
}

/** The TextDecoder half: its boxed decode runs scr_text_decode_stream,
 * which reaches the legacy decoders. */
function mentionsTextDecoder(t: IrType, tables: TypeTables): boolean {
  tables.textDecoderCarriers ??= leafCarriers(tables, textDecoderLeaf);
  return carriesLeaf(t, tables.textDecoderCarriers, textDecoderLeaf, tables);
}

/** The libCall fns served by the OPTIONAL events unit (scr_events.c):
 * process signal/exit listeners and the piped-stdin surface. */
const PROCESS_EVENT_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "process.offBeforeExit",
  "process.offExit",
  "process.offSignal",
  "process.listeners",
  "process.listenerCount",
  "process.removeAllListeners",
  "process.removeAllListenersAll",
  "process.finalization",
  "process.onBeforeExit",
  "process.onExit",
  "process.onSignal",
  "process.emitSignal",
  "process.prependBeforeExit",
  "process.prependExit",
  "process.prependSignal",
  "process.stdio",
  "process.stdioOf",
  "process.stdioFdOf",
  "process.stdinIsRaw",
  "stdin.setEncoding",
  "stdio.onResize",
  "process.stdioSlot",
  "process.stdioWriteDyn",
  "process.stdioWriteStr",
  "stdin.nextChunk",
  "stdin.onData",
  "stdin.onDataDyn",
  "stdin.onEnd",
  "stdin.onError",
  "stdin.onReadable",
  "stdin.pause",
  "stdin.resume",
  "stdin.ref",
  "stdin.unref",
  "stdin.isPaused",
  "stdin.readableLength",
  "stdin.read",
  // node:readline rides the stdin unit (scr_readline.c links beside
  // scr_events.c under the same gate).
  "rl.checkCompleter",
  "rl.checkOptions",
  "rl.close",
  "rl.create",
  "rl.createSignal",
  "rl.cursor",
  "rl.cursorPos",
  "rl.getPrompt",
  "rl.getPromptDyn",
  "rl.history",
  "rl.isPromises",
  "rl.isTerminal",
  "rl.iterNext",
  "rl.iterOpen",
  "rl.iterReturn",
  "rl.keypressStdin",
  "rl.keypressStream",
  "rl.line",
  "rl.moves",
  "rl.numProp",
  "rl.on",
  "rl.pause",
  "rl.prompt",
  "rl.promptWith",
  "rl.question",
  "rl.questionAsync",
  "rl.questionAsyncDyn",
  "rl.questionAsyncSignal",
  "rl.questionAsyncSignalDyn",
  "rl.questionDyn",
  "rl.resume",
  "rl.seq",
  "rl.setHistory",
  "rl.setOptions",
  "rl.setPrompt",
  "rl.setPromptDyn",
  "rl.terminal",
  "rl.uiClearLine",
  "rl.uiClearScreenDown",
  "rl.uiCommit",
  "rl.uiCursorTo",
  "rl.uiMoveCursor",
  "rl.uiOpen",
  "rl.uiOpenStream",
  "rl.uiRollback",
  "rl.write",
  "rl.writeKey",
  "stdin.onKeypress",
]);

/** The legacy http2.* libCalls implemented by scr_http.c/scr_tls.c (the
 * allowHTTP1 compatibility slice) — they must NOT pull scr_http2.c, so
 * divergence-57 binaries keep their exact link line. */
const HTTP2_LEGACY_FNS: ReadonlySet<IrLibFn> = new Set([
  "http2.streamNoop",
  "http2.streamUndefCall",
]);

/** The libCall nodes the rules below test. */
type LibCallNode = IrExpr & { kind: "libCall" };

/** Whether `node` is the interned constructor value of one of `names`
 * (`dyn.globalConstructor("RegExp")`): a program that reads a builtin
 * class as a value may build or call one, which runs the class's unit. */
function readsGlobalConstructor(node: LibCallNode, ...names: string[]): boolean {
  if (node.fn !== "dyn.globalConstructor" || node.args[0]?.kind !== "strLit") return false;
  return names.includes(node.args[0].value);
}

/** A condition over several nodes of the module (a WebCrypto call and an
 * algorithm name): the scan's one walk shows it every expression, and the
 * feature is set when `result` answers true after the walk. */
interface RuleScan {
  expr(node: IrExpr): void;
  result(): boolean;
}

/** What makes a program need one optional runtime unit. The feature is set
 * when any condition holds: `initial` from the module's declarations, a
 * libCall named in `fns` or starting with one of `prefixes`, a libCall
 * `libCall` accepts, another expression node `expr` accepts, a type slot of
 * one of the `types` kinds, or a `scan` over the whole module. A libCall or
 * type that needs several units appears in each unit's rule. */
interface RuntimeFeatureRule {
  initial?: (mod: IrModule) => boolean;
  scan?: (mod: IrModule) => RuleScan;
  fns?: readonly IrLibFn[];
  prefixes?: readonly string[];
  libCall?: (node: LibCallNode) => boolean;
  expr?: (node: IrExpr, tables: () => TypeTables) => boolean;
  types?: readonly IrType["kind"][];
}

/** Gives every rule in the table one type. */
const rule = (r: RuntimeFeatureRule): RuntimeFeatureRule => r;

/** The live capsule an adoption boxes a value of type `type` as, for the
 * rules that read what a module boxes: the backend builds it where it
 * emits the adoption (a `dynCheck` with `shared`), so no `dynFrom` in the
 * module stands for it. */
function adoptionCapsule(type: IrType, loc: IrExpr["loc"]): IrExpr {
  return {
    kind: "dynFrom",
    value: { kind: "varRef", localId: "%adopted", type, loc },
    liveRef: true,
    type: { kind: "dyn" },
    loc,
  };
}

/** Whether the module holds a runtimeFence that stands for a deferred
 * diagnostic: the statement the backend throws through the reporter. A
 * library's fences keep the plain throw (emit-statements.ts), so a library
 * never asks for the reporter. */
function moduleHasDeferredFence(mod: IrModule): boolean {
  if (mod.lib !== undefined) return false;
  let found = false;
  everyModuleNode(mod, {
    expr: () => !found,
    stmt: (node) => {
      if (
        node.kind === "runtimeFence" &&
        isDeferredDiagnosticFence(node.code, node.message, node.loc.file)
      )
        found = true;
      return !found;
    },
    type: () => !found,
  });
  return found;
}

/* The node:url and WHATWG URL entry points: every URL value comes from
 * one, and parsing one can reach the UTS #46 host processing. */
const URL_PREFIXES: readonly string[] = ["url."];

/* The HTTP, HTTPS, HTTP/2 and TLS surfaces, which link the net unit. */
const NET_PREFIXES: readonly string[] = ["net.", "http.", "tls.", "https.", "http2."];

/** The scr_dh.c entry points (the dh unit). */
export const DH_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "crypto.dhNew",
  "crypto.dhGroupNew",
  "crypto.checkPrimeSync",
  "crypto.checkPrimeCb",
  "crypto.generatePrimeSync",
  "crypto.generatePrimeCb",
]);

/** The scr_pki.c entry points (the pki unit). */
export const PKI_LIB_FNS: ReadonlySet<IrLibFn> = new Set([
  "crypto.createPrivateKey",
  "crypto.createPublicKey",
  "crypto.parsePKCS12",
  "crypto.pkcs12Key",
  "crypto.pkcs12Der",
  "crypto.pkcs12Count",
  "crypto.createSign",
  "crypto.createVerify",
  "crypto.generateKeyPairCb",
  "crypto.generateKeyPairSync",
  "crypto.signOneshot",
  "crypto.signOneshotCb",
  "crypto.verifyOneshot",
  "crypto.verifyOneshotCb",
  "crypto.publicEncrypt",
  "crypto.privateDecrypt",
  "crypto.privateEncrypt",
  "crypto.publicDecrypt",
  "crypto.secureHeapUsed",
  "crypto.setEngine",
  "crypto.fipsGet",
  "crypto.x509PublicKey",
  "crypto.x509Verify",
  "crypto.x509CheckPrivateKey",
  /* The certificate's dynamic handle answers publicKey, verify and
   * checkPrivateKey through this unit too. */
  "crypto.x509Dyn",
  "crypto.spkacVerify",
  "crypto.spkacChallenge",
  "crypto.spkacPublicKey",
  "crypto.diffieHellman",
  "crypto.encapsulate",
  "crypto.decapsulate",
]);

/** The WebCrypto algorithms scr_webcrypto_pki.c implements over the pki
 * unit (lowercased). */
const WEBCRYPTO_ASYMMETRIC_NAMES: ReadonlySet<string> = new Set([
  "ecdh",
  "ecdsa",
  "ed25519",
  "rsa-oaep",
  "rsa-pss",
  "rsassa-pkcs1-v1_5",
  "x25519",
  "x448",
  "ml-kem-512",
  "ml-kem-768",
  "ml-kem-1024",
]);

/** Whether a string literal in the module names Ed25519, without regard
 * to case ("ed25519" for node:crypto, "Ed25519" for WebCrypto): the
 * Ed25519 unit links then, alongside the pki unit. */
function ed25519NameScan(): RuleScan {
  let named = false;
  return {
    expr: (node) => {
      if (!named && node.kind === "strLit" && node.value.toLowerCase() === "ed25519") named = true;
    },
    result: () => named,
  };
}

/** Whether a string literal names an ML-KEM parameter set (the node:crypto
 * key types "ml-kem-512/768/1024" and the WebCrypto/JWK algorithm names
 * "ML-KEM-<n>"): the mlkem unit links then, and with it the pki unit its
 * hook installs into. */
function mlkemNameScan(): RuleScan {
  let named = false;
  return {
    expr: (node) => {
      if (!named && node.kind === "strLit" && node.value.toLowerCase().startsWith("ml-kem"))
        named = true;
    },
    result: () => named,
  };
}

/** tty.WriteStream's color methods, which the process stream object has
 * only in the build a program that names them selects. */
const TERMINAL_COLOR_METHODS: ReadonlySet<string> = new Set(["getColorDepth", "hasColors"]);

/** Whether the module holds a process stream as a value (a stream-typed
 * expression, or the stream object itself) and names one of the terminal
 * color methods: as the method of a dynamic call, as a string (a member
 * read by name, a computed key, a call relayed by name), or as the key of an
 * `in` test. A key computed at run time is not seen: the stream object then
 * answers what it answers for every name it does not know. */
function terminalColorMethodScan(): RuleScan {
  let stream = false;
  let named = false;
  return {
    expr: (node) => {
      if (!stream)
        stream =
          node.type.kind === "procStream" ||
          (node.kind === "libCall" &&
            (node.fn === "process.stdio" || node.fn === "process.stdioSlot"));
      if (!named)
        named =
          (node.kind === "strLit" && TERMINAL_COLOR_METHODS.has(node.value)) ||
          (node.kind === "dynInvoke" && TERMINAL_COLOR_METHODS.has(node.method)) ||
          (node.kind === "dynHasKey" && TERMINAL_COLOR_METHODS.has(node.key));
    },
    result: () => stream && named,
  };
}

/** moduleUsesWebCryptoAsymmetric's condition as a runtime-feature scan. */
function webCryptoAsymmetricScan(): RuleScan {
  let webcrypto = false;
  let named = false;
  return {
    expr: (node) => {
      if (node.kind === "libCall" && node.fn.startsWith("webcrypto.")) webcrypto = true;
      else if (
        !named &&
        node.kind === "strLit" &&
        WEBCRYPTO_ASYMMETRIC_NAMES.has(node.value.toLowerCase())
      )
        named = true;
    },
    result: () => webcrypto && named,
  };
}

/** The Buffer.prototype method names a checked-dynamic read can answer from
 * scr_bytes_dyn.c: the ones calls route there, and the members Buffer
 * defines over %TypedArray%.prototype's. */
const BUFFER_PROTOTYPE_METHOD_NAMES: ReadonlySet<string> = new Set([
  ...DYN_BUFFER_METHODS.keys(),
  "subarray",
  "slice",
  "toLocaleString",
]);

const u8BytesLeaf: CarrierLeaf = (t) => t.kind === "bytes" && t.elem === "u8";

/** Whether converting a value of type `t` to dyn can box a Buffer: a
 * Uint8Array or Buffer, or a function, collection, record, union, promise
 * or class instance that carries one. */
function mentionsU8Bytes(t: IrType, tables: TypeTables): boolean {
  tables.u8BytesCarriers ??= leafCarriers(tables, u8BytesLeaf);
  return carriesLeaf(t, tables.u8BytesCarriers, u8BytesLeaf, tables);
}

/** Whether the expression is the WebAssembly namespace object: the global
 * itself, a local that holds it, or a member read of the global object. */
function isWasmNamespace(expr: IrExpr, locals: ReadonlySet<string>): boolean {
  if (expr.kind === "libCall") return expr.fn === "wasm.namespace" || expr.fn === "wasm.globalView";
  if (expr.kind === "varRef") return locals.has(expr.localId);
  return (
    expr.kind === "dynKeyGet" && expr.key.kind === "strLit" && expr.key.value === "WebAssembly"
  );
}

/** The literal membership tests the JSPI scan has run since the last read:
 * one for each string literal a local is ever assigned, and none for a read
 * of a local, whose answer is decided once as the module is walked. A
 * regression test reads this count for programs of different sizes instead of
 * timing them. */
let wasmJspiScanChecks = 0;

/** The JSPI scan's literal membership tests since the last read. */
export function takeWasmJspiScanChecks(): number {
  const count = wasmJspiScanChecks;
  wasmJspiScanChecks = 0;
  return count;
}

/** Collects every local initialized with a string literal or with the
 * WebAssembly namespace (including a dynamic member read of a cast global
 * object) using the typed IR statement traversal. A local records every
 * literal it is ever assigned: the scan is module-wide, so a later write of
 * another string must not take away a member read an earlier value made. It
 * also answers once per local whether any of those literals names a JSPI
 * member, so a read of the local costs one lookup however many literals it
 * held, and no literal is retained. */
function collectWasmJspiLocals(mod: IrModule): {
  literalLocals: Map<string, boolean>;
  namespaces: Set<string>;
  runtimeKeys: Set<string>;
} {
  /* Every local ever assigned a string literal, and whether one of those
   * literals names a JSPI member. */
  const literalLocals = new Map<string, boolean>();
  const namespaces = new Set<string>();
  /* Locals that are ever assigned something the scan cannot name (a call's
   * result, a parameter, a member read): a later read of one is a key
   * computed at run time, whatever literals the local also held. */
  const runtimeKeys = new Set<string>();
  const rememberLiteral = (localId: string, value: string): void => {
    wasmJspiScanChecks++;
    if (WASM_JSPI_MEMBER_NAMES.has(value)) literalLocals.set(localId, true);
    else if (!literalLocals.has(localId)) literalLocals.set(localId, false);
  };
  const remember = (localId: string, value: IrExpr): void => {
    if (value.kind === "strLit") rememberLiteral(localId, value.value);
    else if (isWasmNamespace(value, namespaces)) namespaces.add(localId);
    else runtimeKeys.add(localId);
  };
  const visitor = {
    expr: () => true,
    stmt: (node: IrStmt): boolean => {
      if (node.kind === "varDecl" && node.init !== null) remember(node.localId, node.init);
      else if (node.kind === "assign") remember(node.localId, node.value);
      return true;
    },
  };
  for (const fn of mod.functions) everyStmtList(fn.body, visitor);
  return { literalLocals, namespaces, runtimeKeys };
}

function wasmJspiComputedKeyScan(mod: IrModule): RuleScan {
  const { literalLocals, namespaces, runtimeKeys } = collectWasmJspiLocals(mod);
  let found = false;
  return {
    expr: (node) => {
      if (found || node.kind !== "dynKeyGet") return;
      const key = node.key;
      if (key.kind === "varRef") {
        /* The local's literals were tested for member names once, as the
         * module was walked, so this read costs one lookup however many
         * literals the local ever held. */
        const named = literalLocals.get(key.localId);
        if (named !== undefined) {
          if (named) found = true;
          /* A local that also takes a value the scan cannot name may hold a
           * member name at run time, so its reads are computed keys. */
          if (!runtimeKeys.has(key.localId)) return;
        }
      } else if (key.kind === "strLit") {
        return;
      }
      /* A key the program computes at run time may name one of the members:
       * a computed read of the namespace object needs the whole namespace,
       * whether the source reads the global or a local that holds it. */
      if (isWasmNamespace(node.value, namespaces)) found = true;
    },
    result: () => found,
  };
}

/** A checked-dynamic read with a key computed at run time, or one naming a
 * Buffer.prototype method, in a module that makes Buffer values and boxes a
 * value that can hold one: `buf[name]` and `buf.indexOf` read as values
 * name Buffer.prototype methods, which scr_bytes_dyn.c answers. A Buffer
 * value also comes from a typed file read, which answers a branded Buffer
 * with no `buffer.*` call, so those reads count as making one. */
function computedBufferMemberScan(mod: IrModule): RuleScan {
  let tables: TypeTables | undefined;
  const typeTables = (): TypeTables =>
    (tables ??= {
      records: new Map((mod.records ?? []).map((r) => [r.id, r])),
      unions: new Map((mod.unions ?? []).map((u) => [u.id, u])),
      classes: new Map((mod.classes ?? []).map((c) => [c.name, c])),
    });
  let computed = false;
  let buffer = false;
  let boxed = false;
  return {
    expr: (node) => {
      if (
        node.kind === "dynKeyGet" &&
        (node.key.kind !== "strLit" || BUFFER_PROTOTYPE_METHOD_NAMES.has(node.key.value))
      )
        computed = true;
      else if (node.kind === "libCall" && node.fn.startsWith("buffer.")) buffer = true;
      else if (node.kind === "libCall" && FS_READ_BYTES_FNS.has(node.fn)) buffer = true;
      else if (!boxed && node.kind === "dynFrom" && mentionsU8Bytes(node.value.type, typeTables()))
        boxed = true;
    },
    result: () => computed && buffer && boxed,
  };
}

/** A native RegExp value in the checked-dynamic tier, and a checked-dynamic
 * member read there whose key can name one of its methods. The value reaches
 * the tier boxed (`/^word$/` passed to an untyped parameter, or held in an
 * untyped table) or is born there by calling the RegExp constructor value
 * (`const R = RegExp; R("^word$")`, `new C(...)` on a stored constructor),
 * or is stored there by an assert failure's AssertionError (`expected`:
 * match, doesNotMatch, and throws or rejects with a regex). The read reaches scr_regex.c's handle, which answers the interned
 * RegExp.prototype value only when scr_dyn_builtin_methods.c is linked
 * (builtinMethodValue). The key is the read's own when the source spells
 * it, or Reflect.get's; a key computed at run time may name any method, so
 * it counts. A typed RegExp method call never goes through that read, and a
 * program that keeps its regexes out of the dynamic tier never answers one
 * there, so neither selects the unit. */
const REGEXP_METHOD_VALUE_NAMES: ReadonlySet<string> = new Set(["exec", "test", "toString"]);

/** The assert calls that store their regex argument in the AssertionError's
 * `expected` inside the runtime (scr_regex.c): match, and doesNotMatch
 * through the same call's negated flag, and throws or rejects with a regex
 * (throwsRegex, which carries the rejection flag). */
const ASSERT_REGEXP_EXPECTED_FNS: ReadonlySet<IrLibFn> = new Set([
  "assert.match",
  "assert.throwsRegex",
]);

/** Whether converting a value of type `t` to dyn can box a native RegExp: a
 * RegExp, or a function, collection, promise, record, union or class instance
 * that carries one (`carriesLeaf`). */
const regexLeaf: CarrierLeaf = (t) => t.kind === "regex";
function mentionsRegex(t: IrType, tables: TypeTables): boolean {
  tables.regexCarriers ??= leafCarriers(tables, regexLeaf);
  return carriesLeaf(t, tables.regexCarriers, regexLeaf, tables);
}

function regexpMethodValueScan(mod: IrModule): RuleScan {
  let tables: TypeTables | undefined;
  const typeTables = (): TypeTables =>
    (tables ??= {
      records: new Map((mod.records ?? []).map((r) => [r.id, r])),
      unions: new Map((mod.unions ?? []).map((u) => [u.id, u])),
      classes: new Map((mod.classes ?? []).map((c) => [c.name, c])),
    });
  let boxed = false;
  let read = false;
  return {
    expr: (node) => {
      // A regex can reach the dynamic tier three ways: a native value boxed
      // into it (`dynFrom`), one the tier builds itself by calling the RegExp
      // constructor value, which the module reads as a global constructor,
      // or one an assert failure stores in the AssertionError's `expected`
      // inside the runtime. A value built or stored that way lives in the
      // tier from the start, so no `dynFrom` of a regex type ever appears for
      // it.
      if (!boxed) {
        if (node.kind === "dynFrom" && mentionsRegex(node.value.type, typeTables())) boxed = true;
        else if (node.kind === "libCall" && readsGlobalConstructor(node, "RegExp")) boxed = true;
        else if (node.kind === "libCall" && ASSERT_REGEXP_EXPECTED_FNS.has(node.fn)) boxed = true;
      }
      if (read) return;
      const key =
        node.kind === "dynKeyGet"
          ? node.key
          : node.kind === "libCall" && node.fn === "dyn.reflectGet"
            ? node.args[1]
            : undefined;
      if (key === undefined) return;
      const name = spelledReadKey(key);
      read = name === undefined || REGEXP_METHOD_VALUE_NAMES.has(name);
    },
    result: () => boxed && read,
  };
}

/** A body read whose member name the compiler cannot see — a checked-dynamic
 * read with a key computed at run time, or the `blob` member read as a value
 * to invoke later — in a module that uses fetch. The fetch handle's dispatch
 * answers `blob` for such a read, and the Blob it builds needs the blob unit,
 * which the webBodies feature links. */
function computedBlobBodyScan(_mod: IrModule): RuleScan {
  let computed = false;
  let fetch = false;
  return {
    expr: (node) => {
      if (
        !computed &&
        node.kind === "dynKeyGet" &&
        (node.key.kind !== "strLit" || node.key.value === "blob")
      )
        computed = true;
      else if (!fetch && node.kind === "libCall" && node.fn.startsWith("fetch.")) fetch = true;
    },
    result: () => computed && fetch,
  };
}

/** Whether the module calls WebCrypto and a string literal in it names one
 * of the asymmetric algorithms (matched without regard to case, as
 * normalizeAlgorithm matches names): scr_webcrypto_pki.c and the pki unit
 * link then. */
export function moduleUsesWebCryptoAsymmetric(mod: IrModule): boolean {
  let webcrypto = false;
  let named = false;
  everyModuleNode(mod, {
    expr: (node) => {
      if (node.kind === "libCall" && node.fn.startsWith("webcrypto.")) webcrypto = true;
      if (node.kind === "strLit" && WEBCRYPTO_ASYMMETRIC_NAMES.has(node.value.toLowerCase()))
        named = true;
      return !(webcrypto && named);
    },
    stmt: () => !(webcrypto && named),
    type: () => true,
  });
  return webcrypto && named;
}

/** Whether a property name spells a canonical array index `String(i)` for
 * an integer i below 2^32 - 1: digits only, and no leading zero unless the
 * whole name is "0". */
function isIndexString(name: string): boolean {
  if (name.length === 0 || name.length > 10) return false;
  if (name.length > 1 && name[0] === "0") return false;
  let index = 0;
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 48 || c > 57) return false;
    index = index * 10 + (c - 48);
  }
  return index < 4294967295;
}

/** The index past which an array write cannot materialize its holes: the
 * dense prefix scr_json.c is willing to fill (`+ 1000000`). */
const SPARSE_INDEX_LIMIT = 1_000_000;

/** The literal a value carries: a literal node, or the checked-dynamic
 * boxing of one (`a[987654321] = v` boxes its key). */
type LiteralNode = Extract<IrExpr, { kind: "numLit" } | { kind: "strLit" }>;

function literalOf(expr: IrExpr): LiteralNode | undefined {
  const raw = expr.kind === "dynFrom" ? expr.value : expr;
  return raw.kind === "numLit" || raw.kind === "strLit" ? raw : undefined;
}

/** The canonical index a value spells: a number that is one, or a string
 * that names one. */
function literalIndex(expr: IrExpr): number | undefined {
  const lit = literalOf(expr);
  if (lit === undefined) return undefined;
  if (lit.kind === "numLit")
    return Number.isInteger(lit.value) && lit.value >= 0 && lit.value < 4294967295
      ? lit.value
      : undefined;
  return isIndexString(lit.value) ? Number(lit.value) : undefined;
}

/** The receiver, key and value one dynamic member write takes, or three
 * undefined for any other node. A write is a `dyn.keySet`/`dyn.keySetComputed`
 * call or a call into a class-dispatch stub that carries the stored value
 * (class-dynamic-dispatch.ts `%dyn.class.computed.<n>` and
 * `%dyn.class.named.<n>`). */
function writeArgs(node: IrExpr): [IrExpr | undefined, IrExpr | undefined, IrExpr | undefined] {
  const none: [undefined, undefined, undefined] = [undefined, undefined, undefined];
  if (node.kind === "libCall") {
    // An array-length store is keyed like any other dynamic write: a large
    // spelled length is the sparse growth this scan looks for.
    if (
      node.fn !== "dyn.keySet" &&
      node.fn !== "dyn.keySetComputed" &&
      node.fn !== "dyn.arrayLengthSet"
    )
      return none;
    return [node.args[0], node.args[1], node.args[2]];
  }
  if (
    node.kind === "call" &&
    (node.callee.startsWith("%dyn.class.computed.") ||
      node.callee.startsWith("%dyn.class.named.")) &&
    node.args.length >= 3
  )
    return [node.args[0], node.args[1], node.args[2]];
  return none;
}

/** Whether the module writes an array element at an index the source
 * spells past SPARSE_INDEX_LIMIT, or sets `length` to a spelled value past
 * it: the sparse writes a static fact can prove (see the sparseArrays
 * rule). A keyed write evaluates its key into a hidden local first
 * (lower-exprs.ts lowerDynMemberAssignment), so the write reads the literal
 * the source spells back through that local's one definition. */
function moduleWritesSparseIndex(mod: IrModule): boolean {
  const literals = new Map<string, LiteralNode>();
  const definitions = new Map<string, IrExpr>();
  /** The assigns a global takes. A module-level `const view = typed`
   * initializes its global with an assign rather than a varDecl; a local
   * assigned more than once could hold anything by the time of the write. */
  const assigns = new Map<string, IrExpr[]>();
  everyModuleNode(mod, {
    expr: () => true,
    stmt: (node) => {
      if (node.kind === "assign") {
        const taken = assigns.get(node.localId);
        if (taken === undefined) assigns.set(node.localId, [node.value]);
        else taken.push(node.value);
        return true;
      }
      if (node.kind !== "varDecl" || node.init === null) return true;
      definitions.set(node.localId, node.init);
      const literal = literalOf(node.init);
      if (literal !== undefined) literals.set(node.localId, literal);
      return true;
    },
    type: () => true,
  });
  const reassigned = new Set<string>();
  for (const [localId, values] of assigns) {
    if (values.length === 1) definitions.set(localId, values[0]!);
    else reassigned.add(localId);
  }
  /** The literal behind a hidden local, or the node itself when the
   * lowering spelled it directly. */
  const resolve = (expr: IrExpr): LiteralNode | undefined =>
    expr.kind === "varRef" ? literals.get(expr.localId) : literalOf(expr);
  /** Whether the value a local holds, followed through the locals and
   * globals it is copied from, is a live view of a native array (`const
   * view: any = typed`). Such an array already keeps the elements past its
   * dense prefix in its own out-of-line storage (the ScrArr ext), so a far
   * write through the view needs no part of the checked-dynamic array's
   * sparse support: the typed path answers it, in the default build too. */
  const holdsNativeView = (start: IrExpr): boolean => {
    let expr = start;
    for (let hop = 0; hop < 4; hop++) {
      if (expr.kind === "dynFrom") {
        if (expr.value.type.kind === "array") return true;
        expr = expr.value;
        continue;
      }
      if (expr.kind !== "varRef" || reassigned.has(expr.localId)) return false;
      const next = definitions.get(expr.localId);
      if (next === undefined) return false;
      expr = next;
    }
    return false;
  };
  const writesNativeView = (receiver: IrExpr): boolean => {
    const init = receiver.kind === "varRef" ? definitions.get(receiver.localId) : undefined;
    return holdsNativeView(init ?? receiver);
  };
  let sparse = false;
  everyModuleNode(mod, {
    expr: (node) => {
      if (sparse) return false;
      const [receiver, rawKey, rawValue] = writeArgs(node);
      if (receiver === undefined || rawKey === undefined || rawValue === undefined) return true;
      if (writesNativeView(receiver)) return true;
      const key = resolve(rawKey);
      const index = key === undefined ? undefined : literalIndex(key);
      if (index !== undefined && index > SPARSE_INDEX_LIMIT) sparse = true;
      else if (key?.kind === "strLit" && key.value === "length") {
        const value = resolve(rawValue);
        const length = value === undefined ? undefined : literalIndex(value);
        if (length !== undefined && length > SPARSE_INDEX_LIMIT) sparse = true;
      }
      return !sparse;
    },
    stmt: () => !sparse,
    type: () => true,
  });
  return sparse;
}

/** The typed reads that answer a ScrBytes: Node answers a Buffer, and
 * scr_lib.c's read entries brand it, so a typed read makes a Buffer value.
 * A spawnSync capture (spawnRes.stdoutBytes/stderrBytes) arrives from
 * scr_child_capture.c, whose accessors stamp the same brand. */
const FS_READ_BYTES_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "fs.readFileSyncBuf",
  "fs.readFileSyncBytes",
  "fs.readFdSyncBytes",
  "fsp.readFileBytes",
  "fileHandle.readFileBytes",
  "spawnRes.stdoutBytes",
  "spawnRes.stderrBytes",
]);

/** The entries that need the JavaScript object model build (t262-da §J):
 * the runtime code a JavaScript source reaches for builtin intrinsics,
 * array attributes, BigInt views, handle property tables and buffer views
 * that no typed program can observe. Empty until the first slice lands
 * (A1 adds dyn.intrinsic); the slices share one SCR_JS_OBJECT_MODEL build
 * of every unit they touch instead of one build column per feature. */
export const JS_OBJECT_MODEL_LIB_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  // Resizable ArrayBuffers and growable SharedArrayBuffers (t262-dc C2), and
  // the arming call that turns on the buffer views registry.
  "arrayBuffer.newResizable",
  "sharedArrayBuffer.newGrowable",
  "arrayBuffer.armMutable",
  // The typed-array callback methods' entry guard and live element read
  // (t262-dc2), emitted only for a mutableBuffers program; the symbols live
  // in the object model build of scr_bytes.c beside the registry.
  "bytes.requireLive",
  "bytes.itemDyn",
]);

/** The member name Object.prototype answers as an accessor (protoAccessor):
 * a dynamic read (`dynKeyGet`) or a dynamic key write names it. */
export function isProtoKeyLiteral(node: IrExpr): boolean {
  return node.kind === "strLit" && node.value === "__proto__";
}

/** The dynamic key operations whose member-name argument reaches the write
 * path (dyn.keySet, and the bag entries a JavaScript source's object
 * literals use). */
const PROTO_KEY_LIB_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "dyn.bagGet",
  "dyn.bagSet",
  "dyn.keySet",
]);

/** The WebAssembly namespace's stack-switching members, which the default
 * scr_wasm.c build does not carry. A read of one of these names on a dynamic
 * value reaches the same namespace object the WebAssembly global does. */
const WASM_JSPI_MEMBER_NAMES: ReadonlySet<string> = new Set([
  "promising",
  "Suspending",
  "SuspendError",
]);

/** The JavaScript object model build's program facts (t262-da §J): every
 * runtime feature that shares the one SCR_JS_OBJECT_MODEL build ORs in here
 * (BigInt views today, array attributes and handle property tables next), so
 * pack selection and the source build (RUNTIME_DEFINES, the library's
 * cflags) agree on when the build is on. */
export function jsObjectModelFact(features: {
  jsObjectModel?: boolean;
  bigintBytes?: boolean;
  handleProps?: boolean;
  mutableBuffers?: boolean;
  protoAccessor?: boolean;
  sparseArrays?: boolean;
  /** Node-API addon programs: the property and array surface an addon
   * drives (dense array writes, descriptors) needs the object model build. */
  napi?: boolean;
}): boolean {
  return (
    features.jsObjectModel === true ||
    features.napi === true ||
    features.bigintBytes === true ||
    features.handleProps === true ||
    features.mutableBuffers === true ||
    features.protoAccessor === true ||
    features.sparseArrays === true
  );
}

/** The Function.prototype and Object.prototype members a function's own
 * data property can shadow, the names the runtime's function-property write
 * path creates and its call/apply/bind and valueOf dispatch read first
 * (`fn.call = f`). Mirrors the reserved list in
 * packages/runtime/src/scr_json.c. */
const FN_OWN_MEMBER_NAMES: ReadonlySet<string> = new Set([
  "apply",
  "bind",
  "call",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "valueOf",
]);

/** The keyed operations that create or remove an own property; the member
 * name is the second argument. */
const FN_MEMBER_KEY_LIB_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "dyn.defineProperty",
  "dyn.reflectDefineProperty",
  "dyn.definePropertyShapes",
  "dyn.keyDelete",
  "dyn.keyDeleteComputed",
  "dyn.keySet",
  "dyn.keySetComputed",
]);

/** The lifted helper every `Object.defineProperty` on a dynamic target
 * becomes (class-dynamic-dispatch.ts). Its body forwards to
 * dyn.defineProperty through parameters, so the key a call site spells is
 * visible only at the call into it, not at the library call inside. */
const FN_OWN_DEFINE_HELPER = "%dyn.class.defineProperty";

/** The target and key of a node that creates or removes an own property:
 * the keyed library calls, or a call into the lifted define helper. Whether
 * the node is a definition (whose receiver must be able to be a function) or
 * a keyed write or delete (which names the shadow itself once its key
 * spells it). */
function ownMemberOp(
  node: IrExpr,
): { target: IrExpr | undefined; key: IrExpr | undefined; definition: boolean } | undefined {
  if (node.kind === "libCall") {
    if (!FN_MEMBER_KEY_LIB_FNS.has(node.fn)) return undefined;
    return {
      target: node.args[0],
      key: node.args[1],
      definition: node.fn.startsWith("dyn.define"),
    };
  }
  if (node.kind === "call" && node.callee === FN_OWN_DEFINE_HELPER)
    return { target: node.args[0], key: node.args[1], definition: true };
  return undefined;
}

/** The name a key expression spells, followed through the hidden local a
 * keyed operation evaluates it into (lower-exprs.ts lowerDynMemberAssignment
 * and the definition paths store the member name in a local first) and the
 * dynamic box a string key takes. Undefined when the key is not a literal
 * the source spells. */
function spelledMemberName(expr: IrExpr, definitions: Map<string, IrExpr>): string | undefined {
  let node: IrExpr | undefined = expr;
  for (let step = 0; node !== undefined && step < 8; step++) {
    if (node.kind === "strLit") return node.value;
    if (node.kind === "dynFrom") node = node.value;
    else if (node.kind === "varRef") node = definitions.get(node.localId);
    else return undefined;
  }
  return undefined;
}

/** Whether a value of this type can reach the write path as a function: the
 * typed callables (`func`, and a class value, whose runtime node is its
 * constructor function) and the unchecked dynamic tiers, where the program
 * stores whatever it likes. Every other type boxes to an object or a
 * primitive, whose property table is the ordinary one. */
function typeHoldsCallable(type: IrType): boolean {
  return (
    type.kind === "func" || type.kind === "classval" || type.kind === "dyn" || type.kind === "jsval"
  );
}

/** Whether the receiver of a definition can be a function at run time. A
 * TYPED operand names its own kind (callable-properties.ts callableBox keeps
 * the boxed value's type); a checked-dynamic operand names nothing, so an
 * any-typed function among the values it holds reaches the write as one and
 * the definition must select the build that admits the own property. */
function mayHoldCallable(expr: IrExpr | undefined): boolean {
  if (expr === undefined) return false;
  return typeHoldsCallable(expr.kind === "dynFrom" ? expr.value.type : expr.type);
}

/** The inherited members only the SCR_FN_MEMBER_PROPS build of scr_json.c
 * has a VALUE for (scr_fn_inherited_value), which a read that spells them
 * selects: the default build answers their member calls through the native
 * lowering and reads the member itself as undefined, where a function
 * inherits it. `apply` has a value in every build. `toString` has one only
 * in that build too, but a spelled read of it cannot select the build: the
 * string conversion of a dynamic value (`String(value)`) lowers to that
 * very read, in programs that never name the member. */
const FN_INHERITED_VALUE_NAMES: ReadonlySet<string> = new Set(["bind", "call"]);

/** Members whose DELETE selects the build: the default build stores an own
 * `toString` on a function like any expando, and a delete then reveals the
 * inherited member, which only that build has a value for. */
const FN_REVEALED_BY_DELETE: ReadonlySet<string> = new Set(["toString"]);

/** The literal a read's key spells: bare for a dotted read, boxed for a
 * literal bracket (`fn["call"]` evaluates its key into the dynamic tier). */
function spelledReadKey(key: IrExpr): string | undefined {
  if (key.kind === "strLit") return key.value;
  return key.kind === "dynFrom" && key.value.kind === "strLit" ? key.value.value : undefined;
}

/** Whether the function reads one of those members as a value through the
 * checked-dynamic tier (`typeof fn.call`, `const c = fn.bind`, `fn["call"]`
 * on a value that may be a function): a keyed read whose key the source
 * spells. A key computed at run time cannot be proven one of the names, so
 * it keeps the build the rest of the program selects. */
function functionReadsInheritedMember(fn: IrFunction): boolean {
  let found = false;
  everyStmtList(fn.body, {
    expr: (node) => {
      if (!found && node.kind === "dynKeyGet") {
        const name = spelledReadKey(node.key);
        if (name !== undefined && FN_INHERITED_VALUE_NAMES.has(name)) found = true;
      }
      return !found;
    },
    stmt: () => !found,
  });
  return found;
}

/** Whether the module creates or removes an own property on a function:
 * `fn.call = f`, `Object.defineProperty(fn, "bind", …)`, `delete fn.apply`,
 * which JS answers with an own data property that shadows the inherited
 * member, or reads as a value an inherited member only that build
 * materializes (functionReadsInheritedMember), or deletes a `toString`
 * (FN_REVEALED_BY_DELETE). Such a program links the
 * SCR_FN_MEMBER_PROPS builds of scr_json.c (the member write/define/delete,
 * own-valueOf and inherited-value paths) and scr_dyn_invoke.c
 * (the own call/apply/bind dispatch), selected by the fnMemberProps rule;
 * every other program keeps those units' default objects, byte for byte. A
 * keyed write whose key spells one of the names counts even on a
 * checked-dynamic receiver, because the closure's table is the only object
 * kind those names shadow. A definition counts on a receiver that can be a
 * function: a typed callable, a class value, or a checked-dynamic value,
 * which may hold an any-typed function. Only a boxed non-callable (a record,
 * bytes, a handle) proves the definition never reaches the function path, so
 * a definition on one of those selects the default objects.
 *
 * The receiver proofs that read `f.call(this, …)` as the builtin rest on
 * the default objects, which refuse a function its own `call` and `apply`
 * (SC2020): a program this test selects keeps them only while its text
 * gives no function such a member
 * (frontend/lowering/module-member-this.ts refuseForwardsToOwnCall). */
export function moduleShadowsFunctionMember(mod: IrModule): boolean {
  return mod.functions.some((fn) => functionShadowsMember(fn) || functionReadsInheritedMember(fn));
}

/** One function's nodes: its hidden key locals are function-scope, and the
 * same `%setKey.0` id names a different value in every function, so the
 * definitions map must not cross a function boundary. */
function functionShadowsMember(fn: IrFunction): boolean {
  const definitions = new Map<string, IrExpr>();
  const assigns = new Map<string, IrExpr[]>();
  everyStmtList(fn.body, {
    expr: () => true,
    stmt: (node) => {
      if (node.kind === "assign") {
        const taken = assigns.get(node.localId);
        if (taken === undefined) assigns.set(node.localId, [node.value]);
        else taken.push(node.value);
        return true;
      }
      if (node.kind === "varDecl" && node.init !== null) definitions.set(node.localId, node.init);
      return true;
    },
  });
  for (const [localId, values] of assigns) {
    // A local assigned more than once could hold anything by the write.
    if (values.length === 1) definitions.set(localId, values[0]!);
    else definitions.delete(localId);
  }
  let found = false;
  everyStmtList(fn.body, {
    expr: (node) => {
      if (found) return false;
      // `Object.assign(fn, sources)` copies keys the IR cannot spell (a
      // package's exports object). A reserved name among them is an own
      // property Node stores on the function, so a target that can be a
      // function selects the build that admits it.
      if (node.kind === "libCall" && node.fn === "dyn.assignAll" && mayHoldCallable(node.args[0])) {
        found = true;
        return false;
      }
      const op = ownMemberOp(node);
      if (op === undefined) return true;
      const name = op.key === undefined ? undefined : spelledMemberName(op.key, definitions);
      if (name !== undefined && FN_REVEALED_BY_DELETE.has(name)) {
        found =
          node.kind === "libCall" &&
          (node.fn === "dyn.keyDelete" || node.fn === "dyn.keyDeleteComputed");
        return !found;
      }
      if (name === undefined || !FN_OWN_MEMBER_NAMES.has(name)) return true;
      // A definition also has to name a receiver that can be a function. A
      // typed record, bytes value, handle or collection boxes to an object,
      // but class and object lowering also define `constructor` on plain
      // objects, so a boxed non-callable proves the function-property path
      // never sees it. A checked-dynamic receiver proves nothing: an
      // any-typed function is one of the values it holds. A keyed write is
      // the shadow itself once it spells the name.
      found = op.definition ? mayHoldCallable(op.target) : true;
      return !found;
    },
    stmt: () => !found,
  });
  return found;
}

/** The class-table entries for the compression streams: a program that can
 * read the classes through the global object emits these without naming the
 * classes, and the unit that answers them links the zlib and Brotli engines. */
const COMPRESSION_CLASS_FNS: ReadonlySet<IrLibFn> = new Set<IrLibFn>([
  "webstream.compressClass",
  "webstream.compressInstanceOf",
]);

/** One rule per runtime feature, sorted by name. A new feature is an
 * entry here and its line in noRuntimeFeatures; RuntimeFeatures, the scan
 * and its early exit derive from this table. The lists above keep one
 * entry per line, sorted within each commented group, so changes that add
 * different entries touch different lines. */
const RUNTIME_FEATURE_RULES = {
  assert: rule({ prefixes: ["assert."] }),
  /** The program enters AsyncLocalStorage stores (store.run, enterWith,
   * a diagnostics_channel store binding) or reads the test runner's
   * context (getTestContext): its timer, immediate, tick and
   * queueMicrotask scheduling goes through the runtime's *_als entry
   * points, which carry the active stores into each callback. */
  asyncContext: rule({ fns: [...ASYNC_CONTEXT_LIB_FNS] }),
  /** node:async_hooks (scr_async_dyn.c's hook registry and scr_async.c's
   * execution-id core): the program starts tracking at startup —
   * scr_async_hooks_install is emitted — so timers, immediates and ticks
   * carry ids and enabled hooks dispatch. */
  asyncHooks: rule({ prefixes: ["ah."] }),
  /** The Date constructor reached as a value (`dyn.globalConstructor("Date")`),
   * a `date` IR type, or a `date.*` call: main() installs the dyn-invoke
   * unit's Date constructor hook, so `new` through a stored global
   * constructor builds one. */
  date: rule({
    prefixes: ["date."],
    types: ["date"],
    libCall: (node) => readsGlobalConstructor(node, "Date"),
  }),
  /** Map and Set the same way (their IR types, and the global constructors
   * read as values). */
  mapSet: rule({
    types: ["map", "set"],
    libCall: (node) => readsGlobalConstructor(node, "Map", "Set"),
  }),
  /** The weak collections: their values are checked-dynamic, so the
   * libCalls that name one are the fact. */
  weakCollections: rule({
    prefixes: ["weakMap.", "weakSet.", "weakRef."],
    libCall: (node) => readsGlobalConstructor(node, "WeakMap", "WeakSet", "WeakRef"),
  }),
  /** A `dyn.globalConstructor` whose name is not a literal can name any
   * constructor, so every family's install call is emitted. */
  dynConstructorAny: rule({
    libCall: (node) => node.fn === "dyn.globalConstructor" && node.args[0]?.kind !== "strLit",
  }),
  /** scr_wasm.c converts i64 values through BigInt, and BigIntStats reads
   * produce bigint values. */
  bigint: rule({
    fns: ["process.hrtimeValue"],
    prefixes: ["bigint.", "wasm.", "bigstats."],
    types: ["bigint"],
  }),
  /** BigIntStats member reads (`statSync(p, { bigint: true })` members) link
   * scr_stats_bigint.c. The bigint feature is broader than this unit: every
   * bigint value and wasm conversion turns it on, so gating the unit on it
   * would link the getters into programs that never name a stat member. */
  bigstats: rule({ prefixes: ["bigstats."] }),
  childProcess: rule({
    fns: [...CHILD_PROCESS_LIB_FNS],
    prefixes: CHILD_PROCESS_LIB_PREFIXES,
    types: ["child", "childStream", "childWriter", "spawnRes"],
  }),
  /** ChildProcess listener removal (off/removeListener) and the recorded
   * terminal signal (signalCode): scr_child_lifecycle.c, a unit of its
   * own so a program that never calls them keeps scr_child.c's layout. */
  childLifecycle: rule({
    fns: [
      "child.offSpawn",
      "child.offExit",
      "child.offClose",
      "child.offError",
      "child.signalCode",
    ],
  }),
  /** process.features (a flag read, an alias, `in`, Object.keys): the stable
   * flags object of scr_process_features.c, a unit of its own so every other
   * program keeps scr_lib.c's object. */
  processFeatures: rule({ fns: ["process.features"] }),
  /** spawnSync's and the exec/execFile callback form's `cwd`/`input`/
   * `shell` entries (SCR_CHILD_CP_OPTIONS): a build of scr_child.c of its
   * own, so a program that never passes those options keeps the default
   * object, byte for byte. */
  childOptionExt: rule({
    fns: [
      "cp.spawnSyncExt",
      "cp.spawnSyncExtEnv",
      "cp.spawnSyncDynamic",
      "cp.execFileCwd",
      "cp.execFileOpts",
      "cp.spawnArmed",
    ],
  }),
  /** node:cluster's module surface: scr_cluster.c, a unit of its own so a
   * program that never names cluster links nothing of it. The unit also
   * carries the %main cluster.init call and the worker-mode dispatch. */
  cluster: rule({
    fns: [
      "cluster.init",
      "cluster.isPrimary",
      "cluster.isWorker",
      "cluster.schedulingPolicy",
      "cluster.fork",
      "cluster.setup",
      "cluster.disconnect",
      "cluster.settings",
      "cluster.workers",
      "cluster.worker",
      "cluster.on",
      "cluster.off",
    ],
  }),
  /** A spawnSync capture read as a Buffer (spawnSync without an encoding
   * option): scr_child_capture.c, a unit of its own so a program that never
   * reads a capture keeps scr_child.c's layout — the memo's thread-local
   * state and its functions would otherwise move every symbol the linker
   * lays out after them. */
  spawnCaptureBytes: rule({
    fns: ["spawnRes.stdoutBytes", "spawnRes.stderrBytes"],
  }),
  /** The spawnSync result's `.error` property answers Node's
   * errnoException fields (errno, syscall, path, spawnargs). The fields
   * ride a build of scr_child.c of their own (SCR_CHILD_ERR_FIELDS), so a
   * program that never reads `.error` keeps the default object and the
   * result container exactly as they were. */
  childErrorFields: rule({ fns: ["spawnRes.error"] }),
  /** pause(), resume(), isPaused() and readableFlowing on a child's output
   * stream: Node's flowing state lives on the handle in a build of
   * scr_child.c of its own (SCR_CHILD_STREAM_FLOW), so a program that never
   * calls them keeps the default object, where a stream reads its pipe only
   * while it has a 'data' listener and holds nothing back. */
  childStreamFlow: rule({
    fns: ["stream.childPause", "stream.childResume", "stream.childIsPaused", "stream.childFlowing"],
  }),
  /** The program can register an 'error' listener on a ChildProcess: a
   * typed or an untyped registration, or a child that converts to an
   * untyped value, whose `on` the handle table serves. Such a program
   * installs the builder of a failed spawn's error object at start
   * (scr_child_error_event_install: errno, code, syscall, path and
   * spawnargs, one object for every listener). The settle path reaches
   * the builder only through that hook, so a program that spawns and can
   * never listen for 'error' links none of the property code. No unit and
   * no build of its own: the fact only decides the emitted call. */
  childErrorEvent: rule({
    fns: ["child.onError", "child.onDyn", "child.propsOnDyn"],
    expr: (node, tables) => node.kind === "dynFrom" && mentionsChild(node.value.type, tables()),
  }),
  /** scr_cipher.c over the mbedTLS archive; DEP0182 reports through the
   * process-warning unit, and unknown output encodings render through the
   * inspect unit. WebCrypto's encrypt, decrypt, wrapKey and unwrapKey
   * (scr_webcrypto_aes.c) link the same archive. */
  cipher: rule({
    fns: [
      "crypto.cipherNew",
      "crypto.cipherUpdate",
      "crypto.cipherFinal",
      "crypto.cipherSetAAD",
      "crypto.cipherSetAutoPadding",
      "crypto.cipherGetAuthTag",
      "crypto.cipherSetAuthTag",
      "webcrypto.encrypt",
      "webcrypto.decrypt",
      "webcrypto.wrapKey",
      "webcrypto.unwrapKey",
    ],
  }),
  copying: rule({
    expr: (node, _tables) =>
      (node.kind === "arrIntrinsic" && COPYING_ARR_METHODS.has(node.method)) ||
      (node.kind === "bytesIntrinsic" && COPYING_BYTES_METHODS.has(node.method)),
  }),
  dc: rule({ prefixes: ["dc."] }),
  /** dns.lookup lives in the dgram unit. */
  dgram: rule({ prefixes: ["dgram.", "dns."], types: ["dgramSocket"] }),
  /** A dgram socket converts to or from an untyped value (its handle box,
   * a boxed function or record that carries one): scr_dgram_dyn.c over
   * the dgram unit. */
  dgramDyn: rule({
    fns: ["dgram.isSocket"],
    expr: (node, tables) =>
      (node.kind === "dynFrom" && mentionsDgramSocket(node.value.type, tables())) ||
      (node.kind === "dynCheck" && mentionsDgramSocket(node.type, tables())),
  }),
  /** A TextEncoder, TextDecoder or StringDecoder record converts to or from an untyped
   * value (its handle box, or a boxed function, record or collection that
   * carries one): scr_text_codec_dyn.c. */
  textCodecDyn: rule({
    fns: ["text.codecIs"],
    expr: (node, tables) =>
      (node.kind === "dynFrom" && mentionsTextCodec(node.value.type, tables())) ||
      (node.kind === "dynCheck" && mentionsTextCodec(node.type, tables())),
  }),
  /** node:dns/promises: scr_dns_promises.c over the dgram unit. */
  dnsPromises: rule({ fns: ["dns.promisesLookup", "dns.promisesLookupService"] }),
  /** dns.Resolver and the resolve/reverse/setServers forms (the stub
   * resolver): scr_dns_resolve.c over the dgram unit, so programs that
   * only look up names keep their exact link line. */
  dnsResolve: rule({
    fns: [
      "dns.resolveChk",
      "dns.resolvePromise",
      "dns.resolveRrChk",
      "dns.resolveRrPromise",
      "dns.resolverNew",
      "dns.resolverIs",
      "dns.setServers",
      "dns.promisesSetServers",
      "dns.promisesGetServers",
    ],
  }),
  dynAsync: rule({
    initial: (mod) =>
      mod.workers === true ||
      // A program that names Symbol.asyncIterator reads the method off a
      // value whose class only the runtime knows (a native stream answers
      // its async iterator there), and the iterator it returns is the
      // checked-dynamic async unit's promise work.
      readsWellKnownSymbol(mod, "asyncIterator") ||
      readsWellKnownSymbol(mod, "asyncDispose") ||
      mod.functions.some(
        (fn) => fn.async === true && fn.generator === undefined && fn.returnType.kind === "dyn",
      ),
    // The legacy url functions, crypto.createCipheriv,
    // ecdh.setPublicKey and generateKeyPair's rsa-pss options emit their
    // deprecation warnings through the dyn-async unit (WebCrypto's
    // encrypt and decrypt link scr_cipher.c too), as do the
    // checked-dynamic Hmac constructors when their key is a CryptoKey
    // (DEP0203, scr_lib.c); scr_wasm.c boxes its handles and promises
    // through it.
    fns: [
      ...DYN_ASYNC_LIB_FNS,
      ...READABLE_DYN_ASYNC_LIB_FNS,
      ...LEGACY_URL_LIB_FNS,
      "crypto.cipherNew",
      "crypto.cipherSetAuthTag",
      "crypto.hmacNewDyn",
      "crypto.hmacNewAny",
      "webcrypto.encrypt",
      "webcrypto.decrypt",
      "webcrypto.wrapKey",
      "webcrypto.unwrapKey",
      "crypto.ecdhNew",
      "crypto.ecdhSetPublicKey",
      // crypto.fips reports DEP0093 once per process on its first read.
      "crypto.fipsGet",
      "webcrypto.keyObjectFrom",
      "webcrypto.keyObjectToCryptoKey",
      "crypto.generateKeyPairCb",
      "crypto.generateKeyPairSync",
      "crypto.signOneshotCb",
      "crypto.verifyOneshotCb",
      // existsSync's DEP0187 report (scr_fs_exists_dyn.c) defers through
      // this unit's warning queue.
      "fs.existsSyncValue",
      // A rejected entry's reason crosses as a checked-dynamic value
      // (Promise.allSettled's tuple form).
      "promise.entryReason",
    ],
    prefixes: [...READABLE_DYN_ASYNC_PREFIXES, "wasm."],
    expr: (node, tables) =>
      (node.kind === "awaitExpr" && node.type.kind === "dyn") ||
      // Rejection reasons cross as dyn values (allSettled's records, any's
      // AggregateError list).
      (node.kind === "intrinsic" &&
        (node.name === "promise.allSettled" || node.name === "promise.any")) ||
      (node.kind === "dynFrom" && boxesPromise(node.value.type, tables(), new Set())) ||
      // The resolve function of a promise that may be given a promise
      // adopts it (scr_make_resolve_dyn, and scr_resolve_adopt for a typed
      // promise).
      (node.kind === "newPromise" && node.resolves === true) ||
      (node.kind === "promiseWithResolvers" && resolversOfDyn(node.type, tables())),
  }),
  /** The Promise statics through Function.prototype.call with a foreign
   * constructor (scr_js_promise_generic.c): NewPromiseCapability(C), the
   * C.resolve lookup and the iterator protocol. */
  promiseGeneric: rule({ fns: ["promise.genericStatic"] }),
  /** EventEmitter and the stream classes as untyped constructor values
   * (scr_dyn_builtin_class.c), which call listeners through the dyn-invoke
   * unit, render unhandled 'error' payloads through the inspect unit and
   * create EventEmitter's private symbols through the symbol unit. */
  dynBuiltinClass: rule({
    fns: [...BUILTIN_CLASS_LIB_FNS],
  }),
  /** The stream classes as untyped constructor values with their stream
   * half (scr_dyn_builtin_stream.c): native stream state for constructor
   * functions, over the stream unit. */
  dynBuiltinStream: rule({ fns: ["dyn.builtinStreamClass"] }),
  /** A standard library prototype object read as a value in a JavaScript
   * source (scr_dyn_stdlib_prototype.c): `Date.prototype`. */
  stdlibPrototypeValue: rule({ fns: ["dyn.stdlibPrototype"] }),
  /** DataView.prototype read as a value in a JavaScript source, and its
   * members through it (scr_data_view_proto.c): the getter/setter family's
   * prototype object. */
  dataViewPrototypeValue: rule({ fns: ["dyn.dataViewPrototype"] }),
  /** The dynamic global object's answer for the Node globals the native
   * runtime does not implement (scr_global_host_absent.c, plus the
   * SCR_GLOBAL_HOST_ABSENT build of scr_node_builtin.c): a computed read of
   * the global object, or `… in globalThis` (host-globals.ts). */
  hostAbsentGlobals: rule({ fns: ["global.hostAbsent", "dyn.globalHas"] }),
  /** The stderr report of a deferred diagnostic that fires
   * (scr_deferred_fence.c): a runtimeFence whose message carries its
   * diagnostic's tag (deferred-fence.ts). */
  deferredFence: rule({ initial: moduleHasDeferredFence }),
  /** `fn.constructor = value` where the checker sees a function: the write
   * into the function's own property table (scr_dyn_fn_own.c). */
  functionOwnWrite: rule({ fns: ["dyn.fnOwnSet"] }),
  /** Array.prototype's generic algorithms over array-like receivers
   * (scr_dyn_array_like.c), which delegates every other name to the
   * dyn-invoke unit's array dispatch. */
  arrayLikeDispatch: rule({ fns: ["dyn.arrayLikeProtoCall"] }),
  /** A builtin prototype method as a function value (String's trim family,
   * RegExp's exec/test/toString; scr_dyn_builtin_methods.c). A native RegExp
   * whose methods are read through the checked-dynamic tier needs the unit
   * too, so the handle read answers the interned value (regexpMethodValueScan). */
  builtinMethodValue: rule({ fns: ["dyn.builtinMethodValue"], scan: regexpMethodValueScan }),
  dynInvoke: rule({
    initial: (mod) => mod.workers === true,
    scan: computedBufferMemberScan,
    fns: [
      ...DYN_INVOKE_LIB_FNS,
      ...UTIL_CALLABLE_LIB_FNS,
      ...BUILTIN_CLASS_LIB_FNS,
      "util.promisifyDyn",
      // A native Proxy converts and forwards Get through the invoke unit's
      // Object.prototype table (scr_dyn_inherited_member_hook).
      "dyn.proxyNew",
      "dyn.proxyRevocable",
      "buffer.prototypeMember",
      "buffer.prototypeObject",
      // scr_webstreams.c calls the iterators ReadableStream.from reads.
      "webstream.class",
      "webstream.from",
      "webstream.tee",
      "webstream.instanceOf",
      "webstream.install",
      // Readable.toWeb links scr_webstreams.c, which invokes the source's
      // sink members through scr_dyn_invoke.
      "webstream.toWebReadable",
      "webstream.toWebReadableDyn",
      "webstream.toWebReadableOpts",
      "webstream.toWebReadableDynOpts",
      "webstream.writableFromWeb",
      "webstream.writableFromWebOpts",
      "webstream.writableToWeb",
      "webstream.writableToWebDyn",
      "webstream.duplexFromWeb",
      "webstream.duplexFromWebOpts",
      "webstream.toWebDuplex",
      "webstream.toWebDuplexDyn",
      // scr_event_target.c's events.on reads the receiver's pause() and
      // resume() through scr_dyn_invoke when the compiler handed it no
      // method value.
      "event.on",
      "event.onEmitter",
      "events.onTyped",
      // scr_js_wrapper.c answers other values' tags through
      // scr_dyn_object_tag_of, and its prototype methods call scr_dyn_invoke.
      "wrapper.objectTag",
      "wrapper.new",
      "wrapper.toObject",
      // The Boolean prototype's methods run scr_js_wrapper_apply in the
      // same unit, which calls scr_dyn_invoke.
      "wrapper.booleanPrototype",
      // The generic Promise statics call C's resolve and the iterable's
      // next/return through scr_dyn_invoke.
      "promise.genericStatic",
    ],
    // Constant-key reads of Object.prototype member names, and of
    // Array.prototype method names on arrays, answer the inherited member
    // through scr_dyn_invoke.c.
    expr: (node, _tables) =>
      node.kind === "dynInvoke" ||
      (node.kind === "dynKeyGet" &&
        node.key.kind === "strLit" &&
        (INHERITED_MEMBER_NAMES.has(node.key.value) ||
          ARRAY_PROTOTYPE_MEMBER_NAMES.has(node.key.value))),
  }),
  /** The program has dynamic-tier jsval operations (js.* builtins, the
   * jsval pass): links the scr_js_* units (two-tier design I3). */
  dynTier: rule({ prefixes: ["js."] }),
  /** Checked-dynamic stream slots test values and pipe into JavaScript
   * stream objects (scr_stream_dyn.c). */
  streamDyn: rule({
    fns: [
      "stream.dynNative",
      "stream.dynNativePipe",
      "stream.pipeDyn",
      "stream.unpipeDyn",
      "stream.wrapDyn",
      "webstream.toWebDuplexDyn",
    ],
  }),
  /** Own properties JavaScript adds to runtime handles (scr_dyn_handle_props.c):
   * a Date, RegExp, Map, Set, weak collection, buffer or child. */
  handleProps: rule({ fns: ["handle.propsInstall", "handle.propsGrant"] }),
  /** Adoption (scr_decl_adopt.c): a dynamic object or array converted to a
   * record or array becomes a live capsule of the converted value. Linked
   * by the declaration-typed boundary's casts (and its boxed closures,
   * which adopt their arguments) and by every checked conversion at a typed
   * slot that shares its source. */
  declAdopt: rule({
    fns: ["dyn.declAdopt", "dyn.adoptShared", "dyn.adoptable"],
    initial: (mod) => mod.declBoundary === true,
    expr: (node) => node.kind === "dynCheck" && node.shared === true,
  }),
  // Checked conversions into package-declared types name the declaration
  // in their TypeError (scr_type_origin.c).
  typeOrigins: rule({ initial: (mod) => (mod.declOrigins?.length ?? 0) > 0 }),
  /** for await over checked-dynamic values (scr_dyn_for_await.c). */
  dynForAwait: rule({ fns: ["dyn.asyncIteratorOpen", "dyn.asyncIteratorWasSync"] }),
  /** for-of over a checked-dynamic array stepped by index
   * (scr_dyn_array_iter.c). */
  dynArrayIter: rule({ fns: ["dyn.arrayIterFast", "dyn.arrayIterAt", "dyn.arrayIterDone"] }),
  /** A keyed collection's prototype as a value, Map.prototype's members,
   * the constructors' adder lookup and the ES2025 Set compositions over a
   * set-like (scr_dyn_collections.c). The unit calls into the dyn-invoke
   * unit for prototype members and the symbol unit for Symbol.iterator and
   * Symbol.toStringTag, so each of those rules lists these entry points
   * too. */
  dynCollections: rule({ fns: [...DYN_COLLECTION_LIB_FNS] }),
  /** Object.isExtensible and Object.isSealed of a value typed dynamically
   * (scr_dyn_integrity.c, a unit of its own so scr_json.c keeps its layout). */
  dynIntegrityQueries: rule({ fns: ["dyn.isExtensibleQuery", "dyn.isSealedQuery"] }),
  /** Reflect.getPrototypeOf's primitive-target check (scr_dyn_reflect_proto.c,
   * a unit of its own so scr_json.c keeps its layout). */
  reflectProtoTarget: rule({ fns: ["dyn.reflectGetPrototypeTarget"] }),
  /** The prototype read of a class test's walk, `value instanceof C` of an
   * untyped value (scr_dyn_class_test.c, a unit of its own so scr_json.c
   * keeps its layout). */
  classTestPrototype: rule({ fns: ["dyn.classTestPrototype"] }),
  /** `delete` of a key a record's type does not declare, removed from the
   * record's kept source (scr_record_source_delete.c, a unit of its own so
   * scr_json.c keeps its layout). */
  recordSourceDelete: rule({ fns: ["record.sourceDelete"] }),
  /** A program that can register a rejection listener: the
   * rejectionHandled / unhandledRejection registrations (or any process
   * event, or a Node island). Selects the owed-queue hooks in scr_async.c;
   * without a listener no notification runs, so the queue is unreachable
   * and dropped. */
  rejectionEvents: rule({
    fns: ["process.onRejectionHandled", "process.onUnhandledRejection"],
  }),
  /** A partial record assertion to a type whose values may be frozen
   * (scr_record_view_frozen.c): a view of such a type shares the frozen bit
   * with frozen records, and the unit tells the two apart. The frontend
   * keeps the asserted type and the literal's own type freezable together
   * (frozen-records.ts), so the asserted type decides. */
  recordViewFrozen: rule({
    expr: (node, tables) =>
      node.kind === "dynCheck" &&
      node.partialView === true &&
      node.type.kind === "record" &&
      tables().records.get(node.type.shapeId)?.freezable === true,
  }),
  /** A generator that binds its parameters at the call (scr_gen_bind.c):
   * the spawn wrapper's eager step imports the bind helper, and every other
   * program links the default runtime objects. */
  genBind: rule({
    initial: (mod) => mod.functions.some((fn) => fn.generator?.bindAtCall === true),
  }),
  /** A generator function reads `this` (dyn.generatorThis): its body runs
   * on the generator's fiber after the call returned, so the program's
   * spawn wrappers record the call's receiver (scr_gen_capture_receiver).
   * A program without the read records none: its generators take no
   * dynamic value. */
  genReceiver: rule({ fns: ["dyn.generatorThis"] }),
  /** Native 64-bit integers and their int.* conversions (scr_ints.c): a
   * module that uses the `i64`/`u64` kinds or an int.* libCall. TypeScript
   * never emits either, so no TypeScript program turns this on and no
   * default runtime object changes. */
  ints: rule({ prefixes: ["int."], types: ["i64", "u64"] }),
  /** Captured stack frames for producer entry wrappers (scr_traceback.c):
   * the traceback.capture call. Absent for every TypeScript program, whose
   * stacks arrive through Error.stack and util.getCallSites. */
  tracebacks: rule({ prefixes: ["traceback."] }),
  /** Decimal digit forms for Go/Python float formatting
   * (scr_float_digits.c): the four num.* digit calls. Absent for every
   * TypeScript program, which formats through num.toFixed/toExponential. */
  floatDigits: rule({
    fns: ["num.f64ShortestDigits", "num.f32ShortestDigits", "num.f64FixedEven", "num.f64ExpEven"],
  }),
  /** Buffer.prototype methods called on checked-dynamic values
   * (scr_bytes_dyn.c). */
  dynBuffer: rule({
    // Buffer.prototype members read as values, and Buffer members read with
    // a computed key, dispatch to the same entries.
    fns: ["buffer.prototypeMember", "buffer.prototypeObject"],
    scan: computedBufferMemberScan,
    expr: (node, _tables) => node.kind === "dynInvoke" && DYN_BUFFER_METHODS.has(node.method),
  }),
  /** Checked-dynamic reads that answer Buffer.prototype methods by name
   * (`buf[name]`, `buf.indexOf` as a value, Buffer.prototype): the program
   * installs scr_bytes_dyn.c's member hook, which references every
   * scr_dyn_invoke_buffer entry. */
  dynBufferMembers: rule({
    fns: ["buffer.prototypeMember", "buffer.prototypeObject"],
    scan: computedBufferMemberScan,
  }),
  /** Buffer.prototype as a value: the program installs the symbol unit's
   * Symbol.for for scr_bytes_dyn.c, which registers
   * Symbol(nodejs.util.inspect.custom) as one of its keys. */
  bufferPrototypeObject: rule({ fns: ["buffer.prototypeObject"] }),
  /** util.inspect read as a value (insp.inspectFunction): the function
   * object the runtime builds carries
   * Symbol.for('nodejs.util.inspect.custom') as `custom`, so the program
   * installs the symbol unit's Symbol.for for it. */
  inspectFunctionValue: rule({ fns: ["insp.inspectFunction"] }),
  /** Inspection over an options value the program passes at run time: every
   * entry that reads an options object (util.inspect's own arguments,
   * console.dir, util.formatWithOptions). The reader takes the options'
   * members from the checked-dynamic value, so the callbacks they can carry
   * (a stylize callback, a sorted comparator) are the SCR_INSPECT_CALLBACKS
   * build of scr_inspect.c, the only build whose option calls reach the
   * dynamic tier. Literal options lower to the typed inspect primitives, so
   * a program with those keeps the default inspect object. */
  inspectRuntimeOptions: rule({
    // A call through the function value (`const f = inspect; f(value, opts)`)
    // is a dynamic invocation of the function object `insp.inspectFunction`
    // builds, so the options reach the reader without a call site to name:
    // a program that reads inspect as a value keeps the callbacks build, or
    // its run-time options would fence where the direct call does not.
    fns: [
      "insp.inspect",
      "insp.inspectDir",
      "insp.inspectValue",
      "insp.formatWithOptions",
      "insp.inspectFunction",
      // A Console built with `inspectOptions` renders through the same
      // options reader, so the callbacks those options carry at run time
      // belong to the callbacks build too.
      "console.instWriteArgs",
      "console.instDirArgs",
      "console.instDirxmlArgs",
      "console.instTraceArgs",
      "console.instAssertArgs",
      "console.instGroupArgs",
      "console.instTable",
      "console.table",
    ],
    // A Console built with run-time inspectOptions formats through that
    // options reader whether its methods are called directly or read as
    // values first (`const log = styled.log; log(value)`). A member read is a
    // dynamic key of the instance, so no call site names the reader, and only
    // the callbacks build answers a stylize callback or a sorted comparator
    // the options carry.
    libCall: (node) =>
      node.fn === "console.new" && node.args.length > 4 && !isDynUndefined(node.args[4]!),
  }),
  /** createRequire's require and require.resolve with specifiers computed
   * at run time (scr_require.c). */
  computedRequire: rule({
    fns: [
      "module.requireComputed",
      "module.resolveComputed",
      "module.findPackageJSON",
      "module.findPackageJSONMissing",
    ],
  }),
  /** An untyped path of a synchronous fs function in a JavaScript source
   * (scr_fs_path_value.c): a unit of its own, so no other executable
   * changes. */
  fsPathValue: rule({
    fns: [
      "dyn.validateFsPath",
      "dyn.validateFsPathValue",
      "fs.readFdDyn",
      "fs.readFdBytesDyn",
      "fs.writeFdDyn",
      "fs.writeFdOptionsDyn",
    ],
  }),
  /** Builtin functions read as values (scr_builtin_values.c). */
  builtinValues: rule({
    fns: [
      "buffer.byteLenValue",
      "buffer.allocValue",
      "fs.realpathValue",
      "fsp.realpathDyn",
      "buffer.constructor",
      "buffer.installValue",
      "buffer.staticValue",
      "buffer.prototypeMember",
      "buffer.prototypeObject",
      "dyn.validateString",
      "dyn.validateStrings",
      "path.resolveValue",
      "path.parseValue",
      "path.formatValue",
      "path.toNamespacedValue",
      "dyn.installBuiltinStatics",
    ],
  }),
  /** The stream unit emits through the emitter unit, also when the
   * program constructs no stream (a pipeline of functions). */
  /** scr_ecdh.c over the mbedTLS archive; DEP0031 reports through the
   * process-warning unit, and unknown encodings and formats render through
   * the inspect unit. */
  ecdh: rule({
    fns: [
      "crypto.ecdhNew",
      "crypto.ecdhConvertKey",
      "crypto.ecdhGenerateKeys",
      "crypto.ecdhComputeSecret",
      "crypto.ecdhGetPublicKey",
      "crypto.ecdhGetPrivateKey",
      "crypto.ecdhSetPrivateKey",
      "crypto.ecdhSetPublicKey",
    ],
  }),
  /** scr_dh.c over the mbedTLS archive, also for checkPrime and
   * generatePrime; unknown encodings and argument values render through
   * the inspect unit. */
  dh: rule({ fns: [...DH_LIB_FNS] }),
  /** Argon2: scr_argon2.c. */
  argon2: rule({ fns: ["crypto.argon2Sync", "crypto.argon2Cb"] }),
  /** ML-KEM (mlkem-native): links the vendored archive and the scr_mlkem.c
   * wrapper when a string literal names a parameter set or the program
   * encapsulates/decapsulates through pki; the wrapper and the pki unit
   * select each other (LINK_FEATURE_REQUIREMENTS), since pki reaches ML-KEM
   * by run-time algorithm and key names. */
  mlkem: rule({ fns: ["crypto.encapsulate", "crypto.decapsulate"], scan: mlkemNameScan }),
  emitter: rule({
    initial: (mod) =>
      mod.workers === true || (mod.classes ?? []).some((c) => c.name === RUNTIME_EMITTER_CLASS),
    // The events-module helpers whose receiver is resolved at runtime
    // answer a NodeEventTarget (a MessagePort) or a Worker through its
    // emitter, so those calls link the emitter unit as well.
    fns: [
      ...STREAM_LIB_FNS,
      ...BUILTIN_CLASS_LIB_FNS,
      "event.targetListeners",
      "event.targetListenersDyn",
      "event.targetListenerCount",
      "event.targetListenerCountDyn",
      "event.targetGetMax",
      "event.targetSetMax",
      "event.onceTarget",
      "event.onceTargetSignal",
      "event.on",
      "event.onEmitter",
      "events.onTyped",
    ],
    prefixes: ["emitter.", ...STREAM_LIB_PREFIXES],
  }),
  /** Subclasses of the runtime EventTarget/Event bases tear down and box
   * through the EventTarget unit even when no event.* libCall survives. */
  /** The event-target unit also carries events.addAbortListener, which a
   * dgram socket's options.signal is subscribed through: a createSocket
   * call whose checked-dynamic argument can be an options record needs it
   * (a bare type string does not). */
  eventTarget: rule({
    initial: (mod) =>
      (mod.classes ?? []).some(
        (c) => c.name === RUNTIME_EVENT_TARGET_CLASS || c.name === RUNTIME_EVENT_CLASS,
      ),
    // util.debounce and util.throttle register options.signal's listener.
    // events.on's typed-emitter iterator lives in scr_event_target.c too.
    fns: [
      "events.addAbortListener",
      "events.onTyped",
      "util.aborted",
      "util.debounce",
      "util.throttle",
      ...ABORT_SIGNAL_LIB_FNS,
      "perf.resourceMark",
      "perf.addListener",
      "perf.onHandlerSet",
    ],
    prefixes: ["event."],
    libCall: (node) =>
      // spawn's `signal` option registers through addAbortListener. A call
      // keeps the slot (the lowering always passes fifteen arguments); an IR
      // fixture may spell fewer, and an absent one means no signal.
      (node.fn === "cp.spawnArmed" &&
        node.args[14] !== undefined &&
        !isDynUndefined(node.args[14])) ||
      // net.Socket's constructor options read options.signal at run time and
      // attach it through addAbortListener; the lowering's flag says the
      // emitted call references that helper (a dynamic options value, or a
      // literal naming a signal). Without the flag the bare form links the
      // net unit alone.
      (node.fn === "net.socketNew" &&
        (node.args[2] === undefined ||
          (node.args[2].kind === "boolLit" && node.args[2].value === true))) ||
      // dgram's createSocket options form reads options.signal at run time
      // and closes the socket on abort through addAbortListener. Only the
      // options form: the bare type string links the dgram unit alone.
      ((node.fn === "dgram.createSocket" || node.fn === "dgram.createSocketCb") &&
        dgramCreateReadsSignal(node.args[0])) ||
      // A program that reads one of these classes as a value may build or
      // call one (dyn.globalConstructor), and the construction runs this
      // unit.
      readsGlobalConstructor(node, "Event", "CustomEvent", "EventTarget"),
  }),
  /** util.MIMEType and util.MIMEParams (scr_mime.c). */
  mime: rule({ prefixes: ["mime."] }),
  /** node:sqlite over the vendored SQLite engine (scr_sqlite.c and the
   * vendored SQLite archive). A program that imports the module without
   * reaching a lowered member links neither. */
  sqlite: rule({ prefixes: ["sqlite."] }),
  /** A program that calls process.dlopen loads a Node-API addon: links
   * scr_napi.c, the runtime's napi_* C ABI and addon loader. The unit is
   * the only code an addon resolves against, and the executable link
   * exports its symbols for that reason alone. Every other program links
   * neither the unit nor a single exported symbol. */
  napi: rule({ fns: ["process.dlopen"] }),
  /** Web streams in checked-dynamic code (scr_webstreams.c). */
  webStreams: rule({ prefixes: ["webstream."] }),
  /** A program that builds a Blob or File can hand one to fetch: selects
   * scr_fetch.c's SCR_WEB_BODIES build, which sends the blob's bytes and
   * type as Node does. A body read that produces a Blob (Response.blob and
   * Request.blob, the lowered call or the member-table dispatch) builds one
   * too, and the value it hands back is a body the same way. An
   * fs.openAsBlob result is such a Blob, and handing it to fetch straight
   * from the promise is the ordinary use, so its call selects the build
   * too. Every other program keeps the default fetch unit, byte for byte. */
  webBodies: rule({
    scan: computedBlobBodyScan,
    prefixes: ["blob."],
    fns: ["fetch.responseBlob", "fs.openAsBlob"],
    expr: (node) =>
      (node.kind === "dynInvoke" && node.method === "blob") ||
      (node.kind === "dynCall" &&
        node.callee.kind === "dynKeyGet" &&
        node.callee.key.kind === "strLit" &&
        node.callee.key.value === "blob"),
  }),
  /** AbortController and AbortSignal (scr_abort.c, or the fetch unit).
   * A WritableStream controller's signal is one (scr_webstreams.c), and
   * util.transferableAbortSignal/Controller are the util face of the same
   * handles. */
  abortSignal: rule({
    prefixes: ["abort.", "webstream."],
    fns: [
      "util.transferableAbortSignal",
      "util.transferableAbortController",
      // A test's t.signal (scr_test.c): the abort unit supplies its
      // controller through scr_abort.c's helpers.
      "test.ctxSignal",
      // IncomingMessage.signal (scr_http.c) uses the same helpers.
      "http.reqSignal",
    ],
    // A program that reads the AbortController class as a value may build
    // one (dyn.globalConstructor), and the construction runs this unit.
    libCall: (node) => readsGlobalConstructor(node, "AbortController"),
    // Readable.from(iterable, options): its `signal` option adds the abort
    // listener through this unit. A literal options value is read here; an
    // opaque one may carry the member, so it selects the unit too.
    expr: (node) =>
      node.kind === "libCall" &&
      node.fn === "readable.fromDyn" &&
      node.args[1] !== undefined &&
      (node.args[1]!.kind !== "dynObjLit" ||
        (node.args[1]!.fields ?? []).some(
          (f) => f.key.kind === "strLit" && f.key.value === "signal",
        )),
  }),
  /** IncomingMessage.signal: the message's abort signal is an
   * AbortController, so a program that reads it links the signal unit
   * (scr_abort.c) without touching fetch. A checked-dynamic read of the
   * member reaches the abort unit through the handle's dyn dispatch, where
   * no libCall names it; only node:http's message has one, so the read
   * selects the unit only in a program that uses http (dynSignalKey). */
  httpSignal: rule({
    fns: ["http.reqSignal"],
  }),
  /** A checked-dynamic member read that can name `signal` (a runtime key,
   * or the literal). The only handle whose dynamic dispatch reaches the
   * abort unit is IncomingMessage's, which a program using node:http holds;
   * gating the fact on http keeps scr_abort.c out of every other dynamic
   * program while an untyped `req[key]` read still links it. */
  dynSignalKey: rule({
    expr: (node) =>
      node.kind === "dynKeyGet" && (node.key.kind !== "strLit" || node.key.value === "signal"),
  }),
  /** The request body's Readable bridge (the SCR_HTTP_BODY_ITER build of
   * scr_http.c): a typed for-await over an IncomingMessage lowers to
   * http.reqBodyStream, the only fact that reaches the bridge (the
   * checked-dynamic tier answers no message's Symbol.asyncIterator). A
   * program that never iterates a message links the default scr_http.o and
   * none of the stream unit the bridge needs. */
  httpBodyIter: rule({
    fns: ["http.reqBodyStream"],
  }),
  /** assert.ifError renders a non-Error value with util.inspect's defaults.
   * The inspect unit installs its scr_insp_dyn entry only in the
   * SCR_ASSERT_INSPECT_OPS build, and the emitter calls scr_inspect_install()
   * from main() and the library initializer for this fact: the table is
   * deliberately not a constructor, since .init_array is a linker GC root
   * that would keep the whole dyn renderer in every program printing. */
  assertIfErrorDyn: rule({
    fns: ["assert.ifErrorDyn"],
    // assert.ifError used as a VALUE — stored, passed to another function,
    // destructured, or run through Reflect.apply/call/bind — reaches the
    // same runtime entry through the dynamic tier, where the direct-call
    // libCall above does not exist. The value read itself names the method.
    libCall: (node) =>
      node.fn === "assert.methodValue" &&
      node.args[0]?.kind === "strLit" &&
      node.args[0].value === "ifError",
  }),
  /** util.debounce and util.throttle (scr_util_timing.c). */
  utilTiming: rule({ fns: ["util.debounce", "util.throttle"] }),
  /** util.markPromiseAsHandled (scr_util_mark_handled.c): it reports its
   * argument check through the checked-dynamic description, so the
   * dyn-async unit comes with it. */
  utilMarkPromiseAsHandled: rule({ fns: ["util.markPromiseAsHandled"] }),
  /** util.setTraceSigInt (scr_util_trace_sigint.c): a no-op for compiled
   * programs, kept behind its own unit so nothing else links it. */
  utilTraceSigInt: rule({ fns: ["util.setTraceSigInt"] }),
  /** events.once(emitter, name, options), and events.once over a name the
   * program does not resolve to a typed tuple (scr_events_once_signal.c). */
  eventsOnceSignal: rule({ fns: ["events.onceSignal", "events.onceAny"] }),
  fetch: rule({ prefixes: ["fetch."] }),
  /** The Proxy global's descriptor and set paths (scr_dyn_proxy_ops.c):
   * every `new Proxy(...)` lowers to dyn.proxyNew, a read of the constructor
   * as a value builds one through it, and a computed read of the global
   * object (global.hostAbsent, dyn.globalHas) could reach the constructor by
   * a name the compiler cannot see. A program that can reach a proxy keeps
   * the unit, so `Proxy` is never undefined where Node has it, and every
   * entry point the object model calls stays installed. */
  proxy: rule({
    fns: ["dyn.proxyNew", "global.hostAbsent", "dyn.globalHas"],
    libCall: (node) => readsGlobalConstructor(node, "Proxy"),
  }),
  /** The Proxy runtime implementation (scr_dyn_proxy.c): the handler traps,
   * typed targets, revocable proxies and the spec invariants. Every
   * `new Proxy(...)` lowers to dyn.proxyNew, Proxy.revocable to
   * dyn.proxyRevocable, a read of the constructor as a value builds one
   * through it, and a computed read of the global object (global.hostAbsent,
   * dyn.globalHas) could reach the constructor by a name the compiler cannot
   * see. A program that can reach a proxy links the unit, so `Proxy` is never
   * undefined where Node has it. */
  nativeProxy: rule({
    fns: ["dyn.proxyNew", "dyn.proxyRevocable", "global.hostAbsent", "dyn.globalHas"],
    libCall: (node) => readsGlobalConstructor(node, "Proxy"),
  }),
  /** The URLPattern global: scr_urlpattern.c. A program that only reads the
   * constructor as a value still builds patterns through it, so the read
   * counts like a construction. */
  urlPattern: rule({
    fns: ["urlpattern.new", "urlpattern.is"],
    libCall: (node) => readsGlobalConstructor(node, "URLPattern"),
  }),
  /** The WebSocket client (the global WebSocket class): scr_websocket.c. */
  webSocket: rule({ fns: ["websocket.new", "websocket.is"] }),
  fileHandle: rule({ types: ["fileHandle"] }),
  /** filehandle.readableWebStream (scr_fs_web_stream.c): the handle's
   * content as a byte-oriented web stream, its own gated unit. */
  fsWebStream: rule({ fns: ["fileHandle.readableWebStream"] }),
  /** fs.openAsBlob: the Blob over a file's bytes (scr_fs_blob.c), which
   * reads the file on demand through the file handle unit. */
  fsOpenAsBlob: rule({ fns: ["fs.openAsBlob"] }),
  fsWatch: rule({ prefixes: ["fs.watch", "watcher."], types: ["fsWatcher"] }),
  /** fs.Utf8Stream: Node's buffered file writer (scr_fs_utf8_stream.c). */
  fsUtf8Stream: rule({ fns: ["fs.utf8StreamNew"] }),
  /** fs.watchFile / fs.unwatchFile (scr_watch_file.c): the stat-polling
   * half of the watching surface, gated on its own unit. */
  fsWatchFile: rule({
    fns: ["fs.watchFile", "fs.unwatchFile", "statWatcher.ref", "statWatcher.unref"],
    types: ["statWatcher"],
  }),
  /** fsPromises.watch (scr_watch_async.c): the async iterable the
   * `for await` lowering drains, over the fs.watch watcher unit. */
  fsWatchEvents: rule({
    fns: ["fsp.watch", "watchEvents.wait", "watchEvents.take", "watchEvents.close"],
    types: ["watchEvents"],
  }),
  /** A socket 'lookup' listener: the C main installs the net unit's
   * lookup records (scr_net_lookup_install). */
  netLookup: rule({ fns: ["net.sockOnLookup"] }),
  http: rule({
    prefixes: ["http.", "tls.", "https.", "http2."],
    types: ["httpReq", "httpRes", "httpClientReq", "secureCtx"],
  }),
  /** The real h2 surface (scr_http2.c); the legacy http2.* libCalls of the
   * allowHTTP1 slice are served by scr_http.c and scr_tls.c. */
  http2: rule({
    libCall: (node) => node.fn.startsWith("http2.") && !HTTP2_LEGACY_FNS.has(node.fn),
    types: ["http2Session", "http2Stream"],
  }),
  /** Intl over ICU: scr_intl.c plus the ICU archive and the data
   * file that ships beside the executable. The prefix is `icu.` because the
   * `intl.` libCalls are the engine-free fast paths — the embedded en-US
   * number format and the table-driven grapheme segmenter — which must keep
   * linking no ICU code. */
  icu: rule({ prefixes: ["icu."] }),
  /** A Console built with inspectOptions or colorMode formats its methods
   * through the runtime's option-aware entries: scr_inspect.c's console
   * entries with scr_console_native.c's argument forms. console.table
   * inspects its cells over the same options, and both tables color per
   * colorMode, so colorMode 'auto' reads the environment's color depth
   * (scr_tty_colors.c). */
  consoleOptions: rule({
    fns: [
      "console.table",
      "console.instTable",
      "console.instWriteArgs",
      "console.instDirxmlArgs",
      "console.instDirArgs",
      "console.instTraceArgs",
      "console.instAssertArgs",
      "console.instGroupArgs",
    ],
  }),
  /** scr_test.c renders thrown strings with the inspect unit's string
   * formatting; scr_util_callable.c wraps the inspect unit; readline's
   * terminal unit prints completion errors through it when there is a
   * completer. */
  inspect: rule({
    fns: [
      "global.native",
      // formatBigInt renders a bigint's digits in Node's form, and the
      // numericSeparator groups they take are inspect state.
      "bigint.inspect",
      // ERR_ARG_NOT_ITERABLE renders the value as util.format's %s does.
      "webstream.class",
      "webstream.from",
      // The compression streams' class and brand test link the web stream
      // unit too.
      "webstream.compressClass",
      "webstream.compressInstanceOf",
      // Readable.toWeb links the web stream unit, which renders a
      // non-iterable source (and a thrown member) through inspect.
      "webstream.toWebReadable",
      "webstream.toWebReadableDyn",
      "webstream.toWebReadableOpts",
      "webstream.toWebReadableDynOpts",
      "webstream.writableFromWeb",
      "webstream.writableFromWebOpts",
      "webstream.writableToWeb",
      "webstream.writableToWebDyn",
      "webstream.duplexFromWeb",
      "webstream.duplexFromWebOpts",
      "webstream.toWebDuplex",
      "webstream.toWebDuplexDyn",
      // ERR_UNKNOWN_ENCODING formats an encoding that is not a string with %s.
      "strdec.encodingValue",
      "webstream.install",
      "util.styleText",
      // ERR_UNHANDLED_ERROR quotes util.inspect of a non-Error payload.
      "emitter.emitErrorValue",
      // assert.ifError renders a non-Error value with util.inspect's
      // defaults (compact, depth 2).
      "assert.ifErrorDyn",
      "crypto.cipherNew",
      "webcrypto.encrypt",
      "webcrypto.decrypt",
      "webcrypto.wrapKey",
      "webcrypto.unwrapKey",
      "crypto.ecdhNew",
      "crypto.ecdhConvertKey",
      ...DH_LIB_FNS,
      ...BUILTIN_CLASS_LIB_FNS,
      ...UTIL_CALLABLE_LIB_FNS,
    ],
    prefixes: ["insp.", "console.", "test."],
    libCall: (node) => node.fn === "rl.terminal" && !isDynUndefined(node.args[3]!),
  }),
  /** The JavaScript object model build (t262-da §J): every runtime feature
   * only a JavaScript source reaches shares one SCR_JS_OBJECT_MODEL build
   * of the units it touches, so a program with one of them selects that
   * build rather than a variant column of its own. The program has no
   * typed-to-dynamic bridge of its own to lose: jsObjectModel implies
   * dynTier. */
  jsObjectModel: rule({ fns: [...JS_OBJECT_MODEL_LIB_FNS] }),
  legacyTextDecoder: rule({
    fns: [...LEGACY_TEXT_DECODER_LIB_FNS],
    // A TextDecoderStream decodes whatever encoding it was constructed with:
    // its transform calls scr_text_decode_stream, whose UTF-8 half is the
    // default build and whose other encodings are the legacy one.
    libCall: (node) =>
      node.fn === "webstream.class" &&
      node.args[0]?.kind === "numLit" &&
      node.args[0].value === TEXT_DECODER_STREAM_CLASS,
    expr: (node, tables) =>
      (node.kind === "dynFrom" && mentionsTextDecoder(node.value.type, tables())) ||
      (node.kind === "dynCheck" && mentionsTextDecoder(node.type, tables())),
  }),
  /** The program calls mock.timers members: its timer calls go through
   * scr_test.c's mock-aware entry points. */
  mockTimers: rule({ prefixes: ["test.mockTimers", "test.ctxMockTimers"] }),
  net: rule({
    prefixes: NET_PREFIXES,
    types: [
      "netServer",
      "netSocket",
      "http2Session",
      "http2Stream",
      "httpReq",
      "httpRes",
      "httpClientReq",
      "secureCtx",
    ],
  }),
  /** Calls into Node.js (@scriptc/node): scr_node_island.c and the
   * SCR_NODE_ISLANDS build of the event loop unit. */
  nodeIsland: rule({ prefixes: ["nodeIsland."] }),
  nodeTest: rule({ prefixes: ["test."], types: ["testCtx"] }),
  /** scr_util_callable.c reads options through the parseArgs unit's
   * descriptors. */
  parseArgs: rule({ fns: [...PARSE_ARGS_LIB_FNS, ...UTIL_CALLABLE_LIB_FNS] }),
  /** perf_hooks event-loop metrics (eventLoopUtilization,
   * monitorEventLoopDelay): scr_perf_loop.c. */
  perfLoop: rule({
    fns: ["perf.idleTime", "worker.performance"],
    prefixes: ["perf.loop", "perf.eld", "perf.histo"],
  }),
  /** scr_pki.c over the mbedTLS archive: asymmetric KeyObjects and
   * signatures. */
  pki: rule({ scan: webCryptoAsymmetricScan, fns: [...PKI_LIB_FNS] }),
  /** scr_ed25519.c (the vendored libsodium Ed25519), linked with pki: a
   * string literal in the module names Ed25519. */
  ed25519: rule({ scan: ed25519NameScan }),
  processEvents: rule({ fns: [...PROCESS_EVENT_LIB_FNS, "util.styleText"], types: ["procStream"] }),
  /** scr_url_legacy.c parses and stringifies queries. */
  qs: rule({ fns: [...QS_LIB_FNS, ...LEGACY_URL_LIB_FNS] }),
  /** The kept-source read of a record-to-record conversion: a field the
   * target type declares and the source type does not answers the key the
   * source object carries, after asking whether the source holds the key
   * (scr_record_source_get.c). A unit of its own so a program that only
   * casts records keeps its base runtime objects byte for byte. */
  recordSourceGet: rule({ fns: ["record.sourceGet", "record.sourceHasKey"] }),
  /** `join` on an array whose element type is `string`: the backend calls
   * the typed entry (scr_arr_join_str.c), which joins a hole-free string
   * array in two passes and hands every other array to scr_arr_join. A unit
   * of its own so a program that joins no string array links nothing of it. */
  arrJoinStr: rule({
    expr: (node, _tables) =>
      node.kind === "arrIntrinsic" &&
      node.method === "join" &&
      node.receiver.type.kind === "array" &&
      node.receiver.type.elem.kind === "string",
  }),
  /** scr_url_legacy.c lowercases and normalizes hostnames with the regex
   * unit's libunicode, the WHATWG URL host parser runs UTS #46 through
   * scr_idna.c (which links with the regex unit), NODE_DEBUG matching in
   * scr_util_callable.c and readline's terminal unit use the regex unit,
   * and locale case mapping runs its default conversion. */
  regex: rule({
    fns: [
      ...REGEX_LIB_FNS,
      ...LEGACY_URL_LIB_FNS,
      ...UTIL_CALLABLE_LIB_FNS,
      "rl.terminal",
      "str.localeCase",
      // win32.relative compares with String.prototype.toLowerCase's
      // Unicode case mapping.
      "path.win32Relative",
    ],
    // A program that reads the interned RegExp constructor as a value may
    // build or call one: the checked-dynamic construction runs the regex
    // engine, so link it as a regex literal does.
    libCall: (node) =>
      readsGlobalConstructor(node, "RegExp") ||
      (node.fn === "fs.callbackValue" &&
        node.args[0]?.kind === "strLit" &&
        node.args[0].value === "glob"),
    prefixes: URL_PREFIXES,
    expr: (node, _tables) =>
      node.kind === "regexLit" ||
      node.kind === "regexIntrinsic" ||
      (node.kind === "strIntrinsic" && CASE_MAPPING_STR_METHODS.has(node.method)),
    types: ["regex", "url"],
  }),
  searchParams: rule({ fns: ["url.searchParams"], prefixes: ["sp."], types: ["searchParams"] }),
  /** URL programs install the IDNA unit's ToASCII for the WHATWG host
   * parser (scr_url_idna_install). */
  urlIdna: rule({ prefixes: URL_PREFIXES, types: ["url"] }),
  /** A write completion callback that takes the error argument lowers
   * through writable.writeEcb: the SCR_STREAM_WRITE_ERRORS stream unit
   * publishes the error the adapter delivers. */
  streamWriteErrors: rule({ fns: ["writable.writeEcb", "writable.endEcb"] }),
  /** The program can pipe or unpipe a stream: pipe(), unpipe(), pipeline()
   * and compose() in every form, a call of a member named pipe or unpipe
   * (or a computed member) on an untyped value, which can reach a native
   * stream's own method, and either name as a string. It links
   * scr_stream_pipe_events.c, which installs Node's pipe lifecycle into
   * the stream unit: the destination hears 'unpipe' when it finishes,
   * closes or errors, and unpipe pauses the source as Node's does. A
   * program that never pipes links none of it. */
  streamPipeEvents: rule({
    fns: [
      "readable.pipe",
      "readable.pipeGeneral",
      "readable.unpipe",
      "stream.pipeline",
      "stream.pipelineDyn",
      "stream.pipelineStages",
      "stream.pipelineStagesDyn",
      "stream.compose",
      "stream.composeStages",
      "sp.pipeline",
      "sp.pipelineOpts",
      "sp.pipelineOptsSignal",
      "sp.pipelineStages",
      "sp.pipelineStagesOpts",
    ],
    expr: (node) =>
      (node.kind === "dynInvoke" &&
        (node.method === "pipe" ||
          node.method === "unpipe" ||
          node.calleeNameValue !== undefined)) ||
      (node.kind === "strLit" && (node.value === "pipe" || node.value === "unpipe")),
  }),
  /** An fs.ReadStream or fs.WriteStream whose options can hold a `signal`
   * (the options name it, or their type admits it): the
   * SCR_FS_STREAM_SIGNAL build of scr_fs_stream.c applies the signal as
   * Node's stream constructors do. The same calls link the event-target
   * unit (ABORT_SIGNAL_LIB_FNS), whose addAbortListener that build calls.
   * Every other program keeps the default fs stream unit, byte for byte. */
  fsStreamSignal: rule({
    fns: [
      "fs.createReadStreamSignal",
      "fs.createWriteStreamSignal",
      "fileHandle.createReadStreamSignal",
      "fileHandle.createWriteStreamSignal",
    ],
  }),

  /** The program holds a process output stream as a value: the
   * process.stdio lib call, process.stdioSlot for the write method's own
   * lowering, or a value of the process stream type, which becomes the
   * stream object when it is boxed (dyn.ts). Those are the only ways to the
   * stream object, and a replacement of its write method is a store into
   * that object, so this covers every program that can replace
   * process.stdout.write or process.stderr.write, whichever spelling, alias
   * or computed key the replacement uses. Beside
   * `nodeIsland` it links scr_node_island_stdio.c and the
   * SCR_NODE_ISLAND_STDIO build of scr_node_island.c, which make the
   * island's two output streams read and write the program's write slots;
   * every other program with islands keeps its island units unchanged. */
  stdioObject: rule({
    fns: ["process.stdio", "process.stdioOf", "process.stdioSlot"],
    types: ["procStream"],
  }),
  /** The program holds a process stream as a value and names getColorDepth
   * or hasColors: links scr_tty_colors.c (Node's color rules over an
   * environment object) and the SCR_TTY_COLORS build of scr_events.c, whose
   * stream object has the two methods on a terminal. Every other program
   * keeps the default events unit, byte for byte, and its stream object
   * answers undefined for the two names. */
  ttyColors: rule({
    scan: terminalColorMethodScan,
    fns: ["stdio.colorDepth", "stdio.hasColors"],
  }),

  stream: rule({
    initial: (mod) => (mod.classes ?? []).some((c) => RUNTIME_STREAM_CLASSES.has(c.name)),
    fns: [...STREAM_LIB_FNS, "dyn.builtinStreamClass"],
    prefixes: STREAM_LIB_PREFIXES,
  }),
  /** A Dirent row converted to dyn carries Node's Symbol(type) key
   * (scr_dyn_dirent_finish, defined in scr_symbol.c), and a callback read
   * builds its Dirent there. A native Proxy's conversion reads
   * Symbol.toPrimitive and Symbol.toStringTag through its get trap, which
   * the unit makes (scr_sym_well_known_make_hook). */
  symbol: rule({
    initial: (mod) =>
      (mod.records ?? []).some(isDirentShape) ||
      (mod.classes ?? []).some((c) => (c.symbolFields?.length ?? 0) > 0),
    fns: [...SYMBOL_LIB_FNS, "dir.readCb", "dyn.proxyNew", "readable.iterator"],
    // %Iterator.prototype% (scr_js_iterator.c) defines its Symbol.iterator,
    // Symbol.toStringTag and Symbol.dispose members with the well-known
    // symbols scr_sym_well_known makes. An island symbol the program
    // receives is a native symbol (scr_node_island_handle.c makes it), so
    // a program with a Node island links the unit too.
    prefixes: ["sym.", "disposable.", "iterator.", "nodeIsland."],
    types: ["symbol"],
  }),
  /** Symbol.toPrimitive is read (sym.wellKnown with that name, or a name
   * computed at run time): the program installs ToNumber's
   * Symbol.toPrimitive step (scr_dyn_to_primitive_number_install). */
  toPrimitiveNumber: rule({
    libCall: (node) =>
      node.fn === "sym.wellKnown" &&
      (node.args[0]?.kind !== "strLit" || node.args[0].value === "toPrimitive"),
  }),
  tls: rule({ prefixes: ["tls.", "https.", "http2."], types: ["secureCtx"] }),
  tlsCa: rule({ prefixes: ["tlsca."] }),
  /** util.promisify's custom protocol (scr_util_promisify_custom.c), in both
   * lowerings: the untyped one (scr_util_promisify.c) reads it through the
   * dyn-async and dyn-invoke units, and the typed one runs it over the
   * boxed function before it builds its static wrapper. */
  utilPromisify: rule({
    fns: ["util.promisifyDyn", "util.promisifyCustom", "util.promisifyMark"],
  }),
  /** process.emitWarning is assigned (process.setEmitWarning). */
  warningReplace: rule({ fns: ["process.setEmitWarning"] }),
  /** A BigInt typed-array constructor read as a value (BigInt64Array,
   * BigUint64Array): their element kinds, which no double represents, live
   * in the JavaScript object model build (t262-da §J) of scr_bytes.c,
   * scr_json.c, scr_dyn_invoke.c and the assert, inspect and console units.
   * The fact ORs into jsObjectModel (jsObjectModelFact), so it selects no
   * build column of its own. Every other program keeps the byte-for-byte
   * default objects. */
  bigintBytes: rule({
    libCall: (node) =>
      node.fn === "bytes.constructor" &&
      node.args[0]?.kind === "strLit" &&
      BIGINT_BYTES_NAMES.has(node.args[0].value),
  }),
  /** `new Promise` whose executor takes a checked-dynamic reject parameter,
   * and `Promise.withResolvers` on a checked-dynamic promise whose resolver
   * record does: that reason is the program's own value, not an Error, so
   * the emitter builds the reject closure with scr_make_reject_dyn — which
   * lives in the SCR_PROMISE_REJECT_DYN build of scr_async.c. A promise
   * lowered with an Error-taking reject (the typed `util.promisify` family,
   * even for an unknown settled value; any typed `withResolvers`) keeps the
   * default object. Every other program links the default object, byte for
   * byte. */
  promiseRejectDyn: rule({
    expr: (node, tables) => {
      if (node.kind === "newPromise")
        return (
          node.type.kind === "promise" &&
          node.type.inner.kind === "dyn" &&
          node.executor.type.kind === "func" &&
          node.executor.type.params.length === 2 &&
          node.executor.type.params[1] !== undefined &&
          node.executor.type.params[1].kind === "func" &&
          node.executor.type.params[1].params[0] !== undefined &&
          node.executor.type.params[1].params[0].kind === "dyn"
        );
      /* Promise.reject with a checked-dynamic reason: the reason rides the
       * promise's REF payload and the default unhandled-rejection report
       * renders it through this build's scr_urj_reason_text. */
      if (node.kind === "intrinsic" && node.name === "promise.reject")
        return node.args[0] !== undefined && node.args[0].type.kind === "dyn";
      if (node.kind !== "promiseWithResolvers" || node.type.kind !== "record") return false;
      const shape = tables().records.get(node.type.shapeId);
      const promT = shape?.fields.find((f) => f.name === "promise")?.type;
      const rejectT = shape?.fields.find((f) => f.name === "reject")?.type;
      return (
        promT?.kind === "promise" &&
        promT.inner.kind === "dyn" &&
        rejectT?.kind === "func" &&
        rejectT.params[0]?.kind === "dyn"
      );
    },
  }),
  /** Sparse arrays (t262 W7): an array whose length exceeds its dense
   * prefix. Only a checked-dynamic member write can produce one, and only a
   * write the source spells an index proves it: a key computed at run time
   * (`a[k] = v`) may name any index, so proving sparseness from it would
   * select this build for every program with a computed write. The elements
   * past the prefix live in the JavaScript object model build (t262-da §J)
   * of scr_json.c and scr_dyn_invoke.c, and that build's keyed read answers
   * `length` from the array's own length instead of the prefix field. The
   * fact ORs into jsObjectModel (jsObjectModelFact), so it selects no build
   * column of its own. Every program that exists today keeps its build:
   * a spelled index or `length` the runtime can place densely stays in the
   * default objects, and a computed one keeps its SC2020 refusal. */
  sparseArrays: rule({ initial: (mod) => moduleWritesSparseIndex(mod) }),
  /** Module namespace objects as checked-dynamic values
   * (scr_module_namespace.c). */
  moduleNamespace: rule({ fns: ["module.namespaceValue"] }),
  /** A JavaScript source resizes, grows or detaches an ArrayBuffer
   * (frontend/lowering/buffers.ts): the program arms the buffer views
   * registry, which lives in the gated unit scr_js_buffers.c, and its bytes
   * headers stop being invariant (IrModule.bytesHeadersMutable). The fact
   * ORs into jsObjectModel (jsObjectModelFact), so it selects no build
   * column of its own. Every other program links no part of the unit. */
  mutableBuffers: rule({
    fns: [
      "arrayBuffer.armMutable",
      "arrayBuffer.newResizable",
      "sharedArrayBuffer.newGrowable",
      "bytes.requireLive",
      "bytes.itemDyn",
    ],
  }),
  /** A module namespace boxed for typed code (scr_module_namespace_dyn.c). */
  moduleNamespaceDyn: rule({ fns: ["module.namespaceDyn", "module.namespaceCopy"] }),
  /** Primitive wrapper objects (scr_js_wrapper.c), which also own
   * Number.prototype and Boolean.prototype: the value a JavaScript source
   * reads through dyn.builtinPrototype, and the compiled constructor's
   * `prototype` member of the same object. */
  primitiveWrapper: rule({ prefixes: ["wrapper."], fns: ["dyn.builtinPrototype"] }),
  /** %Iterator% and %Iterator.prototype% as values (scr_js_iterator.c). */
  iteratorProto: rule({ prefixes: ["iterator."] }),
  /** A JavaScript source reads or writes the member named `__proto__` by
   * that literal name on a dynamic value, or builds a literal member with
   * that name: Object.prototype's accessor answers the read with the
   * receiver's [[Prototype]] and the write by replacing it, while a literal
   * member is a property definition, both of which the object model build
   * models (scr_json.c, expr-dynamic.ts). The fact ORs into jsObjectModel
   * (jsObjectModelFact), so a program that names the member links that one
   * build; every other program keeps the default object, byte for byte. */
  protoAccessor: rule({
    expr: (node) =>
      (node.kind === "dynKeyGet" && isProtoKeyLiteral(node.key)) ||
      (node.kind === "dynObjLit" &&
        (node.fields ?? []).some((field) => isProtoKeyLiteral(field.key))),
    libCall: (node) =>
      PROTO_KEY_LIB_FNS.has(node.fn) && node.args.some((arg) => isProtoKeyLiteral(arg)),
  }),
  /** The WebAssembly API (scr_wasm.c). */
  wasm: rule({ prefixes: ["wasm."] }),
  /** WebAssembly.compileStreaming and instantiateStreaming
   * (scr_wasm_streaming.c), which also link the fetch unit whose Response
   * they read: the matrix and the link plan gate the unit on both facts. */
  wasmStreaming: rule({ fns: ["wasm.compileStreaming", "wasm.instantiateStreaming"] }),
  /** WebAssembly's stack switching (scr_wasm.c's SCR_WASM_JSPI build):
   * WebAssembly.Suspending and WebAssembly.promising, plus the SuspendError
   * class (the lowering carries its index in `wasm.errorNew` and
   * `wasm.is`). Every other WebAssembly program keeps the default build. */
  wasmJspi: rule({
    // wasm.setSuspendingReader is the startup registration of the reader for
    // Suspending wrappers built from the constructor value; its symbol exists
    // only in this build, so emitting it selects the build.
    fns: [
      "wasm.promising",
      "wasm.suspendingNew",
      "wasm.notConstructor",
      "wasm.namespace",
      "wasm.setSuspendingReader",
    ],
    libCall: (node) =>
      ((node.fn === "wasm.errorNew" || node.fn === "wasm.is") &&
        node.args.some((arg) => arg.kind === "numLit" && (arg.value === 8 || arg.value === 9))) ||
      // WebAssembly.promising (3), Suspending (4), and SuspendError (5) read as
      // values, and WebAssembly.Suspending called without new (wasm.newRefusal's
      // kind 7): all name members the default build does not carry.
      (node.fn === "wasm.function" && node.args[0]?.kind === "numLit" && node.args[0].value >= 3) ||
      (node.fn === "wasm.newRefusal" &&
        node.args[0]?.kind === "numLit" &&
        node.args[0].value === 7),
    // The same members read from a dynamic value by their literal name: a
    // cast global object reaches the runtime's namespace object, whose
    // default build does not carry them, and a call spells the name as the
    // method.
    expr: (node) =>
      (node.kind === "dynKeyGet" &&
        node.key.kind === "strLit" &&
        WASM_JSPI_MEMBER_NAMES.has(node.key.value)) ||
      (node.kind === "dynInvoke" && WASM_JSPI_MEMBER_NAMES.has(node.method)),
    scan: wasmJspiComputedKeyScan,
  }),
  /** crypto.subtle importKey/sign/verify/digest and CryptoKey:
   * scr_webcrypto.c. A KeyObject's toCryptoKey on an untyped value
   * dispatches through the KeyObject handle, whose conversion hook that
   * unit installs, so naming the method selects the unit too. */
  webcrypto: rule({
    prefixes: ["webcrypto."],
    expr: (node) => node.kind === "dynInvoke" && node.method === "toCryptoKey",
  }),
  /** scr_x509.c: the X509Certificate fields beyond the validity window and
   * fingerprint, which stay in scr_lib.c. */
  x509: rule({
    fns: [
      "crypto.x509Ca",
      "crypto.x509Fingerprint256",
      "crypto.x509Fingerprint512",
      "crypto.x509InfoAccess",
      "crypto.x509KeyUsage",
      "crypto.x509Issuer",
      "crypto.x509Raw",
      "crypto.x509RawDer",
      "crypto.x509RawStr",
      "crypto.x509RawDyn",
      "crypto.x509Dyn",
      "crypto.x509IsDyn",
      "crypto.x509SerialNumber",
      "crypto.x509SignatureAlgorithm",
      "crypto.x509SignatureAlgorithmOid",
      "crypto.x509Subject",
      "crypto.x509SubjectAltName",
      "crypto.x509CheckHost",
      "crypto.x509CheckEmail",
      "crypto.x509CheckIP",
      "crypto.x509CheckIssued",
      "crypto.x509LegacyObject",
      "crypto.x509Pem",
      // getPeerCertificate and getCertificate build with scr_x509.c too.
      "tls.sockGetPeerCertificate",
      "tls.sockGetCertificate",
    ],
  }),
  /** A program that writes, defines or deletes one of a function's
   * inherited member names (`fn.call = f`, `Object.defineProperty(fn,
   * "bind", …)`, `delete fn.apply`), reads `call` or `bind` as a value
   * through a spelled dynamic key (`typeof fn.call`), or deletes a
   * `toString`: the
   * SCR_FN_MEMBER_PROPS builds of scr_json.c (the member
   * write/define/delete, own-valueOf and inherited-value paths) and
   * scr_dyn_invoke.c (own call/apply/bind dispatch before the native
   * lowering). Every other program keeps both units' default objects, byte
   * for byte. */
  fnMemberProps: rule({ initial: (mod) => moduleShadowsFunctionMember(mod) }),
  /** writeFile's options record (`encoding`, `mode`, `flag`), appendFile's
   * three-argument form and copyFile's mode argument: scr_fs_flags.c and
   * the SCR_FS_FLAGS build of scr_fs_cp.c. Programs that never pass them
   * keep both units' default objects. */
  fsFlags: rule({
    fns: [
      "fs.copyFileFlagsSync",
      "fs.writeFileFlagsSync",
      "fs.writeFileOptionsSync",
      "fs.appendFileOptionsSync",
      "fs.writeFileBytesOptionsSync",
      "fs.appendFileBytesOptionsSync",
      "fs.writeFileOptionsDynModeSync",
      "fs.appendFileOptionsDynModeSync",
      "fs.writeFileBytesOptionsDynModeSync",
      "fs.appendFileBytesOptionsDynModeSync",
      "fs.writeFileSyncDataFlags",
      "fsp.writeFileDataFlags",
      "fs.writeFileDataOptionsSync",
      "fs.appendFileDataOptionsSync",
      "fs.writeFileDataOptionsDynModeSync",
      "fs.appendFileDataOptionsDynModeSync",
      "fsp.copyFileFlags",
      "fsp.writeFileFlags",
    ],
  }),
  inspPromise: rule({
    fns: [
      "insp.promiseIsPending",
      "insp.promiseIsRejected",
      "insp.promiseBlocks",
      "insp.promiseBlocked",
      "insp.promiseFulfilled",
      "insp.promiseRejected",
    ],
  }),
  inspectCustom: rule({ fns: ["insp.registerCustom"] }),
  /** existsSync over a path value that is not statically a string:
   * scr_fs_exists_dyn.c, which reports DEP0187 through the warning queue the
   * dynAsync rule brings in. */
  fsExistsValue: rule({ fns: ["fs.existsSyncValue"] }),
  /** node:module's compile cache family: scr_module_cache.c. */
  moduleCompileCache: rule({ prefixes: ["module.compileCache"] }),
  /** node:module's SourceMap class: scr_source_map.c. */
  sourceMap: rule({ prefixes: ["sourceMap."] }),
  moduleClass: rule({ fns: ["module.ctor", "module.ctorPrototype"] }),
  /** The BYTE-data and checked-data spellings of the options write and of
   * fs.promises.writeFile: scr_fs_bytes_write.c, so a program that writes no
   * byte payload keeps scr_fs_flags.c's and scr_bytes_io.c's objects byte
   * for byte. The unit carries its own static copy of scr_fs_flags.c's mode
   * and encoding validation. Its checked-data options forms call the string
   * and byte writers in scr_fs_flags.c, so those forms also turn fsFlags
   * on. */
  fsBytesWrites: rule({
    fns: [
      "fs.writeFileSyncBytesFlags",
      "fsp.writeFileBytes",
      "fsp.writeFileBytesFlags",
      "fs.writeFileSyncData",
      "fs.appendFileSyncData",
      "fs.writeFileSyncDataFlags",
      "fsp.writeFileData",
      "fsp.appendFileData",
      "fsp.writeFileDataFlags",
      "fs.writeFileDataOptionsSync",
      "fs.appendFileDataOptionsSync",
      "fs.writeFileDataOptionsDynModeSync",
      "fs.appendFileDataOptionsDynModeSync",
      "fs.writeFileSyncFdData",
      "fs.writeFdDyn",
    ],
  }),
  /** string_decoder's checked-dynamic chunk forms (a stream "data" payload):
   * scr_bytes_strdec_dyn.c. */
  strdecDyn: rule({ fns: ["strdec.nextDyn", "strdec.writeDyn"] }),
  /** The process and stream event registries' extras — prependListener for
   * signals, 'exit' and uncaught exceptions, stdin.isRaw, and the server
   * event registry's off/removeListener, listeners and 'newListener': the
   * SCR_PROCESS_EXTRAS build of scr_async_dyn.c, the SCR_NET_SERVER_OFF
   * build of scr_net.c and the SCR_HTTP_SERVER_META build of scr_http.c. */
  processExtras: rule({
    fns: [
      "net.serverOff",
      "net.serverOnNewListener",
      "net.serverListeners",
      "http.serverOff",
      "http.serverListeners",
      "http.reqOff",
      "http.resOff",
      "http.reqUnpipeRes",
      "http.reqUnpipeClient",
      "http.reqUnpipeSock",
      "process.prependExit",
      "process.prependSignal",
      "process.prependUncaughtException",
      "process.stdinIsRaw",
    ],
  }),
  zlib: rule({ prefixes: ["zlib."], fns: [...COMPRESSION_CLASS_FNS] }),
  /** node:zlib's Brotli forms: zlib.brotliInstall, which %main calls when
   * the program uses Brotli (scr_brotli.c). */
  brotli: rule({ fns: ["zlib.brotliInstall", "zlib.compressionStream", ...COMPRESSION_CLASS_FNS] }),
  /** node:zlib's zstd forms: zlib.zstdInstall, which %main calls when the
   * program uses zstd (scr_zstd.c). */
  zstd: rule({ fns: ["zlib.zstdInstall"] }),
  /** Off-thread fs/promises (scr_fsp_async.c): any fsp.* libCall selects the
   * raw-syscall job layer. Deferred fsp spellings in an executable still
   * link it (they keep their sync implementations); a host-loop library
   * refuses deferred spellings at the allowlist. */
  fspAsync: rule({ prefixes: ["fsp."] }),
};

type RuntimeFeatureName = keyof typeof RUNTIME_FEATURE_RULES;

export type RuntimeFeatures = Record<RuntimeFeatureName, boolean>;

const RUNTIME_FEATURE_NAMES: RuntimeFeatureName[] = [];
for (const name in RUNTIME_FEATURE_RULES) RUNTIME_FEATURE_NAMES.push(name as RuntimeFeatureName);

/** Every feature off, in the table's order. TypeScript rejects this
 * literal when it misses a feature or names one without a rule. */
function noRuntimeFeatures(): RuntimeFeatures {
  return {
    assert: false,
    asyncContext: false,
    proxy: false,
    nativeProxy: false,
    urlPattern: false,
    webSocket: false,
    asyncHooks: false,
    bigint: false,
    bigstats: false,
    childProcess: false,
    cipher: false,
    copying: false,
    dc: false,
    dgram: false,
    dgramDyn: false,
    textCodecDyn: false,
    dnsPromises: false,
    dnsResolve: false,
    dynAsync: false,
    promiseGeneric: false,
    dynBuiltinClass: false,
    dynBuiltinStream: false,
    stdlibPrototypeValue: false,
    dataViewPrototypeValue: false,
    hostAbsentGlobals: false,
    deferredFence: false,
    functionOwnWrite: false,
    date: false,
    mapSet: false,
    weakCollections: false,
    dynConstructorAny: false,
    dynInvoke: false,
    arrayLikeDispatch: false,
    builtinMethodValue: false,
    dynTier: false,
    ecdh: false,
    x509: false,
    dh: false,
    argon2: false,
    mlkem: false,
    emitter: false,
    eventTarget: false,
    eventsOnceSignal: false,
    fetch: false,
    fileHandle: false,
    fsWebStream: false,
    fsOpenAsBlob: false,
    fnMemberProps: false,
    fsFlags: false,
    fsExistsValue: false,
    moduleCompileCache: false,
    sourceMap: false,
    moduleClass: false,
    fsBytesWrites: false,
    fspAsync: false,
    fsWatch: false,
    fsUtf8Stream: false,
    fsWatchFile: false,
    fsWatchEvents: false,
    genBind: false,
    http2: false,
    http: false,
    icu: false,
    inspect: false,
    inspPromise: false,
    inspectCustom: false,
    consoleOptions: false,
    jsObjectModel: false,
    mutableBuffers: false,
    legacyTextDecoder: false,
    mime: false,
    sqlite: false,
    napi: false,
    webBodies: false,
    webStreams: false,
    abortSignal: false,
    httpSignal: false,
    dynSignalKey: false,
    httpBodyIter: false,
    assertIfErrorDyn: false,
    utilTiming: false,
    utilMarkPromiseAsHandled: false,
    utilTraceSigInt: false,
    mockTimers: false,
    net: false,
    netLookup: false,
    nodeIsland: false,
    nodeTest: false,
    parseArgs: false,
    perfLoop: false,
    pki: false,
    ed25519: false,
    processEvents: false,
    processExtras: false,
    qs: false,
    recordSourceGet: false,
    arrJoinStr: false,
    regex: false,
    searchParams: false,
    urlIdna: false,
    stdioObject: false,
    ttyColors: false,
    streamWriteErrors: false,
    streamPipeEvents: false,
    fsStreamSignal: false,
    moduleNamespace: false,
    moduleNamespaceDyn: false,
    primitiveWrapper: false,
    iteratorProto: false,
    protoAccessor: false,
    stream: false,
    strdecDyn: false,
    streamDyn: false,
    handleProps: false,
    childLifecycle: false,
    processFeatures: false,
    childOptionExt: false,
    cluster: false,
    spawnCaptureBytes: false,
    childErrorFields: false,
    childStreamFlow: false,
    childErrorEvent: false,
    declAdopt: false,
    typeOrigins: false,
    dynForAwait: false,
    dynArrayIter: false,
    dynCollections: false,
    dynIntegrityQueries: false,
    reflectProtoTarget: false,
    classTestPrototype: false,
    recordSourceDelete: false,
    recordViewFrozen: false,
    rejectionEvents: false,
    dynBuffer: false,
    dynBufferMembers: false,
    genReceiver: false,
    ints: false,
    tracebacks: false,
    floatDigits: false,
    bufferPrototypeObject: false,
    inspectFunctionValue: false,
    inspectRuntimeOptions: false,
    fsPathValue: false,
    builtinValues: false,
    computedRequire: false,
    symbol: false,
    toPrimitiveNumber: false,
    tls: false,
    tlsCa: false,
    utilPromisify: false,
    warningReplace: false,
    promiseRejectDyn: false,
    bigintBytes: false,
    sparseArrays: false,
    wasm: false,
    wasmStreaming: false,
    wasmJspi: false,
    webcrypto: false,
    zlib: false,
    brotli: false,
    zstd: false,
  };
}

const ruleOf = (name: RuntimeFeatureName): RuntimeFeatureRule => RUNTIME_FEATURE_RULES[name];

/** The rules indexed for the scan: features by libCall name and by type
 * kind, and the prefix and predicate conditions in rule order. */
const FEATURES_BY_FN = new Map<string, RuntimeFeatureName[]>();
const FEATURES_BY_TYPE = new Map<string, RuntimeFeatureName[]>();
const FEATURE_PREFIXES: { prefix: string; name: RuntimeFeatureName }[] = [];
const FEATURE_LIBCALL_TESTS: RuntimeFeatureName[] = [];
const FEATURE_EXPR_TESTS: RuntimeFeatureName[] = [];
for (const name of RUNTIME_FEATURE_NAMES) {
  const rule = ruleOf(name);
  for (const fn of rule.fns ?? []) {
    const names = FEATURES_BY_FN.get(fn);
    if (names) names.push(name);
    else FEATURES_BY_FN.set(fn, [name]);
  }
  for (const kind of rule.types ?? []) {
    const names = FEATURES_BY_TYPE.get(kind);
    if (names) names.push(name);
    else FEATURES_BY_TYPE.set(kind, [name]);
  }
  for (const prefix of rule.prefixes ?? []) FEATURE_PREFIXES.push({ prefix, name });
  if (rule.libCall) FEATURE_LIBCALL_TESTS.push(name);
  if (rule.expr) FEATURE_EXPR_TESTS.push(name);
}

function scanRuntimeFeatures(
  mod: IrModule,
  stopAt?: RuntimeFeatureName,
  nodes?: IrNodeIndex,
): RuntimeFeatures {
  const features = noRuntimeFeatures();
  const scans: { name: RuntimeFeatureName; scan: RuleScan }[] = [];
  for (const name of RUNTIME_FEATURE_NAMES) {
    const { initial, scan } = ruleOf(name);
    if (initial && initial(mod)) features[name] = true;
    if (scan) scans.push({ name, scan: scan(mod) });
  }
  const keepGoing = (): boolean => stopAt === undefined || !features[stopAt];
  let tables: TypeTables | undefined;
  const typeTables = (): TypeTables =>
    (tables ??= {
      records: new Map((mod.records ?? []).map((r) => [r.id, r])),
      unions: new Map((mod.unions ?? []).map((u) => [u.id, u])),
      classes: new Map((mod.classes ?? []).map((c) => [c.name, c])),
    });
  const visit = (node: IrExpr): boolean => {
    for (let i = 0; i < scans.length; i++) scans[i]!.scan.expr(node);
    if (node.kind === "libCall") {
      const fn = node.fn;
      for (const name of FEATURES_BY_FN.get(fn) ?? []) features[name] = true;
      for (const { prefix, name } of FEATURE_PREFIXES)
        if (!features[name] && fn.startsWith(prefix)) features[name] = true;
      for (const name of FEATURE_LIBCALL_TESTS)
        if (!features[name] && ruleOf(name).libCall!(node)) features[name] = true;
    } else {
      for (const name of FEATURE_EXPR_TESTS)
        if (!features[name] && ruleOf(name).expr!(node, typeTables)) features[name] = true;
    }
    return keepGoing();
  };
  const expr = (node: IrExpr): boolean => {
    if (!visit(node)) return false;
    // A typed slot's adoption boxes the converted value as a live capsule
    // the module holds no `dynFrom` for: the rules read it as one.
    if (node.kind === "dynCheck" && node.shared === true)
      return visit(adoptionCapsule(node.type, node.loc));
    return true;
  };
  const type = (node: IrType): boolean => {
    for (const name of FEATURES_BY_TYPE.get(node.kind) ?? []) features[name] = true;
    return keepGoing();
  };
  // Each condition is a fact about one expression or one type (the rule
  // scans combine such facts in no particular order), so the index's
  // expressions and distinct types answer as the walk does. An early stop
  // (stopAt) keeps the walk.
  if (nodes !== undefined && stopAt === undefined) {
    const expressions = nodes.expressions();
    for (const fn of mod.functions)
      eachNodeOfKinds(fn, expressions, (node) => {
        expr(node as IrExpr);
      });
    for (const t of nodes.types) type(t);
  } else if (keepGoing()) everyModuleNode(mod, { expr, stmt: keepGoing, type });
  for (const { name, scan } of scans) if (scan.result()) features[name] = true;
  // The interned method values are dispatched through scr_dyn_invoke.c (the
  // unit's pack predicate requires both features), so a program that asks for
  // a method value asks for the invoke unit with it.
  if (features.builtinMethodValue) features.dynInvoke = true;
  // Inline-cache sites of dynamic-tier functions use the tier's caches
  // (scr_js_object.c).
  if (!features.dynTier && mod.functions.some((fn) => fn.tier === "dynamic")) {
    const sites = new JsIcSites(mod);
    features.dynTier = mod.functions.some((fn) => fn.tier === "dynamic" && hasJsIcSite(fn, sites));
  }
  // A jsval parameter or result (ir/jsval.ts) is retained and released
  // through the tier's word reference counting, with or without a js.*
  // operation in the body.
  if (!features.dynTier)
    features.dynTier = mod.functions.some(
      (fn) => fn.returnType.kind === "jsval" || fn.params.some((p) => p.type.kind === "jsval"),
    );
  return features;
}

/** True when the module contains any regex construct — a regexLit /
 * regexIntrinsic node or a regex-typed slot anywhere. This is the link
 * switch that pulls scr_regex.c + the vendored libregexp into the binary
 * (native-toolchain.ts); regex-free programs keep the historical command line. The
 * typed traversal visits type slots as well as executable nodes. */
/** True when the module enters AsyncLocalStorage stores (RuntimeFeatures
 * asyncContext): a walk for those libCalls alone, without the other
 * features' rules. */
export function moduleUsesAsyncContext(mod: IrModule): boolean {
  const visitor = {
    expr: (e: IrExpr): boolean => e.kind !== "libCall" || !ASYNC_CONTEXT_LIB_FNS.has(e.fn),
    stmt: (): boolean => true,
  };
  return !mod.functions.every((fn) => everyStmtList(fn.body, visitor));
}

export function moduleUsesRegex(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "regex").regex;
}

/** True when the module contains an intrinsic whose implementation lives
 * in scr_copying.c. This is the link switch that keeps the optional
 * Array-copying and typed-array bridge TU out of unrelated binaries. */
export function moduleUsesCopying(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "copying").copying;
}

/** True when a non-UTF-8 TextDecoder call survives lowering. This gates the
 * generated legacy mapping tables inside scr_bytes.c; the default UTF-8
 * decoder and unrelated Buffer users keep their prior runtime object. */
export function moduleUsesLegacyTextDecoder(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "legacyTextDecoder").legacyTextDecoder;
}

/** True when a FileHandle type survives in the module. This is the link
 * switch for scr_file_handle.c; fs/promises.open carries the type inside its
 * promise result even when no handle method is called. */
export function moduleUsesFileHandle(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "fileHandle").fileHandle;
}

/** True when native fetch operations survive lowering. This links
 * scr_fetch.c and its socket/tls/zlib dependencies and makes the emitted
 * main call scr_fetch_install. Fetch-free graphs keep their link lines. */
export function moduleUsesFetch(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "fetch").fetch;
}

/** True when the module uses the process-events surface — the link switch
 * that pulls scr_events.c into the binary and has the emitted main call
 * scr_events_install (native-toolchain.ts + emitter; the scr_regex/scr_fetch/scr_zlib
 * gating precedent). Event-free programs pay zero bytes and keep their
 * exact link line. Same generic-walk shape as moduleUsesRegex. */
export function moduleUsesProcessEvents(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "processEvents").processEvents;
}

/** True when the module uses the node:events EventEmitter surface — the
 * link switch that pulls scr_events_emitter.c into the binary (native-toolchain.ts; the
 * scr_events.c gating precedent, but pure data structure: no install, no
 * loop hooks). Two signals: the `%EventEmitter` class def rides the
 * module (any emitter-typed value or `extends EventEmitter` subclass
 * references it, and the emitted RC/trace helpers call scr_emitter_*),
 * or an emitter.* libCall survived (the defaultMaxListeners statics carry
 * no emitter-typed value). Emitter-free programs pay zero bytes and keep
 * their exact link line. */
export function moduleUsesEmitter(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "emitter").emitter;
}

/** True when the program touches the node:stream surface (scr_stream.c —
 * the moduleUsesEmitter story: the class defs ride the module whenever a
 * stream-typed value exists, and every stream libCall names its unit).
 * Stream programs always use the emitter unit too — the stream class
 * defs pull `%EventEmitter` through their base chain, so
 * moduleUsesEmitter answers true whenever this does. Stream-free
 * programs pay zero bytes and keep their exact link line. */
export function moduleUsesStream(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "stream").stream;
}

/** True when the program links scr_dyn_builtin_stream.c (stream classes
 * as untyped constructor values): its runtime streams box through that
 * unit's view and checked casts to the stream classes accept constructor-
 * function streams. Programs without it keep their exact code. */
export function moduleUsesDynBuiltinStream(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "dynBuiltinStream").dynBuiltinStream;
}

export const NPM_COMPRESS_MIN = 1024;

export function moduleUsesZlib(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "zlib").zlib;
}

/** True when the module contains any dc.* libCall — the link switch that
 * pulls scr_dc.c (the diagnostics_channel registry and pub/sub) into the
 * binary (native-toolchain.ts). Channel-free binaries keep their exact size class.
 * Same walk shape as moduleUsesZlib. */
export function moduleUsesDc(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "dc").dc;
}

/** True when the module contains any assert libCall — the link switch
 * that pulls scr_assert.c into the binary (native-toolchain.ts). scr_regex.c calls the
 * assert throw/inspect helpers (assert.match lives there), so the regex
 * switch also pulls scr_assert.c; assert-free, regex-free binaries keep
 * the historical command line and size. Same walk shape as
 * moduleUsesZlib. */
export function moduleUsesAssert(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "assert").assert;
}

/** True when the module contains any dynInvoke node or dyn.defineProps
 * libCall — the link switch that pulls scr_dyn_invoke.c (the prototype-
 * method dispatch on dyn receivers, plus scr_dyn_display and
 * scr_dyn_define_props) into the binary (native-toolchain.ts; the assert gating
 * precedent — dispatch-free binaries keep their exact size class). Same
 * walk shape as moduleUsesZlib. */
export function moduleUsesDynInvoke(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "dynInvoke").dynInvoke;
}

/** True when the module contains any insp libCall — the link switch that
 * pulls scr_inspect.c into the binary (native-toolchain.ts; the assert gating
 * precedent — inspect-free binaries keep the historical command line and
 * size class). Same walk shape as moduleUsesZlib. */
/** True when the module needs scr_async_dyn.c — the checked-dynamic
 * async surfaces (dyn-promise then/catch/finally reactions, await of a
 * dyn value, `new Promise(setImmediate)`, AsyncLocalStorage, the
 * unhandledRejection/warning process events). Also pulled by the
 * dynInvoke and dc gates (their TUs call into this one) — native-toolchain.ts. Same
 * walk shape as moduleUsesZlib. */
export function moduleUsesDynAsync(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "dynAsync").dynAsync;
}

export function moduleUsesInspect(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "inspect").inspect;
}

/** True when the module reaches child_process or carries one of its runtime
 * handle/result types. Besides the existing link consequence, this gates the
 * checked-dynamic ChildProcess handle table installed from scr_child.c. */
export function moduleUsesChildProcess(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "childProcess").childProcess;
}

/** True when the module contains any net libCall — the link switch that
 * pulls scr_net.c into the binary and has the emitted main call
 * scr_net_install (native-toolchain.ts + emitter; the scr_events gating precedent).
 * Net-free programs pay zero bytes and keep their exact link line. Same
 * generic-walk shape as moduleUsesZlib. */
export function moduleUsesNet(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "net").net;
}

/** True when the module contains any sym.* libCall or a symbol-kind type
 * anywhere in the IR — the link switch that pulls scr_symbol.c into the
 * binary (native-toolchain.ts; the scr_net gating precedent — no install call, the
 * Symbol.for registry initializes lazily). The TYPE check matters like
 * net's: a symbol-typed local whose initializer compiled to a runtime
 * fence still emits release calls that need the unit linked. Symbol-free
 * programs pay zero bytes and keep their exact link line. */
export function moduleUsesSymbol(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "symbol").symbol;
}

/** True when bigint runtime operations or bigint-typed storage appears in
 * the IR. The type check keeps retain/release references link-safe even
 * when a producing statement was replaced by a runtime fence. */
export function moduleUsesBigInt(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "bigint").bigint;
}

/** True when the module uses the URLSearchParams surface — sp.* libCalls,
 * the url.searchParams getter, or a searchParams-kind type anywhere on
 * the IR (a fenced statement can leave a typed local whose release call
 * still needs the unit linked) — the link switch that pulls
 * scr_url_params.c into the binary (the moduleUsesSymbol precedent: pure
 * data structure, no loop hooks, cross-compiles everywhere). sp-free
 * programs keep their exact link line; scr_url.c itself stays
 * always-linked and never references the unit. */
export function moduleUsesSearchParams(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "searchParams").searchParams;
}

/** True when the module uses the node:querystring surface — the qs.*
 * libCalls that live in scr_qs.c (parse/stringify/unescape; qs.escape
 * emits the always-linked component encoder and deliberately does NOT
 * flip this switch) — the link switch that pulls scr_qs.c into the
 * binary (the moduleUsesSearchParams precedent: pure data transforms, no
 * loop hooks, cross-compiles everywhere). qs-free programs keep their
 * exact link line. Same generic-walk shape as moduleUsesZlib. */
export function moduleUsesQs(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "qs").qs;
}

export function moduleUsesParseArgs(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "parseArgs").parseArgs;
}

/** True when the module contains any fs.watch/watcher.* libCall — the
 * link switch that pulls scr_watch.c into the binary and has the emitted
 * main call scr_watch_install (native-toolchain.ts + emitter; the scr_net gating
 * precedent). Watch-free programs pay zero bytes and keep their exact
 * link line. Same generic-walk shape as moduleUsesZlib. */
export function moduleUsesFsWatch(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "fsWatch").fsWatch;
}

/** True when the module contains an fs.watchFile/fs.unwatchFile libCall —
 * the link switch that pulls scr_watch_file.c into the binary and has the
 * emitted main call scr_watch_file_install (the moduleUsesFsWatch
 * precedent, one unit of its own). Programs that never poll pay zero bytes
 * and keep their exact link line. */
export function moduleUsesFsWatchFile(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "fsWatchFile").fsWatchFile;
}

/** True when the module contains an fsPromises.watch libCall or a
 * watchEvents handle type — the link switch that pulls scr_watch_async.c
 * (and, with it, scr_watch.c) into the binary and has the emitted main call
 * scr_watch_events_install (the moduleUsesFsWatchFile precedent). */
export function moduleUsesFsWatchEvents(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "fsWatchEvents").fsWatchEvents;
}

/** True when the module contains any test.* libCall or a testCtx handle
 * type — the link switch that pulls scr_test.c into the binary and has
 * the emitted main return scr_test_exit_code() after the loop drains
 * (native-toolchain.ts + emitter; the moduleUsesDgram shape). Test-free programs pay
 * zero bytes and keep their exact link line. */
export function moduleUsesNodeTest(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "nodeTest").nodeTest;
}

/** True when the module calls a mock.timers member (a test.mockTimers* or
 * test.ctxMockTimers* libCall). The emitter then routes the timer calls
 * through scr_test.c's mock-aware entry points; other programs keep the
 * loop's timer functions. */
export function moduleUsesMockTimers(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "mockTimers").mockTimers;
}

/** True when the module contains any dgram.* or dns.* libCall — the
 * link switch that pulls scr_dgram.c into the binary and has the emitted
 * main call scr_dgram_install (native-toolchain.ts + emitter; the scr_net gating
 * precedent — dns.lookup lives in the same unit, so either prefix
 * answers). Dgram-free programs pay zero bytes and keep their exact link
 * line. Same generic-walk shape as moduleUsesZlib. */
export function moduleUsesDgram(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "dgram").dgram;
}

/** True when the module contains any http.* libCall — the link switch
 * that pulls scr_http.c into the binary (native-toolchain.ts; moduleUsesNet already
 * answers true for these, so scr_net.c comes along). */
export function moduleUsesHttpServer(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "http").http;
}

/** True when the module uses the REAL h2 surface (scr_http2.c): any core
 * http2.* libCall, or an h2 handle type left behind by a fenced statement
 * (its emitted release call needs the unit — the moduleUsesNet story). */
export function moduleUsesHttp2(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "http2").http2;
}

/** True when the module contains any tls.* or https.* libCall — the link
 * switch that pulls scr_tls.c and the vendored mbedTLS archive into the
 * binary (native-toolchain.ts; moduleUsesNet and moduleUsesHttpServer already answer
 * true for these, so scr_net.c and scr_http.c come along). TLS-free
 * programs keep their exact link line and never build mbedTLS. */
export function moduleUsesTls(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "tls").tls;
}

/** True when the module contains any tlsca.* libCall — the link switch
 * for scr_tls_ca.c, the CA-store introspection unit (getCACertificates /
 * rootCertificates / setDefaultCACertificates). Deliberately SEPARATE
 * from moduleUsesTls: the unit is plain PEM-block bookkeeping, so a
 * program that only inspects the CA store never pulls mbedTLS. native-toolchain.ts
 * also compiles the unit whenever TLS itself links — scr_tls.c consults
 * the unit's default-set override for its trust anchors. */
export function moduleUsesTlsCa(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "tlsCa").tlsCa;
}

/** True when the module has dynamic-tier jsval operations or inline-cache
 * sites: the link switch for the scr_js_* runtime units (two-tier design
 * I3). Programs without them never link a scr_js_ symbol. */
export function moduleUsesDynTier(mod: IrModule): boolean {
  return scanRuntimeFeatures(mod, "dynTier").dynTier;
}
