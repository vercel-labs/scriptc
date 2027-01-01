import type { NativeOptimization } from "../optimization.js";
import { type WindowsSubsystem } from "../targets.js";

export interface CcOptions {
  /** Path of the generated (or hand-written) program TU: a .c file, or the
   * LLVM backend's .ll — clang compiles IR text natively on the same
   * command line, so both ride this one seat. */
  cPath: string;
  /** Where the program TU's bytes are read from, when that is not `cPath`: an invocation-private
   * copy that a concurrent build of another program cannot replace. `cPath` stays the spelling
   * clang sees (`__FILE__`, debug file names) and the one cache keys name. */
  cSourcePath?: string;
  /** Path of the native executable to produce. */
  outPath: string;
  /** Additional identity for a translation unit whose complete non-system
   * dependency graph is owned by the caller. Persistent caching is disabled
   * when omitted: arbitrary C can depend on same-path edited headers and on
   * compiler-visible source spelling (`__FILE__`), neither of which the
   * top-level bytes alone can safely represent. scriptc's frontend supplies
   * this for its generated LLVM IR; caller-supplied C deliberately does not. */
  cacheIdentity?: string;
  /** Native optimization posture. Release preserves the historical -O2
   * executable lane; dev selects -O0 and may compile a caller-provided LLVM
   * shard set into independently cached objects before the final link. */
  optimization?: NativeOptimization;
  /** Remove symbol/debug payload from the linked executable. */
  strip?: boolean;
  /** PE executable subsystem; omitted and console use the driver default. */
  windowsSubsystem?: WindowsSubsystem;
  /** Optional equivalent LLVM modules for dev compilation. Unsupported
   * targets or merge failures fall back to the canonical cPath TU. */
  programShards?: readonly { name: string; source: () => string }[];
  /** Canonical externally visible definitions retained while shard merging
   * demotes generated cross-shard linkage back to local symbols. */
  programPublicSymbols?: readonly string[];
  /** Build with ASan + the runtime RC audit (test/debug lane). */
  sanitize?: boolean;
  /** Additional native archives/objects, appended after the generated
   * program TU so their symbols resolve outbound FFI calls. These inputs can
   * be thin archives or linker scripts with mutable transitive dependencies,
   * so their builds bypass the complete-executable cache while still reusing
   * cached runtime objects. */
  linkInputs?: readonly string[];
  /** Driver-neutral system library names, emitted as `-l<name>` after
   * linkInputs. Because the linker resolves these ambient names to files,
   * their builds bypass the complete-executable cache while still reusing
   * cached runtime objects. */
  systemLibraries?: readonly string[];
  /** Darwin framework names, emitted as distinct driver arguments. */
  frameworks?: readonly string[];
  /** Isolated native Worker contexts; every runtime object must use TLS. */
  workers?: boolean;
  /** Compile the runtime with SCR_YIN (backend/young-nursery.ts). */
  youngNursery?: boolean;

  regex?: boolean;
  /** The program uses one of the copying/typed-array bridge intrinsics
   * implemented in scr_copying.c (index.ts detects them on the IR).
   * Off keeps that optional TU out of unrelated binaries. */
  copying?: boolean;
  /** The program uses a statically-labelled non-UTF-8 TextDecoder. Its
   * generated mapping tables live behind SCR_TEXT_DECODER_LEGACY so the
   * always-compiled bytes TU stays in the historical size class otherwise. */
  textDecoderLegacy?: boolean;
  /** The program reads a BigInt typed-array constructor as a value
   * (BigInt64Array, BigUint64Array): its element kinds, which no double
   * represents, live in the JavaScript object model build (t262-da §J).
   * The fact ORs into jsObjectModel (jsObjectModelFact), so every unit the
   * program links names the same SCR_JS_OBJECT_MODEL builds; a program
   * without it keeps the default objects byte for byte. */
  bigintBytes?: boolean;
  /** The program uses fs/promises.open or a FileHandle value
   * (moduleUsesFileHandle on the IR): compiles scr_file_handle.c. Keeping
   * the descriptor object and promise adapters in their own unit preserves
   * the base runtime's size class for programs that never open a handle. */
  fileHandle?: boolean;
  /** The embedded npm graph references fetch (index.ts detects it on the
   * IR): compiles the NATIVE fetch bridge (scr_fetch.c over scr_net +
   * scr_tls + scr_http's client parser + zlib — the socket units join
   * the link implicitly, no libcurl anywhere), which builds for every
   * target the socket units reach: hosts, linux cross, win32 cross.
   * Fetch-free builds keep their exact link line. */
  fetch?: boolean;
  /** The Proxy global's descriptor and set paths (scr_dyn_proxy_ops.c). */
  proxy?: boolean;
  /** The URLPattern global (scr_urlpattern.c). */
  urlPattern?: boolean;
  /** The WebSocket client (scr_websocket.c): the global WebSocket class. */
  webSocket?: boolean;
  /** The program uses zlib (index.ts detects zlib.* libCalls on the IR):
   * compiles scr_zlib.c — the regex gating precedent, so zlib-free
   * binaries keep their exact link line. Every driver compiles the vendored
   * zlib, the copy Node bundles (ensureZlibObjects), so compressed bytes match
   * Node's. */
  zlib?: boolean;
  /** The program uses node:zlib's Brotli forms (with zlib): compiles
   * scr_brotli.c and links the vendored brotli archive. */
  brotli?: boolean;
  /** The program uses node:zlib's zstd forms (with zlib): compiles
   * scr_zstd.c and links the vendored zstd objects. */
  zstd?: boolean;
  /** The program uses an Intl form that only ICU can answer (the `icu.*`
   * libCalls: default-locale number/date formats, word segmentation):
   * compiles scr_intl.c and links the ICU archive, and the
   * executable gets icudt78l.dat next to it. Every engine-free form keeps
   * linking none of it. */
  intl?: boolean;
  /** With `intl`: the installed runtime pack's ICU archive and the include
   * root of the ICU headers it ships. The C-source path then links that
   * archive and compiles scr_intl.c against those headers, instead of
   * building ICU from its fetched release with Zig's C++ driver. */
  icuPack?: { archive: string; include: string };
  /** The program uses node:assert (index.ts detects assert.* libCalls on
   * the IR): compiles scr_assert.c — the zlib gating precedent, so
   * assert-free binaries keep their exact size class. scr_regex.c calls
   * the assert throw/inspect helpers (assert.match lives there) and
   * scr_symbol.c calls the equality message assemblers (assert.eqSym
   * lives there), so the regex and symbol switches also pull this
   * file. */
  assert?: boolean;
  /** The program uses util.inspect/format (index.ts detects insp.*
   * libCalls on the IR): compiles scr_inspect.c — the assert gating
   * precedent, so inspect-free binaries keep their exact size class. */
  inspect?: boolean;
  /** A Console built with inspectOptions or colorMode: its methods' option-
   * aware runtime entries, and the tty color tables colorMode 'auto' reads
   * (scr_tty_colors.c). */
  consoleOptions?: boolean;
  /** The program dispatches prototype methods on dyn receivers (index.ts
   * detects dynInvoke nodes / dyn.defineProps libCalls on the IR):
   * compiles scr_dyn_invoke.c — the assert gating precedent, so
   * dispatch-free binaries keep their exact size class. */
  dynInvoke?: boolean;
  /** The program uses the diagnostics_channel surface (index.ts detects
   * dc.* libCalls on the IR): compiles scr_dc.c — pure data structure
   * over the checked-dynamic tree (no loop hooks, no install), cross-compiles everywhere.
   * Channel-free binaries keep their exact size class. */
  dc?: boolean;
  /** The program uses the checked-dynamic async surfaces
   * (moduleUsesDynAsync on the IR, or the dynInvoke/dc gates — their TUs
   * call into this one): compiles scr_async_dyn.c — dyn-promise
   * reactions, AsyncLocalStorage, the unhandledRejection/warning
   * process events. */
  dynAsync?: boolean;
  /** fs.openAsBlob: scr_fs_blob.c, the Blob unit reading a file on demand. */
  fsOpenAsBlob?: boolean;
  /** The program has dynamic-tier jsval operations (moduleUsesDynTier on
   * the IR): compiles the scr_js_* units (two-tier design I3). Programs
   * without them link no scr_js_ symbol. */
  dynTier?: boolean;
  /** The program calls a Promise static with a foreign constructor
   * (`Promise.all.call(C, …)`): compiles scr_js_promise_generic.c, the
   * specification's algorithms over the checked-dynamic tier. Its values
   * adopt through scr_async_dyn.c, so the unit needs dynAsync and
   * dynInvoke too; programs without the call link none of it. */
  promiseGeneric?: boolean;
  /** Checked-dynamic stream slots (stream.dynNative / stream.pipeDyn):
   * compiles scr_stream_dyn.c. */
  streamDyn?: boolean;
  /** Own properties JavaScript adds to children: compiles scr_dyn_handle_props.c. */
  handleProps?: boolean;
  /** ChildProcess listener removal and signalCode: compiles
   * scr_child_lifecycle.c. */
  childLifecycle?: boolean;
  /** process.features as a value links scr_process_features.c. */
  processFeatures?: boolean;
  /** Node islands and child_process together: compiles
   * scr_node_island_child.c. */
  islandChild?: boolean;
  /** The spawnSync and exec/execFile-callback `cwd`/`input`/`shell`
   * entries: the SCR_CHILD_CP_OPTIONS build of scr_child.c. */
  childOptionExt?: boolean;
  /** node:cluster's module surface: compiles scr_cluster.c. */
  cluster?: boolean;
  /** A spawnSync capture read as a Buffer: compiles scr_child_capture.c. */
  spawnCaptureBytes?: boolean;
  declAdopt?: boolean;
  typeOrigins?: boolean;
  /** A dev executable's report of failed checked conversions: compiles
   * scr_conversion_trace.c. */
  conversionTrace?: boolean;
  /** for await over checked-dynamic values: compiles scr_dyn_for_await.c. */
  dynForAwait?: boolean;
  /** for-of over a checked-dynamic array stepped by index: compiles
   * scr_dyn_array_iter.c. */
  dynArrayIter?: boolean;
  /** The keyed collections' prototype objects and member values, their
   * constructors' adder lookup and the ES2025 Set compositions: compiles
   * scr_dyn_collections.c. */
  dynCollections?: boolean;
  /** Object.isExtensible and Object.isSealed of a value typed dynamically:
   * compiles scr_dyn_integrity.c. */
  dynIntegrityQueries?: boolean;
  /** Reflect.getPrototypeOf's primitive-target check: compiles
   * scr_dyn_reflect_proto.c. */
  reflectProtoTarget?: boolean;
  /** The prototype read of a class test's walk: compiles
   * scr_dyn_class_test.c. */
  classTestPrototype?: boolean;
  /** `delete` of a key a record's type does not declare: compiles
   * scr_record_source_delete.c. */
  recordSourceDelete?: boolean;
  /** A partial record assertion to a type whose values may be frozen:
   * compiles scr_record_view_frozen.c. */
  recordViewFrozen?: boolean;
  /** A generator that binds its parameters at the call: compiles
   * scr_gen_bind.c. */
  genBind?: boolean;
  /** A generator function that reads `this` (dyn.generatorThis): compiles
   * scr_gen_receiver.c. */
  genReceiver?: boolean;
  /** Native i64/u64 accessors and formatting (scr_ints.c). External IR
   * only. */
  ints?: boolean;
  /** A kept-source read of a record-to-record conversion: compiles
   * scr_record_source_get.c. */
  recordSourceGet?: boolean;
  /** Captured stack frames (scr_traceback.c). */
  tracebacks?: boolean;
  /** Decimal digit forms for float formatting (scr_float_digits.c). */
  floatDigits?: boolean;
  /** A join of an array of strings: compiles scr_arr_join_str.c. */
  arrJoinStr?: boolean;
  /** events.once with options (events.onceSignal): compiles
   * scr_events_once_signal.c. */
  eventsOnceSignal?: boolean;
  /** util.MIMEType and util.MIMEParams: compiles scr_mime.c. */
  mime?: boolean;
  /** node:sqlite: compiles scr_sqlite.c and links the vendored SQLite
   * archive. */
  sqlite?: boolean;
  /** `--large-pages`: compiles scr_text_pages.c. */
  largePages?: boolean;
  /** Web streams in checked-dynamic code: compiles scr_webstreams.c and
   * scr_dyn_handle_class.c. */
  webStreams?: boolean;
  /** A program that builds a Blob or File: the SCR_WEB_BODIES build of
   * scr_fetch.c, which sends the blob's bytes and its type as Content-Type. */
  webBodies?: boolean;
  /** AbortController and AbortSignal: compiles scr_abort.c, unless the
   * program compiles the fetch unit, which has them. */
  abortSignal?: boolean;
  /** util.debounce and util.throttle: compiles scr_util_timing.c. */
  utilTiming?: boolean;
  /** util.markPromiseAsHandled: compiles scr_util_mark_handled.c. */
  utilMarkPromiseAsHandled?: boolean;
  /** util.setTraceSigInt: compiles scr_util_trace_sigint.c. */
  utilTraceSigInt?: boolean;
  /** Buffer.prototype methods called on checked-dynamic values:
   * compiles scr_bytes_dyn.c. */
  dynBuffer?: boolean;
  /** createRequire's computed require and require.resolve: compiles
   * scr_require.c. */
  computedRequire?: boolean;
  /** An untyped path of a synchronous fs function: compiles
   * scr_fs_path_value.c. */
  fsPathValue?: boolean;
  /** Builtin functions read as values: compiles scr_builtin_values.c. */
  builtinValues?: boolean;
  /** A standard library prototype object read as a value in a JavaScript
   * source (`Date.prototype`): compiles scr_dyn_stdlib_prototype.c. */
  stdlibPrototypeValue?: boolean;
  /** DataView.prototype read as a value in a JavaScript source
   * (`DataView.prototype`): compiles scr_data_view_proto.c. */
  dataViewPrototypeValue?: boolean;
  /** A computed read of the global object, or `… in globalThis`: compiles
   * scr_global_host_absent.c and the SCR_GLOBAL_HOST_ABSENT build of
   * scr_node_builtin.c. */
  hostAbsentGlobals?: boolean;
  /** A runtimeFence that stands for a deferred diagnostic: compiles
   * scr_deferred_fence.c, its stderr reporter. */
  deferredFence?: boolean;
  /** `fn.constructor = value` on a function value: compiles
   * scr_dyn_fn_own.c. */
  functionOwnWrite?: boolean;
  /** An Array.prototype method runs over an array-like receiver:
   * compiles scr_dyn_array_like.c, which the dyn-invoke unit's array
   * dispatch calls for receivers that are not arrays. */
  arrayLikeDispatch?: boolean;
  /** A builtin prototype method read as a value in a JavaScript source:
   * compiles scr_dyn_builtin_methods.c. */
  builtinMethodValue?: boolean;
  /** The program constructs EventTarget/Event/CustomEvent values or
   * calls events.addAbortListener (the event.* libCalls), or uses the
   * native fetch AbortSignal built on the same engine: compiles
   * scr_event_target.c. */
  eventTarget?: boolean;
  /** The WebAssembly API: compiles scr_wasm.c. */
  wasm?: boolean;
  /** WebAssembly.compileStreaming and instantiateStreaming: compiles
   * scr_wasm_streaming.c alongside the fetch unit. */
  wasmStreaming?: boolean;
  /** SCR_WASM_JSPI: the build of scr_wasm.c with WebAssembly.Suspending,
   * WebAssembly.promising and SuspendError. */
  wasmJspi?: boolean;
  /** Node-API addon loading (process.dlopen): compiles scr_napi.c and
   * exports the napi_* / node_api_* symbols from the executable. */
  napi?: boolean;
  /** SCR_WARNING_REPLACE: process.emitWarning replacement support. */
  warningReplace?: boolean;
  /** SCR_PROMISE_REJECT_DYN: the scr_async.c build with the reject closure
   * a checked-dynamic promise reasons with. */
  promiseRejectDyn?: boolean;
  /** SCR_JS_OBJECT_MODEL: the build of a unit that carries every JavaScript
   * object model feature the program reaches (t262-da §J). */
  jsObjectModel?: boolean;
  /** The program resizes, grows or detaches an ArrayBuffer: compiles the
   * buffer views registry, scr_js_buffers.c, whose arming call the program's
   * %main emits. The fact ORs into jsObjectModel, so the unit's definition
   * of the JavaScript object model build is already on. */
  mutableBuffers?: boolean;
  /** SCR_FS_FLAGS: writeFile's `flag` option and copyFile's mode argument
   * (scr_fs_flags.c and that build of scr_fs_cp.c). */
  fsFlags?: boolean;
  inspPromise?: boolean;
  /** fs.existsSync over a path value that may not be a string: compiles
   * scr_fs_exists_dyn.c. */
  fsExistsValue?: boolean;
  /** node:module's enableCompileCache, getCompileCacheDir, flushCompileCache
   * and constants: compiles scr_module_cache.c. */
  moduleCompileCache?: boolean;
  /** node:module's SourceMap class: compiles scr_source_map.c. */
  sourceMap?: boolean;
  /** SCR_FN_MEMBER_PROPS: a function's inherited member shadowed by an own
   * data property (`fn.call = f`; that build of scr_json.c and
   * scr_dyn_invoke.c). */
  fnMemberProps?: boolean;
  /** The program constructs a Proxy: the runtime compiles scr_dyn_proxy.c
   * (the SCR_NATIVE_PROXY build) in place of scr_json.c. */
  nativeProxy?: boolean;
  /** The BYTE-data spellings of the options write and
   * fs.promises.writeFile: compiles scr_fs_bytes_write.c. */
  fsBytesWrites?: boolean;
  /** Off-thread fs/promises (scr_fsp_async.c). */
  fspAsync?: boolean;
  /** string_decoder's checked-dynamic chunk forms: compiles
   * scr_bytes_strdec_dyn.c. */
  strdecDyn?: boolean;
  /** SCR_PROCESS_EXTRAS / SCR_NET_SERVER_OFF: process.prependListener,
   * stdin.isRaw and server.off (the dyn-async and net units). */
  processExtras?: boolean;
  /** SCR_STREAM_WRITE_ERRORS: the stream unit publishes the error each
   * write completion callback receives (error-taking write callbacks). */
  streamWriteErrors?: boolean;
  /** The program holds a process output stream as a value. With
   * `nodeIsland` it compiles scr_node_island_stdio.c and defines
   * SCR_NODE_ISLAND_STDIO: the island's process.stdout.write and
   * process.stderr.write are the program's write slots. */
  stdioObject?: boolean;
  /** SCR_TTY_COLORS: the process stream object has getColorDepth and
   * hasColors on a terminal; compiles scr_tty_colors.c (a program that holds
   * a process stream as a value and names one of them). */
  ttyColors?: boolean;
  /** The program pipes or unpipes a stream: compiles
   * scr_stream_pipe_events.c (Node's pipe lifecycle). */
  streamPipeEvents?: boolean;
  /** SCR_HTTP_BODY_ITER: scr_http.c's IncomingMessage body bridge, the
   * unit's only code that reaches the stream unit (a program that can reach
   * a message's Symbol.asyncIterator). */
  httpBodyIter?: boolean;
  /** SCR_ASSERT_INSPECT_OPS: scr_inspect.c carries the scr_insp_dyn table for
   * assert.ifError, installed by scr_inspect_install() from main() (the
   * table keeps the dyn renderer alive). */
  assertIfErrorDyn?: boolean;
  /** SCR_INSPECT_CALLBACKS: scr_inspect.c carries the run-time options
   * callbacks (a stylize callback, a sorted comparator), the only inspect
   * code that calls into the checked-dynamic tier. A program whose inspect
   * options are literals keeps the default build and links no callback. */
  inspectRuntimeOptions?: boolean;
  /** SCR_FS_STREAM_SIGNAL: fs.ReadStream and fs.WriteStream apply their
   * options' `signal` (a program whose stream options can hold one). */
  fsStreamSignal?: boolean;
  /** SCR_CHILD_ERR_FIELDS: the spawnSync result's `.error` carries Node's
   * errnoException fields (errno, syscall, path, spawnargs). */
  childErrorFields?: boolean;
  /** SCR_CHILD_STREAM_FLOW: a child's output streams keep Node's flowing
   * state (pause(), resume(), isPaused(), readableFlowing). */
  childStreamFlow?: boolean;
  /** Calls into Node.js (@scriptc/node): compiles scr_node_island.c and
   * the event loop with SCR_NODE_ISLANDS (its helper slot). */
  nodeIsland?: boolean;
  /** Module namespace objects as checked-dynamic values: compiles
   * scr_module_namespace.c. */
  moduleNamespace?: boolean;
  /** A module namespace boxed for typed code: compiles
   * scr_module_namespace_dyn.c. */
  moduleNamespaceDyn?: boolean;
  /** node:module's Module class object: compiles scr_module_class.c, which
   * installs the class through scr_dyn_handle_class.c. */
  moduleClass?: boolean;
  /** Primitive wrapper objects: compiles scr_js_wrapper.c. */
  primitiveWrapper?: boolean;
  /** %Iterator% and %Iterator.prototype%: compiles scr_js_iterator.c. */
  iteratorProto?: boolean;
  /** The program uses the process-events surface (signal/exit listeners,
   * stdin events, for-await over stdin — moduleUsesProcessEvents on the
   * IR): compiles scr_events.c into the binary. Event-free binaries keep
   * their exact link line and size class. */
  events?: boolean;
  /** The program uses the node:events EventEmitter surface
   * (moduleUsesEmitter on the IR): compiles scr_events_emitter.c into the
   * binary — the events gating precedent, but pure data structure (no
   * loop hooks, no install), so it cross-compiles everywhere win32
   * included. Emitter-free binaries keep their exact link line. */
  emitter?: boolean;
  /** The program uses ES Symbol values (moduleUsesSymbol on the IR):
   * compiles scr_symbol.c into the binary — the emitter gating precedent:
   * pure data structure (no loop hooks, no install; the Symbol.for
   * registry initializes lazily), so it cross-compiles everywhere.
   * Symbol-free binaries keep their exact link line. */
  symbol?: boolean;
  bigint?: boolean;
  /** BigIntStats member reads: compiles scr_stats_bigint.c. Every other
   * bigint program keeps its exact link line and size. */
  bigstats?: boolean;
  /** Records URLSearchParams use in the build identity. Its runtime unit is
   * part of the base sources because checked URL handles expose searchParams. */
  searchParams?: boolean;
  /** The program uses the node:querystring surface (moduleUsesQs on the
   * IR): compiles scr_qs.c into the binary — the searchParams gating
   * precedent: pure data transforms (no loop hooks, no install),
   * cross-compiles everywhere. qs-free binaries keep their exact link
   * line (escape-only programs ride the always-linked component encoder
   * and never flip this). */
  qs?: boolean;
  /** The program promisifies an untyped function (util.promisify over
   * `any`): compiles scr_util_promisify.c, which also references the
   * dyn-async and dyn-invoke units. */
  utilPromisify?: boolean;
  /** The program uses EventEmitter or a stream class as an untyped
   * constructor value (a constructor function's base): compiles
   * scr_dyn_builtin_class.c, which also references the inspection,
   * dyn-invoke and symbol units. */
  dynBuiltinClass?: boolean;
  /** The program uses a stream class as an untyped constructor value:
   * compiles scr_dyn_builtin_stream.c, the constructors' stream half, which
   * also references the stream unit. */
  dynBuiltinStream?: boolean;
  /** The program uses native util parsing, comparison, or styling. Optional
   * utility units also require their symbol, inspection, and warning features. */
  parseArgs?: boolean;
  /** The program uses the node:stream class surface (moduleUsesStream on
   * the IR): compiles scr_stream.c and scr_fs_stream.c (fs.ReadStream /
   * fs.WriteStream) into the binary — always alongside
   * scr_events_emitter.c, which moduleUsesEmitter answers true for
   * whenever this does (the stream classes root at the emitter). Pure
   * data structure plus the loop's deferred-tick hook — no poller, so it
   * cross-compiles everywhere win32 included. */
  stream?: boolean;
  /** The program uses the node:net surface (moduleUsesNet on the IR):
   * compiles scr_net.c into the binary — the events gating precedent, so
   * net-free binaries keep their exact link line. */
  net?: boolean;
  /** The program uses the node:http server surface (moduleUsesHttpServer
   * on the IR): compiles scr_http.c — always alongside scr_net.c, which
   * moduleUsesNet answers true for whenever this does. */
  http?: boolean;
  /** The program uses the REAL node:http2 surface (moduleUsesHttp2 on
   * the IR): compiles scr_http2.c — always alongside scr_net.c and
   * scr_http.c, which the link features turn on with it
   * (LINK_FEATURE_REQUIREMENTS). */
  http2?: boolean;
  /** The program uses the node:dgram or node:dns surface (moduleUsesDgram
   * on the IR): compiles scr_dgram.c into the binary — the net gating
   * precedent, so dgram-free binaries keep their exact link line — always
   * alongside scr_net.c, which owns the net.BlockList matcher the options'
   * block lists are read through (LINK_FEATURE_REQUIREMENTS). */
  dgram?: boolean;
  /** The program uses node:dns/promises (the dns.promisesLookup libCalls):
   * compiles scr_dns_promises.c over the dgram unit, so callback-only
   * binaries keep their exact link line. */
  dnsPromises?: boolean;
  /** The program uses dns.Resolver or the resolve/reverse/setServers
   * forms (the dnsResolve runtime feature): compiles scr_dns_resolve.c
   * over the dgram unit, so programs that only call dns.lookup keep
   * their exact link line. */
  dnsResolve?: boolean;
  /** A dgram socket converts to or from an untyped value: compiles
   * scr_dgram_dyn.c over the dgram unit, so typed dgram binaries keep
   * their exact link line. */
  dgramDyn?: boolean;
  /** A TextEncoder or TextDecoder record converts to or from an untyped
   * value: compiles scr_text_codec_dyn.c, so typed codec binaries keep
   * their exact link line. */
  textCodecDyn?: boolean;

  /** The program uses fs.watch (moduleUsesFsWatch on the IR): compiles
   * scr_watch.c into the binary — the net gating precedent, so watch-free
   * binaries keep their exact link line. */
  watch?: boolean;
  /** The program uses fs.watchFile or fs.unwatchFile (moduleUsesFsWatchFile
   * on the IR): compiles scr_watch_file.c into the binary — its own gated
   * unit under the same precedent, so polling-free binaries keep their
   * exact link line. */
  watchFile?: boolean;
  /** The program uses fsPromises.watch (moduleUsesFsWatchEvents on the IR):
   * compiles scr_watch_async.c into the binary, and with it scr_watch.c
   * (the iterator is a queue over that unit's watcher). */
  watchEvents?: boolean;
  /** The program uses filehandle.readableWebStream: compiles
   * scr_fs_web_stream.c into the binary, and scr_webstreams.c with it. */
  fsWebStream?: boolean;
  fsUtf8Stream?: boolean;
  /** The executable manifest has a format-5 foreign callback descriptor:
   * compiles the MPSC queue/self-pipe unit. Other FFI and non-FFI binaries
   * keep their existing runtime size class. */
  foreignFfi?: boolean;
  /** The program uses node:test (moduleUsesNodeTest on the IR): compiles
   * scr_test.c into the binary — the net gating precedent, so test-free
   * binaries keep their exact link line. */
  nodeTest?: boolean;
  /** The program uses the node:tls or node:https surface (moduleUsesTls on
   * the IR): compiles scr_tls.c and links the vendored mbedTLS archive
   * (built lazily and cached per flavor). Always
   * alongside scr_net.c and scr_http.c, which moduleUsesNet /
   * moduleUsesHttpServer answer true for whenever this does. TLS-free
   * binaries keep their exact link line and never compile mbedTLS. */
  tls?: boolean;
  /** The program uses the CA-store introspection surface (moduleUsesTlsCa
   * on the IR — getCACertificates / rootCertificates /
   * setDefaultCACertificates): compiles scr_tls_ca.c, PEM-block bookkeeping
   * plus the platform certificate-store reader on Windows, with NO mbedTLS
   * dependency, so an introspection-only binary never builds the archive.
   * The unit also compiles whenever `tls` does — scr_tls.c consults its
   * default-set override and shared Windows-certificate enumerator. */
  tlsCa?: boolean;
  /** crypto.createCipheriv/createDecipheriv and WebCrypto's encrypt and
   * decrypt: compiles scr_cipher.c (and, with webcrypto,
   * scr_webcrypto_aes.c) and links the mbedTLS archive (shared with tls). */
  cipher?: boolean;
  /** crypto.createECDH and ECDH.convertKey: compiles scr_ecdh.c and links
   * the mbedTLS archive (shared with tls). */
  ecdh?: boolean;
  /** crypto.createDiffieHellman, getDiffieHellman and
   * createDiffieHellmanGroup: compiles scr_dh.c and links the mbedTLS
   * archive (shared with tls). */
  dh?: boolean;
  /** crypto.argon2 and crypto.argon2Sync: compiles scr_argon2.c. */
  argon2?: boolean;
  /** ML-KEM (mlkem-native): compiles scr_mlkem.c and links the vendored
   * ML-KEM archive. */
  mlkem?: boolean;
  /** Asymmetric KeyObjects and signatures: compiles scr_pki.c and links
   * the mbedTLS archive. */
  pki?: boolean;
  /** Ed25519 with pki: compiles scr_ed25519.c (the vendored libsodium
   * Ed25519). */
  ed25519?: boolean;
  /** X509Certificate fields: compiles scr_x509.c. */
  x509?: boolean;
  /** crypto.subtle importKey/sign/verify/digest: compiles scr_webcrypto.c. */
  webcrypto?: boolean;
  /** perf_hooks event-loop metrics: compiles scr_perf_loop.c. */
  perfLoop?: boolean;
  /** Internal compiler hook: called only after a strict native artifact hit
   * or a successful stable build has installed `outPath`. The executable
   * frontend cache uses it to publish its stamp after native dependencies
   * have validated; arbitrary compileC callers leave it unset. */
  onArtifactReady?: (artifact: ValidatedNativeArtifact) => Promise<void>;
}

/** Whether a link applied the symbol ordering file the program needed. A
 * local link that could not select lld drops the order and warns; CI treats
 * that drop as an error, so a cache entry that records it must not answer a
 * CI build. */
export interface NativeSymbolOrderState {
  required: boolean;
  applied: boolean;
}

/** Native dependency proof attached to an executable frontend-cache entry.
 * compileC produces this only after its strict local/CAS validation succeeds;
 * the early reader replays it before restoring the final executable. */
export interface ValidatedNativeArtifact {
  dependencies: NativeArtifactDependency[];
  /** Set when the link had a symbol ordering file to apply. */
  symbolOrder?: NativeSymbolOrderState;
}

export interface LibArchiveOptions {
  /** The program TU (.c or .ll — clang compiles either with -c). */
  cPath: string;
  /** Invocation-owned program source to compile under `cPath`'s public
   * spelling. Library assembly uses this for the identity-free projection of
   * a complete caller-visible TU; its bytes drive every native cache key. */
  programSource?: string;
  /** Optional equivalent LLVM modules for native compilation. The public
   * `programSource` remains the canonical TU/cache identity; these stable
   * shards compile independently and are relocatably merged into one program
   * object before archive assembly. */
  programShards?: readonly { name: string; source: () => string }[];
  /** Canonical externally visible definitions retained while the shard merge
   * demotes generated cross-shard linkage back to local symbols. */
  programPublicSymbols?: readonly string[];
  /** Tiny LLVM module carrying volatile library identity getters.
   * Its bytes join the complete archive key, but the source itself exists
   * only in the invocation-private build directory and the large program-
   * object cache is keyed independently. */
  identityLlvmSource?: string;
  /** The archive to produce (<name>.lib.a). */
  outPath: string;
  /** Caller-owned identity for the generated TU's complete non-system
   * dependency graph. Omission bypasses persistent artifact/object caching,
   * matching compileC's arbitrary-input safety boundary. */
  cacheIdentity?: string;
  sanitize?: boolean;
  /** Native optimization posture: release = -O2, dev = -O0. */
  optimization?: NativeOptimization;
  /** Multi-instance library mode (the profile's abi.localize_runtime): the
   * external symbols to KEEP global — every other scriptc external
   * definition in the archive (the runtime's internals, the program TU's
   * mangled functions and globals, vendor objects) is demoted to a local
   * symbol. Toolchain sanitizer ABI remains external as required,
   * so N archives built under pairwise-distinct prefixes link into one
   * process with no symbol collisions and no shared mutable runtime state.
   * Undefined references (the target C/math runtime and system APIs, plus
   * sanitizer ABI in instrumented builds) keep their global binding. Windows
   * embedders additionally link advapi32, iphlpapi, and ws2_32. Omitted = the
   * classic archive, unchanged. Admitted for darwin/linux/win32 native
   * hosts, linux/android/windows cross triples from any host, and macos/ios
   * cross triples from a darwin host (compileLibrary owns the refusal
   * fence). */
  localizeSymbols?: readonly string[];
  /** Thread-instanced state (the profile's abi.instance_per_thread): every
   * TU of the archive compiles with -DSCR_THREAD_INSTANCES, moving the
   * runtime units' mutable statics into thread-local storage (SCR_TL in
   * scr_runtime.h) to match the program TU's thread-local globals — one
   * complete instance per embedder thread. The define rides cflags, so
   * every cache tier keys it automatically; omitted = the classic
   * archive, unchanged. */
  threadInstances?: boolean;
  /** The profile_format-3 host-loop pump: compile the source archive with
   * -DSCR_HOST_LOOP and append scr_async.c + scr_host_loop.c (the pump's
   * units), or select the matching prebuilt library-pack flavor. Omitted =
   * the async_free library, byte for byte. */
  hostLoop?: boolean;
  /** Checked-dynamic promise work (scr_async_dyn.c). */
  dynAsync?: boolean;
  /** A promise inspection (util.inspect's promise arm): the archive's
   * scr_inspect.c build reads a rejected promise's reason through
   * scr_async_dyn.c. */
  inspPromise?: boolean;
  /** Off-thread fs/promises (scr_fsp_async.c and the SCR_FSP_ASYNC builds). */
  fspAsync?: boolean;
  /** IR-detected link gates (the compileC precedent, refusal-narrowed). */
  dynInvoke?: boolean;
  /** Buffer.prototype methods on checked-dynamic values: scr_bytes_dyn.c,
   * with dynInvoke. */
  dynBuffer?: boolean;
  /** See CompileOptions.dynTier: the scr_js_* units. */
  dynTier?: boolean;
  /** See CcOptions.hostAbsentGlobals: scr_global_host_absent.c and the
   * SCR_GLOBAL_HOST_ABSENT build of the builtin lookup unit. */
  hostAbsentGlobals?: boolean;
  /** See CcOptions.ints: native i64/u64 accessors (scr_ints.c). */
  ints?: boolean;
  /** See CcOptions.recordSourceGet: the kept-source read of a
   * record-to-record conversion (scr_record_source_get.c). */
  recordSourceGet?: boolean;
  /** Captured stack frames (scr_traceback.c). */
  tracebacks?: boolean;
  /** Decimal digit forms for float formatting (scr_float_digits.c). */
  floatDigits?: boolean;
  /** See CcOptions.processFeatures: the program reads process.features as a
   * value or reads a flag, and the archive carries the flags object
   * (scr_process_features.c). */
  processFeatures?: boolean;
  /** See CcOptions.arrJoinStr: the join of an array of strings
   * (scr_arr_join_str.c). */
  arrJoinStr?: boolean;
  regex?: boolean;
  assert?: boolean;
  inspect?: boolean;
  /** assert.ifError's inspection table: the SCR_ASSERT_INSPECT_OPS build of
   * scr_inspect.c, installed by scr_inspect_install() from the initializer. */
  assertIfErrorDyn?: boolean;
  consoleOptions?: boolean;
  symbol?: boolean;
  bigint?: boolean;
  searchParams?: boolean;
  emitter?: boolean;
  zlib?: boolean;
  /** X509Certificate fields: scr_x509.c. */
  x509?: boolean;
  copying?: boolean;
  textDecoderLegacy?: boolean;
  /** See CcOptions.bigintBytes: the SameValueZero/element-value methods of a
   * BigInt typed array, in the archive's bytes and json units. */
  bigintBytes?: boolean;
  /** See CcOptions.jsObjectModel: the archive's bytes and json units carry
   * the JavaScript object model build. */
  jsObjectModel?: boolean;
  /** See CcOptions.mutableBuffers: the archive carries the buffer views
   * registry, scr_js_buffers.c. */
  mutableBuffers?: boolean;
  /** See CcOptions.fnMemberProps: the archive carries the
   * SCR_FN_MEMBER_PROPS builds of scr_json.c and scr_dyn_invoke.c, so an
   * exported function that defines one of its own call/apply/bind members
   * runs the write the way the executable lane does. */
  fnMemberProps?: boolean;
  /** See CcOptions.declAdopt: a checked cast of a dynamic value adopts the
   * object instead of copying it, and the archive carries scr_decl_adopt.c. */
  declAdopt?: boolean;
  /** See CcOptions.classTestPrototype: an instanceof on an untyped value
   * reads its prototype, and the archive carries scr_dyn_class_test.c. */
  classTestPrototype?: boolean;
  /** See CcOptions.parseArgs: the program uses native util parsing,
   * comparison, or styling, and the archive carries scr_util.c and — with
   * the symbol unit — scr_util_compare.c. */
  parseArgs?: boolean;
  /** See CcOptions.primitiveWrapper: the program converts a primitive with
   * Object() in a JavaScript source, and the archive carries
   * scr_js_wrapper.c. */
  primitiveWrapper?: boolean;
  /** See CcOptions.proxy: a program that can create a proxy, whose
   * initializer installs the descriptor and set table, and the archive
   * carries scr_dyn_proxy_ops.c. */
  proxy?: boolean;
}

export interface NativeArtifactDependency {
  path: string;
  kind: "file" | "directory" | "symlink";
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  /** Symlinks are identity-bearing paths whose target bytes also matter. */
  targetPath?: string;
  targetKind?: "file" | "directory";
  targetDev?: number;
  targetIno?: number;
  targetSize?: number;
  targetMtimeMs?: number;
  targetCtimeMs?: number;
  /** A directory's recursive namespace. This detects a new nested candidate
   * that can begin shadowing an existing system/header dependency. */
  treeDigest?: string;
  treeExclusions?: string[];
}
