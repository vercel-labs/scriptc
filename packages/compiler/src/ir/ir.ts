import { InternalCompilerError } from "../errors.js";
import type { IrLibFn } from "./builtin-signatures.js";
export type { IrLibFn } from "./builtin-signatures.js";
/* scriptc IR — the only interface between frontend and backends.
 *
 * Design rules (see docs/ir.md for node-by-node semantics):
 * - Plain JSON-safe discriminated unions: no classes, no parent pointers,
 *   no cycles. Cross-references are by string id.
 * - Every node carries `loc` (source span) and every expression carries its
 *   computed `type` — backends never re-derive types.
 * - Structured control flow (statement tree), not basic blocks: the only
 * LLVM backend lowers these into control flow. A future IR optimization
 *   pass can run after validation.
 * - The type union is deliberately written for extension (`dyn` shipped
 *   with JSON, `promise` with async). All switches over IrType/IrExpr/
 *   IrStmt must have exhaustive `never` default arms so adding a member
 *   turns into compile errors at every switch that does not handle it.
 */

/** Byte-offset span in the original source file. */
export interface SrcLoc {
  file: string;
  start: number;
  end: number;
}

/* ── types ─────────────────────────────────────────────────────────────── */

/** Numeric typed-array element kinds with a native representation. BigInt
 * typed arrays remain frontend-fenced. */
export type IrBytesElem =
  | "u8"
  | "u8c"
  | "i8"
  | "u16"
  | "i16"
  | "u32"
  | "i32"
  | "f16"
  | "f32"
  | "f64";

export const BYTES_ELEMENT_SIZE: Record<IrBytesElem, number> = {
  u8: 1,
  u8c: 1,
  i8: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  f16: 2,
  f32: 4,
  f64: 8,
};

/** Integer element kinds: a valid element read is never NaN. */
export function isIntegerBytesElem(elem: IrBytesElem): boolean {
  return elem !== "f16" && elem !== "f32" && elem !== "f64";
}

/** Typed-array constructors whose element kind is a BigInt. The typed IR has
 * no BigInt element kind, so these exist only in the checked-dynamic tier:
 * their value is the bytes.constructor libCall naming them, and every element
 * they hold is a checked-dynamic BigInt. */
export const BIGINT_BYTES_NAMES: ReadonlySet<string> = new Set(["BigInt64Array", "BigUint64Array"]);

export const BYTES_ELEMENT_NAME: Record<IrBytesElem, string> = {
  u8: "Uint8Array",
  u8c: "Uint8ClampedArray",
  i8: "Int8Array",
  u16: "Uint16Array",
  i16: "Int16Array",
  u32: "Uint32Array",
  i32: "Int32Array",
  f16: "Float16Array",
  f32: "Float32Array",
  f64: "Float64Array",
};

export type IrType =
  | { kind: "f64" }
  /** Native signed 64-bit two's-complement integer. A scalar, never
   * refcounted, lowered to LLVM `i64`. TypeScript never emits it: it exists
   * so a frontend for a language with fixed-width integers (Go's int64/int,
   * Python's typed int boundaries) can target the IR without routing every
   * value through a double. Wrapping arithmetic, exact division/remainder
   * semantics, poison-free shifts and saturating float conversions are the
   * backend's, not the producer's. */
  | { kind: "i64" }
  /** Native unsigned 64-bit integer. Same representation and rules as
   * `i64`, with unsigned comparisons, division, shifts and conversions. */
  | { kind: "u64" }
  /** An ECMAScript bigint primitive. Runtime values are immutable,
   * arbitrary-precision signed integers (ScrBigInt) whose numeric value,
   * not pointer identity, defines equality. The heap representation is an
   * implementation detail: bigint remains a JS primitive for truthiness,
   * typeof, comparison, inspection, and container semantics. */
  | { kind: "bigint" }
  /** The supported ES Date value slice: a scalar TimeClip'd millisecond
   * value. Getters and toISOString observe only this slot, so copying it
   * through locals/params/fields is exact while Date mutation and object
   * identity remain frontend-fenced. It is therefore intentionally NOT
   * refcounted despite being truthy like every JS object. */
  | { kind: "date" }
  | { kind: "string" } // heap, refcounted, UTF-8
  | { kind: "bool" }
  | {
      kind: "array";
      elem: IrType;
      /** A `(T | undefined)[]` of a number, string or boolean T, stored as
       * T elements (which hold a present undefined by their state). Not
       * part of the type's identity (typeEquals, typeKey): it only lets a
       * checked conversion from a dynamic value accept undefined
       * elements. */
      optionalElements?: true;
    } // heap, refcounted, monomorphic elements
  /** ES `Map<K, V>` — heap, refcounted, insertion-ordered hash map with ONE
   * runtime representation (ScrMap) and type-directed key/value handling,
   * exactly the array pattern (never per-instantiation structs). Keys use
   * numeric SameValueZero, string content, or reference identity, including
   * payload identity for unions of reference keys. isSupportedMapKey and
   * isSupportedMapValue define the frontend/validator storage fences. */
  | { kind: "map"; key: IrType; value: IrType }
  /** ES `Set<T>` — heap, refcounted, insertion-ordered. Map's sibling with
   * the value slot removed: ONE runtime representation (the backend lowers
   * sets onto the map runtime with a constant unit value), elements are
   * exactly Map's KEY types and use the same equality. Reference elements
   * carry retain/release and, when cycle-capable, tracing adapters. */
  | { kind: "set"; elem: IrType }
  /** A regular expression — heap, refcounted, IMMUTABLE. No lastIndex
   * statefulness exists: /g and /y are supported only inside
   * replace/replaceAll/split (where the iteration is internal), and test()
   * on them is rejected. Every regex value today originates from a literal,
   * which backends intern as ONE immortal static per (pattern, flags) pair
   * — bytecode compiles lazily at first use, is never freed, and the RC
   * audit ignores immortals. Deliberately narrower than string: no array
   * elements, no map keys/values, no union arms (a regex arm would have no
   * narrowing test), not JSON-safe. */
  | { kind: "regex" }
  /** A typed array / Node Buffer (Uint8Array, Uint32Array, Float32Array,
   * Float64Array;
   * Buffer IS a Uint8Array subclass and shares the u8 kind) — heap,
   * refcounted, MUTABLE, fixed-length, with ONE runtime representation
   * (ScrBytes) that owns storage or borrows it for subarray and DataView
   * views. Typed-array slice copies. Element reads widen to f64; writes
   * coerce JS-exactly (ToUint8/ToUint32 modular truncation and f32
   * rounding). OOB element access traps like arrays. Allowed
   * as array elements and union arms (tag-based narrowing, like url);
   * fenced out of map keys/values, set elements, and JSON. Holds only raw
   * bytes — never part of a cycle, no trace. */
  | { kind: "bytes"; elem: IrBytesElem }
  /** A WHATWG URL instance (scr_url.c): heap, refcounted, IMMUTABLE — the
   * parsed components are frozen at construction, so getters are pure
   * reads (the mutating lib setters are fenced). Constructed by `new URL`
   * and url.pathToFileURL libCalls. Holds only strings — never part of a
   * cycle, no trace. Allowed as a union arm (narrowing is tag-based, like
   * object arms); fenced out of array elements, map keys/values, and JSON
   * like regex. */
  | { kind: "url" }
  /** A URLSearchParams instance (scr_url.c): heap, refcounted, MUTABLE —
   * an ordered list of decoded (name, value) string pairs. Standalone
   * (`new URLSearchParams(...)`) or the LIVE view of a URL's query
   * (`u.searchParams` — cached on the URL, mutations re-serialize into
   * the URL's query so href reflects immediately). Holds only strings
   * plus at most the owning-URL edge (the URL never points back
   * owningly) — never part of a cycle, no trace. Same container rules
   * as url: union arms fine, arrays/maps/JSON fenced. */
  | { kind: "searchParams" }
  /** An ES symbol value (scr_symbol.c — linked only when the IR uses the
   * symbol surface): heap, refcounted, IMMUTABLE — a runtime-unique
   * IDENTITY whose pointer is the identity (`===` is a pointer compare;
   * equal descriptions are still distinct symbols, JS exactly). Holds at
   * most two strings (description + Symbol.for registry key) — never part
   * of a cycle, no trace. Constructed by `Symbol(desc?)` and
   * `Symbol.for(key)`; typeof answers "symbol"; truthiness is constant
   * true (every symbol is truthy). Allowed as union arms (tag-based
   * narrowing — `typeof u === "symbol"` is the test, like url), array
   * elements (SCR_ELEM_REF identity semantics, the child precedent), and
   * Set elements (identity hashing, SCR_MAP_KEY_REF — the netServer
   * precedent); fenced out of map keys/values and JSON (JSON.stringify
   * drops symbols in Node — rejected instead of diverging without a
   * diagnostic).
   * Property KEYS stay frontend-fenced: static record/class shapes have
   * no symbol-keyed storage. */
  | { kind: "symbol" }
  /** An fs.Stats instance (statSync / fs.promises.stat): heap, refcounted,
   * IMMUTABLE — a snapshot of stat(2) results. Holds no references —
   * never part of a cycle, no trace. Same container rules as url: union
   * arms fine, arrays/maps/JSON fenced. */
  | { kind: "stats" }
  /** statSync/lstatSync/fstatSync with `{ bigint: true }`: the SAME snapshot
   * handle as `stats` (scr_stats_* retain/release), with Node's BigIntStats
   * member table — the integer and `*Ns` members read as `bigint`, the `*Ms`
   * members as `number`, the four time members as `Date`. Distinct kind so
   * the member reads and the type identity differ from Stats. */
  | { kind: "bigintStats" }
  /** A node:fs/promises FileHandle: heap, refcounted, MUTABLE — aliases
   * share one descriptor slot, so close() is idempotent and every alias
   * observes fd === -1 after closure. The final release closes a still-
   * open descriptor, matching Node's ownership safety without its GC
   * warning. Holds no references and cannot participate in a cycle. */
  | { kind: "fileHandle" }
  /** An fs.Dir (opendirSync / fs.promises.opendir): heap, refcounted,
   * MUTABLE — aliases share one directory stream, read an entry at a time;
   * close() closes it for every alias, and the final release closes a
   * still-open stream. Holds no references and cannot be part of a cycle. */
  | { kind: "dir" }
  /** The object fsPromises.mkdtempDisposable / fs.mkdtempDisposableSync
   * answers (scr_lib.c): the created path, its removal and the disposal
   * hooks. Heap, refcounted, IMMUTABLE — it holds the full path so a later
   * process.chdir cannot change what remove() deletes. */
  | { kind: "mkdtempResult" }
  /** A child_process.spawnSync result (scr_child.c): heap, refcounted,
   * IMMUTABLE — the reaped child's status plus its captured utf8 stdout/
   * stderr. Holds only strings — never part of a cycle, no trace. Same
   * container rules as stats. */
  | { kind: "spawnRes" }
  /** A child_process.spawn handle (scr_child.c): heap, refcounted, the
   * ONE mutable builtin value kind — the event loop reaps the child and
   * fires its registered listeners (scr_async.c polls at quiescence).
   * Holds closures until the terminal event fires, then drops them (the
   * registry releases every listener at reap, so a listener capturing its
   * own child never cycles past reap — and every child IS reaped before
   * loop exit, Node's keep-alive semantics). Lean allocation, no trace:
   * the pre-reap closure edges are guaranteed dropped. Same container
   * rules as stats: union arms fine, arrays/maps/JSON fenced. */
  | { kind: "child" }
  /** A node:net server handle (scr_net.c — linked only when the IR uses
   * the net surface). Heap, refcounted, MUTABLE like child: the event
   * loop's net hook accepts connections and fires its listeners.
   * Listeners are held only until the handle settles ('close' fired, or
   * the exit-time cleanup) — the child ownership story, so lean
   * allocation, no trace header. Same container rules as child: union
   * arms fine, arrays/maps/JSON fenced. */
  | { kind: "netServer" }
  /** A node:net socket handle (accepted connection or net.connect
   * client) — the same runtime story as netServer. */
  | { kind: "netSocket" }
  | { kind: "http2Session" }
  | { kind: "http2Stream" }
  /** A node:dgram socket handle (scr_dgram.c — linked only when the IR
   * uses the dgram/dns surface). Heap, refcounted, MUTABLE like
   * netSocket: the loop's dgram hook delivers datagrams and fires its
   * listeners. Listeners are held only until the handle settles ('close'
   * fired, or the exit-time cleanup) — the netSocket ownership story, so
   * lean allocation, no trace header. Same container rules: union arms
   * fine, arrays/maps/JSON fenced. */
  | { kind: "dgramSocket" }
  /** A node:test TestContext handle (scr_test.c — linked only when the
   * IR uses the node:test surface). Heap, refcounted, no cycles (the
   * runner tree owns the children; the parent edge is a borrowed
   * back-pointer): a lean handle like dgramSocket. Test bodies receive
   * it as their parameter; t.test/t.skip/t.todo/t.diagnostic lower to
   * test.* libCalls on it. */
  | { kind: "testCtx" }
  /** A node:http server request (scr_http.c — the parsed head + the body
   * event lists; listeners drop when the body completes, the same
   * settle-releases-listeners story). http.Server itself is a netServer. */
  | { kind: "httpReq" }
  /** A node:http server response (the header list + framing state; holds
   * the socket, never listeners — lean, no trace). */
  | { kind: "httpRes" }
  /** A node:http CLIENT request handle (http.request/http.get — the
   * outbound head + body framing state over a net client socket, with the
   * response/error/timeout/close listener lists; listeners drop at
   * settlement like every other handle). The RESPONSE it delivers is an
   * httpReq — IncomingMessage is one type in Node too. */
  | { kind: "httpClientReq" }
  /** A piped child-output stream (child.stdout / child.stderr — spawn
   * with stdio ["ignore", "pipe", "pipe"]; scr_child.c). Heap, refcounted,
   * MUTABLE like child: the loop's reap pass services the pipe and fires
   * 'data'/'end' listeners, which drop at EOF (the settle-releases-
   * listeners story), so lean allocation, no trace header. Same container
   * rules as child: union arms fine (the checker's `Readable | null`),
   * arrays/maps/JSON fenced. */
  | { kind: "childStream" }
  /** A piped child-input stream (child.stdin — spawn with a piped stdin
   * slot; scr_child.c). Heap, refcounted, and mutable: writes queue into
   * the platform pipe without blocking the JavaScript thread, and
   * drain/finish/error listeners drop when the writer settles. */
  | { kind: "childWriter" }
  /** A process output stream as a FIRST-CLASS value (process.stdout /
   * process.stderr flowing into a `NodeJS.WritableStream` slot — the
   * prefixStream idiom). Representation is the raw FD as a double (1 or
   * 2): a SCALAR kind like f64 — no heap, no refcount, boxes ride
   * SCR_BOX_F64. Truthiness is object-true (Node's streams are objects).
   * The lowered surface is write(string); everything else fences. */
  | { kind: "procStream" }
  /** An fs.FSWatcher handle (scr_watch.c — linked only when the IR uses
   * fs.watch). Heap, refcounted, MUTABLE like child: the event loop's
   * watch hook drains the unit's kqueue (EVFILT_VNODE) and fires its
   * listeners. Listeners are held only until close() (or the exit-time
   * cleanup) — the child ownership story, so lean allocation, no trace
   * header. Same container rules as child: union arms fine (the
   * `FSWatcher | null` polling-fallback local) and map values fine (the
   * watcher registry); arrays and JSON stay fenced. */
  | { kind: "fsWatcher" }
  /** An fsPromises.watch iterator (scr_watch_async.c — linked only when the
   * IR uses it): the queue over an fs.watch handle that the `for await`
   * lowering awaits and drains. Heap, refcounted; consumed only as a
   * for-await source, so it stays out of unions, arrays, maps and JSON. */
  | { kind: "watchEvents" }
  /** An fs.StatWatcher handle (scr_watch_file.c): what fs.watchFile returns.
   * Heap, refcounted; ref()/unref() move its loop liveness and close() stops
   * its own listener registration. */
  | { kind: "statWatcher" }
  /** A tls.SecureContext handle (scr_tls.c): heap, refcounted, IMMUTABLE —
   * a parsed cert/key pair (tls.createSecureContext({ cert, key })) that
   * an SNI callback answers per-servername. Holds no references — never
   * part of a cycle, no trace. Union arms fine (the `ctx?: SecureContext`
   * callback parameter is the `SecureContext | undefined` union); allowed
   * as a Map VALUE (the per-hostname context cache) like child; fenced out
   * of array elements and JSON like the other opaque handles. */
  | { kind: "secureCtx" }
  /** A node:crypto Hash or Hmac handle (scr_lib.c): heap, refcounted,
   * MUTABLE until digest(), then permanently finalized. The two TypeScript
   * surfaces share one runtime representation but stay distinct IR kinds so
   * Hash.copy() cannot accidentally appear on Hmac values. The incremental
   * digest state owns no script values and cannot participate in a cycle. */
  | { kind: "cryptoHash" }
  | { kind: "cryptoHmac" }
  /** Heap, refcounted closure. `rest` marks a variadic function value.
   * `restAbi: "typed"` spells one trailing typed array in `params`; static
   * call sites pack their surplus arguments into it before `callValue`.
   * An absent `restAbi` is the checked-dynamic
   * JS form: `params` stays the declared non-rest list and the lifted
   * function has one hidden trailing ScrDyn array filled by its boxed call
   * thunk. `argumentsAll` keeps that hidden ABI but fills it with every
   * actual argument, including named positions, and adds it after a typed
   * rest array when the function declares both (`funcHiddenParamCount`).
   * The backends therefore still see one fixed native closure ABI;
   * only the frontend's call completion observes variadic source arity.
   * `argumentsPresence` says of an `argumentsAll` function that it reads the
   * hidden array only to ask whether an argument was passed at all, and reads
   * the arguments' values through `params` alone (the primitive constructors:
   * `String()` is "" where `String(undefined)` is "undefined"). A caller
   * that passes its first argument is, to such a function, any caller that
   * passes more; no other variadic function gives that guarantee, which is
   * what lets one serve a slot with a fixed parameter list
   * (function-adapters.ts, exactVariadicSlot). */
  | {
      kind: "func";
      params: IrType[];
      ret: IrType;
      rest?: true;
      restAbi?: "typed";
      argumentsAll?: true;
      argumentsPresence?: true;
    }
  | { kind: "object"; className: string } // heap, refcounted class instance
  /** The class STATIC side as a value — `typeof C`, the type of the class
   * name itself and of `new (…) => T` constructor-typed slots. Runtime
   * representation is ScrClassObj: an immortal top-level template or a fresh
   * function-local object owning captured binding boxes. Identity is one
   * pointer comparison; local instances retain their constructor object.
   * Values of `classval:C` are C's class object or a STRICT DESCENDANT's —
   * the object kind's nominal, upcast-only story — and every legal flow
   * preserves the constructor ABI (upcast requires the descendant's
   * completed ctor signature to equal C's), which is what makes `newValue`
   * completion against C's one signature sound. Allowed in locals,
   * globals, params, returns, class/record fields, capture boxes, array
   * elements, Map VALUES, and union arms; fenced out of Map keys, Set
   * elements, JSON, and ToString. Unknown slots retain
   * class identity and allow an exact typed constructor round trip. */
  | { kind: "classval"; className: string }
  /** An ECMAScript module namespace object for one statically-known module.
   * `moduleId` is a canonical compiled source-file or builtin identity.
   * Runtime representation is an interned immortal string token: identity
   * is pointer identity, while member reads resolve to live module globals
   * or builtin lowering tables rather than snapshotting export values. */
  | { kind: "moduleNs"; moduleId: string }
  /** Structural record shape (object literal / interface / type alias over
   * data properties). `shapeId` indexes IrModule.records; the frontend
   * interns shapes structurally, so equal shapeId ⇔ equal shape and
   * typeEquals may compare ids alone. Heap, refcounted, monomorphic. */
  | { kind: "record"; shapeId: string }
  /** Tagged union (`A | B`). `unionId` indexes IrModule.unions; the frontend
   * interns unions structurally (canonical identity = the sorted arm list),
   * so equal unionId ⇔ equal arm set and typeEquals may compare ids alone.
   * Values are heap, refcounted, IMMUTABLE tagged boxes: a runtime tag (the
   * arm's index in the canonical order) plus one payload slot. */
  | { kind: "union"; unionId: string }
  /** A dynamic value — the type of `unknown` (JSON.parse results and
   * unknown-typed locals/params/returns). Runtime representation is a
   * refcounted JSON dyn tree (ScrDyn). Deliberately NARROW: a dyn value can
   * be stored in locals/globals, passed as a param/call arg, returned,
   * validated with a checked cast (`dynCheck`), CALLED (`dynCall` — the
   * dyn's function kind, boxed closures with per-call argument checks),
   * and captured by closures (an untraced obj-box: cycles through dyn are
   * never collected, SEMANTICS.md); it can NOT ride record/class fields,
   * array elements, union arms, or the exception cell, and every other
   * operation on it (property access, arithmetic, truthiness, `===`,
   * console.log, ...) is frontend-rejected with a "validate with 'as
   * <type>' first" hint — or, in JavaScript sources, met with per-site
   * checked lowerings (SEMANTICS.md 115-117). */
  | { kind: "dyn" }
  /** A dynamic-tier value (two-tier design §5.1, stage S3): one 64-bit
   * NaN-boxed word. Numbers, booleans, undefined and null are immediates
   * (no allocation); strings and BigInts are the static tier's own objects
   * under a pointer tag; every other value is a `dyn` cell under the cell
   * tag. Only dynamic-tier functions operate on it (ir/tiers.ts, I1), and
   * only through the `js.*` builtins, locals and moves: the jsval pass
   * (ir/jsval.ts) introduces it after lowering, never the frontend. Static
   * functions see it only as the operand or result of a boundary
   * conversion. Refcounted: retain/release skip immediates. 32-bit targets
   * represent it as a boxed `dyn` cell. */
  | { kind: "jsval" }
  /** A catch binding or its closure capture (never parameters, returns,
   * fields, arms or elements). The one global form is a module's recorded
   * evaluation error, written only from that module's catch binding and
   * read only by `rethrow`.
   * Runtime representation is a refcounted snapshot box (ScrCaught) holding
   * the taken exception: a kind tag plus the payload. Even NARROWER than
   * dyn: the only expressions a caught value may appear in are `caughtTest`
   * (kind/instanceof tests), `caughtNarrow` and `caughtCheck` (extraction
   * under a proven test or an assertion, verified at run time),
   * `caughtToDyn` (the checked-dynamic value every other read of the
   * binding takes), `toString`, and the `rethrow` statement. */
  | { kind: "caught" }
  | { kind: "promise"; inner: IrType } // heap, refcounted, settled-once
  /** A sync generator object (`function*`'s result — scr_async.c's ScrGen):
   * heap, refcounted, MUTABLE — a paused fiber plus the typed value
   * channels. `yieldT` is what `yield e` sends OUT (never yields → the
   * frontend picks the channel off the declared/inferred Generator type;
   * a generator that never yields still carries the type's slot), `retT`
   * what `return v` completes with (VOID when the type carries no return
   * value — the done result's value is then the undefined arm), `nextT`
   * what `.next(v)` sends IN (the yield expression's result type). Lean
   * allocation, NO cycle header: a suspended fiber's stack is untraceable
   * by construction, so a generator captured into a cycle its own locals
   * hold is a documented leak (the abandoned-fiber audit note covers
   * generators still suspended at exit). Fenced out of union arms (no
   * narrowing test — the map/set rule), map keys/values, set elements,
   * array elements, and JSON. */
  | { kind: "generator"; async?: true; yieldT: IrType; retT: IrType; nextT: IrType }
  /** The `undefined` unit type — a payload-less arm kind. Representable
   * ONLY as a union arm (`string | undefined`) or as the type of a
   * `unitLit` on its way into a `unionWrap`; it can never stand alone in
   * locals, globals, record/class fields, array elements, params, or
   * returns (the frontend maps standalone `undefined` to void in return
   * position and rejects it in value position — see mapType). A union
   * instance holding a unit arm carries the tag and NO payload; backends
   * may intern ONE immortal instance per (union, tag). */
  | { kind: "undefinedT" }
  /** The `null` unit type — same fences and representation as undefinedT.
   * Unlike undefinedT it is JSON-representable: JSON `null` matches a
   * nullT arm in dynCheck, and a null-armed union stringifies as `null`. */
  | { kind: "nullT" }
  | { kind: "void" }; // return position only

const POINTER_HANDLE_KINDS = [
  "stats",
  "bigintStats",
  "fileHandle",
  "dir",
  "mkdtempResult",
  "spawnRes",
  "child",
  "netServer",
  "netSocket",
  "http2Session",
  "http2Stream",
  "dgramSocket",
  "testCtx",
  "httpReq",
  "httpRes",
  "httpClientReq",
  "secureCtx",
  "cryptoHash",
  "cryptoHmac",
  "fsWatcher",
  "watchEvents",
  "statWatcher",
  "childStream",
  "childWriter",
] as const satisfies readonly IrType["kind"][];

interface IrKindSet<K extends IrType["kind"]> extends ReadonlySet<IrType["kind"]> {
  has(kind: IrType["kind"]): kind is K;
}

function irKindSet<const K extends readonly IrType["kind"][]>(kinds: K): IrKindSet<K[number]> {
  return new Set<IrType["kind"]>(kinds) as unknown as IrKindSet<K[number]>;
}

/** The opaque runtime handle kinds. procStream is the one scalar handle;
 * every other handle has pointer representation. */
const HANDLE_KIND_LIST = [...POINTER_HANDLE_KINDS, "procStream"] as const;
export type HandleKind = (typeof HANDLE_KIND_LIST)[number];
type HandleType = Extract<IrType, { kind: HandleKind }>;
export const HANDLE_KINDS = irKindSet(HANDLE_KIND_LIST);

/** The IR kinds represented as pointers in native code. */
const POINTER_KIND_LIST = [
  "string",
  "bigint",
  "array",
  "map",
  "set",
  "regex",
  "bytes",
  "url",
  "searchParams",
  "symbol",
  "date",
  ...POINTER_HANDLE_KINDS,
  "func",
  "object",
  "classval",
  "moduleNs",
  "record",
  "union",
  "dyn",
  "jsval",
  "caught",
  "promise",
  "generator",
] as const;
export type PointerKind = (typeof POINTER_KIND_LIST)[number];
export const POINTER_KINDS = irKindSet(POINTER_KIND_LIST);

/** Runtime RC symbol stem for each IR type kind. An empty stem means the
 * kind is scalar/unit or uses an emitted per-shape helper (object/record).
 * Keeping this exhaustive makes a new runtime handle kind a compile error
 * until its one retain/release family is named here. */
export const RUNTIME_RC_STEMS: Record<IrType["kind"], string> = {
  f64: "",
  i64: "",
  u64: "",
  bigint: "scr_bigint",
  date: "scr_date",
  string: "scr_str",
  bool: "",
  array: "scr_arr",
  map: "scr_map",
  set: "scr_map",
  regex: "scr_regex",
  bytes: "scr_bytes",
  url: "scr_url",
  searchParams: "scr_sp",
  symbol: "scr_sym",
  stats: "scr_stats",
  bigintStats: "scr_stats",
  fileHandle: "scr_file_handle",
  dir: "scr_dir",
  mkdtempResult: "scr_mkdtemp_result",
  spawnRes: "scr_spawn_res",
  child: "scr_child",
  netServer: "scr_net_server",
  netSocket: "scr_net_sock",
  http2Session: "scr_http2_session",
  http2Stream: "scr_http2_stream",
  dgramSocket: "scr_dgram",
  testCtx: "scr_testctx",
  httpReq: "scr_http_req",
  httpRes: "scr_http_res",
  httpClientReq: "scr_http_client",
  childStream: "scr_child_stream",
  childWriter: "scr_child_writer",
  procStream: "",
  fsWatcher: "scr_watcher",
  watchEvents: "scr_watch_events",
  statWatcher: "scr_stat_watcher",
  secureCtx: "scr_secure_ctx",
  cryptoHash: "scr_crypto_hash",
  cryptoHmac: "scr_crypto_hash",
  func: "scr_closure",
  object: "",
  classval: "scr_classobj",
  moduleNs: "scr_str",
  record: "",
  union: "scr_union",
  dyn: "scr_dyn",
  jsval: "scr_js",
  caught: "scr_caught",
  promise: "scr_promise",
  generator: "scr_gen",
  undefinedT: "",
  nullT: "",
  void: "",
};

/** The runtime-provided RC family for a type, or null when the backend must
 * use an emitted class/record helper (or the type is not refcounted). */
export function runtimeRcStem(t: IrType): string | null {
  if (t.kind === "object") {
    if (RUNTIME_ERROR_CLASSES.has(t.className)) return "scr_error";
    if (t.className === RUNTIME_EMITTER_CLASS) return "scr_emitter";
    if (RUNTIME_STREAM_CLASSES.has(t.className)) return "scr_stream";
    if (t.className === RUNTIME_EVENT_TARGET_CLASS) return "scr_event_target_obj";
    if (t.className === RUNTIME_EVENT_CLASS) return "scr_event_obj";
    return null;
  }
  const stem = RUNTIME_RC_STEMS[t.kind];
  return stem === "" ? null : stem;
}

/** The ref kinds whose values are JS OBJECTS for truthiness: always true
 * ([] and {} included) — toBool accepts them (the operand still evaluates;
 * the test is constant), and per-union truthiness helpers answer their
 * arms with `true`. */
export const REF_TRUTHY_KINDS: ReadonlySet<string> = new Set([
  // symbol is not a JS object, but every symbol is truthy — the same
  // constant-true answer.
  "symbol",
  "date",
  "array",
  "map",
  "set",
  "regex",
  "url",
  "searchParams",
  "stats",
  "bigintStats",
  "fileHandle",
  "dir",
  "mkdtempResult",
  "spawnRes",
  "child",
  "netServer",
  "netSocket",
  "http2Session",
  "http2Stream",
  "dgramSocket",
  "testCtx",
  "httpReq",
  "httpRes",
  "httpClientReq",
  "secureCtx",
  "cryptoHash",
  "cryptoHmac",
  "fsWatcher",
  "watchEvents",
  "statWatcher",
  "childStream",
  "childWriter",
  "procStream",
  "bytes",
  "func",
  "object",
  "record",
  "promise",
  // A generator object is a JS object: always truthy.
  "generator",
  // A class object is a JS object (constructors are functions): always truthy.
  "classval",
  // A module namespace object is always truthy.
  "moduleNs",
]);

export const F64: IrType = { kind: "f64" };
export const I64: IrType = { kind: "i64" };
export const U64: IrType = { kind: "u64" };
export const BIGINT_T: IrType = { kind: "bigint" };

/** True for the native fixed-width integer kinds a non-TypeScript frontend
 * produces. Every TypeScript-driven pass (f64 speculation, int32 slots,
 * dynamic conversion, JSON, console formatting) must treat these as
 * foreign scalars and leave them alone. */
export function isNativeIntType(t: IrType): t is { kind: "i64" | "u64" } {
  return t.kind === "i64" || t.kind === "u64";
}

export const DATE_T: IrType = { kind: "date" };
export const BYTES_U8: IrType = { kind: "bytes", elem: "u8" };
export const STRING: IrType = { kind: "string" };
export const BOOL: IrType = { kind: "bool" };
export const REGEX: IrType = { kind: "regex" };
export const URL_T: IrType = { kind: "url" };
export const SEARCH_PARAMS_T: IrType = { kind: "searchParams" };
export const SYMBOL_T: IrType = { kind: "symbol" };
export const STATS_T: IrType = { kind: "stats" };
export const BIGINT_STATS_T: IrType = { kind: "bigintStats" };
export const FILEHANDLE_T: IrType = { kind: "fileHandle" };
export const DIR_T: IrType = { kind: "dir" };
export const MKDTEMPRESULT_T: IrType = { kind: "mkdtempResult" };
export const SPAWNRES_T: IrType = { kind: "spawnRes" };
export const CHILD_T: IrType = { kind: "child" };
export const NETSERVER_T: IrType = { kind: "netServer" };
export const NETSOCKET_T: IrType = { kind: "netSocket" };
export const HTTP2SESSION_T: IrType = { kind: "http2Session" };
export const HTTP2STREAM_T: IrType = { kind: "http2Stream" };
export const DGRAMSOCK_T: IrType = { kind: "dgramSocket" };
export const TESTCTX_T: IrType = { kind: "testCtx" };
export const HTTPREQ_T: IrType = { kind: "httpReq" };
export const HTTPRES_T: IrType = { kind: "httpRes" };
export const HTTPCLIENTREQ_T: IrType = { kind: "httpClientReq" };
export const SECURECTX_T: IrType = { kind: "secureCtx" };
export const CRYPTOHASH_T: IrType = { kind: "cryptoHash" };
export const CRYPTOHMAC_T: IrType = { kind: "cryptoHmac" };
export const FSWATCHER_T: IrType = { kind: "fsWatcher" };
export const WATCHEVENTS_T: IrType = { kind: "watchEvents" };
export const STATWATCHER_T: IrType = { kind: "statWatcher" };
export const CHILDSTREAM_T: IrType = { kind: "childStream" };
export const CHILDWRITER_T: IrType = { kind: "childWriter" };
export const PROCSTREAM_T: IrType = { kind: "procStream" };
export const VOID: IrType = { kind: "void" };
export const DYN: IrType = { kind: "dyn" };
/** The `foreign` type (scope-B NI-4): a value owned by a Node island,
 * typed by the island package's declarations. Objects stay in V8 and cross
 * as handles (identity is the V8 object's); member operations compile from
 * the declarations into `nodeIsland.*` bridge calls. NI-4 represents it
 * exactly as `dyn` (a handle box with the island tag, primitives as plain
 * dyn values), so foreign -> any is the identity and the generic dyn paths
 * (equality, inspection, any slots) apply unchanged. */
export const FOREIGN: IrType = DYN;
export const JSVAL: IrType = { kind: "jsval" };
export const CAUGHT: IrType = { kind: "caught" };
export const UNDEFINED_T: IrType = { kind: "undefinedT" };
export const NULL_T: IrType = { kind: "nullT" };

/** True for the payload-less unit kinds (`undefined`/`null`). Unit values
 * exist only inside unions: a unit-armed union instance is tag-only, so
 * wrapping allocates no payload, narrowing to a unit arm produces no value
 * (the frontend never emits it), and releasing has nothing to release. */
export function isUnitType(t: IrType): boolean {
  return t.kind === "undefinedT" || t.kind === "nullT";
}

/** Element kinds with a real ScrArr storage/RC representation.
 * Array-producing lowerings can learn their result element from
 * a callback rather than through mapType's ordinary T[] gate, so they must
 * share this predicate instead of reconstructing an array around an
 * otherwise-valid standalone type (Date, opaque handles, ...). */
export function isSupportedArrayElem(t: IrType): boolean {
  switch (t.kind) {
    // Native collection seeds and drains retain checked values in a
    // temporary vector. User-facing unknown[] still maps to a dyn array.
    case "dyn":
    case "f64":
    case "i64":
    case "u64":
    case "bigint":
    case "bool":
    case "string":
    case "array":
    case "map":
    case "set":
    case "bytes":
    case "record":
    case "object":
    case "union":
    case "func":
    case "promise":
    case "regex":
    case "date":
    case "child":
    case "netServer":
    // fs.Stats snapshots (`await Promise.all(paths.map(stat))`): immutable
    // refcounted handles with their own retain/release adapters.
    case "stats":
    case "bigintStats":
    case "symbol":
    case "classval":
    case "moduleNs":
      return true;
    default:
      return false;
  }
}

export function arrayOf(elem: IrType): IrType {
  return { kind: "array", elem };
}

export function bytesOf(elem: IrBytesElem): IrType {
  return { kind: "bytes", elem };
}

export function mapOf(key: IrType, value: IrType): IrType {
  return { kind: "map", key, value };
}

export function setOf(elem: IrType): IrType {
  return { kind: "set", elem };
}

/** Values whose native reference represents JavaScript identity. Records,
 * classes and arrays can point back at their collection, so constructors
 * must carry key tracing as well as retain/release adapters. */
export function isIdentityCollectionKey(t: IrType): boolean {
  return (
    t.kind === "record" ||
    t.kind === "object" ||
    t.kind === "array" ||
    t.kind === "netServer" ||
    t.kind === "symbol" ||
    // A function value is one closure for its whole life (top-level
    // functions intern one immortal closure, inner closures allocate once
    // per evaluation), so pointer identity is JS function identity.
    // Closures are cycle-headered and traced like records.
    t.kind === "func" ||
    // A promise is one object for its whole life, so pointer identity is
    // JS promise identity; the runtime's scr_promise_{retain,release,trace}_v
    // adapters already serve Map values and boxed captures.
    t.kind === "promise" ||
    t.kind === "date" ||
    // A Map, a Set and a typed array are one object each for their whole
    // life, so pointer identity is JS identity here too (JavaScript compares
    // every object key by identity). Their runtime families already carry
    // the ref-slot adapters this table needs: scr_map_retain/release/trace_v
    // serve Maps and Sets, and a typed array is a leaf
    // (scr_bytes_retain/release_v, no trace).
    t.kind === "map" ||
    t.kind === "set" ||
    t.kind === "bytes" ||
    // A spawned child handle is one object for its whole life (a Set of
    // live children, a Map keyed by child): pointer identity is JS
    // identity, and the runtime's scr_child_retain/release_v adapters
    // serve the ref slot. The child drops its listener closures at its
    // terminal event, so a held child cannot cycle through the
    // collection for longer than the child lives (the same stance as a
    // Map value).
    t.kind === "child" ||
    // The net Socket and http ClientRequest handles are one object each
    // for their whole life (a pool's Set of sockets/requests): pointer
    // identity is JS identity, and scr_net_sock_retain/release_v and
    // scr_http_client_retain/release_v serve the ref slot. Each handle
    // drops its listener closures at its terminal event (Socket close,
    // ClientRequest settle), so a held handle cannot cycle through the
    // collection past that event — the child stance.
    t.kind === "netSocket" ||
    t.kind === "httpClientReq"
  );
}

/** Primitive keys compare by value and reference keys by identity. Union
 * wrappers carry either domain without becoming observable key identities;
 * null and undefined are distinct tag-only keys inside a union. */
export function isPrimitiveCollectionKey(t: IrType, unionArms?: IrType[]): boolean {
  if (t.kind === "union")
    return !!unionArms?.length && unionArms.every((arm) => isPrimitiveCollectionKey(arm));
  return (
    t.kind === "f64" ||
    t.kind === "string" ||
    t.kind === "bigint" ||
    t.kind === "bool" ||
    t.kind === "symbol" ||
    isUnitType(t)
  );
}

export function isSupportedMapKey(t: IrType, unionArms?: IrType[]): boolean {
  return (
    isCollectionValueKey(t) ||
    t.kind === "dyn" ||
    (t.kind === "union" &&
      unionArms !== undefined &&
      unionArms.length > 0 &&
      unionArms.every((arm) => isCollectionValueKey(arm) || isUnitType(arm)))
  );
}

function isCollectionValueKey(t: IrType): boolean {
  return (
    t.kind === "f64" ||
    t.kind === "string" ||
    t.kind === "bigint" ||
    t.kind === "bool" ||
    isIdentityCollectionKey(t)
  );
}

/** The element type of an ITERABLE union (`Iterable<T>`,
 * iterableUnionType): its one generator arm — a synchronous generator over
 * T that returns nothing and takes no `.next()` values — beside source arms
 * (T[], Set<T>, a Map of [K, V] entries, a string), and the undefined and
 * null arms of an optional Iterable. A generator arm is legal only in such
 * a union. Null for every other union. */
export function iterableArmsElem(arms: readonly IrType[]): IrType | null {
  let elem: IrType | null = null;
  for (const arm of arms) {
    if (arm.kind !== "generator") continue;
    if (elem !== null || arm.async || arm.retT.kind !== "void" || arm.nextT.kind !== "undefinedT")
      return null;
    elem = arm.yieldT;
  }
  if (elem === null) return null;
  for (const arm of arms) {
    if (arm.kind === "generator" || arm.kind === "undefinedT" || arm.kind === "nullT") continue;
    if (arm.kind === "array" || arm.kind === "set") {
      if (!typeEquals(arm.elem, elem)) return null;
    } else if (arm.kind === "string") {
      if (elem.kind !== "string") return null;
    } else if (arm.kind !== "map") return null;
  }
  return elem;
}

/** Set elements and Map keys share storage, equality and ownership rules. */
export function isSupportedSetElem(t: IrType, unionArms?: IrType[]): boolean {
  return isSupportedMapKey(t, unionArms);
}

/** The Map VALUE fence: scalars, supported native references, closures
 * and checked values.
 * Record/object/union values can point back at the map holding them, which
 * is exactly why ref-valued maps are cycle-capable (see the backend's
 * cycle analysis and docs/memory.md). Shared frontend/validator. */
export function isSupportedMapValue(t: IrType): boolean {
  switch (t.kind) {
    case "bytes":
    case "dyn":
    case "f64":
    case "bigint":
    case "string":
    case "bool":
    case "record":
    case "object":
    case "union":
    case "array":
    // Nested collections use the existing ref slot and scr_map adapters.
    // Their key/value tracing participates in the cycle-analysis fixpoint.
    case "map":
    case "set":
      return true;
    // A spawned child handle (Map<string, ChildProcess> — the mdns
    // publisher registry): an ordinary refcounted pointer value (the
    // scr_child_retain/release adapters), stored and read like any ref.
    // It holds closures only until its terminal event fires (then drops
    // them), so a child in a map cannot cycle through the map; the RC
    // adapters handle its lifetime.
    case "child":
      return true;
    // A SecureContext handle (Map<string, tls.SecureContext> — the SNI
    // callback's per-hostname cache): immutable, holds no references —
    // the same ordinary refcounted pointer story as child, without even
    // the pre-settle closures.
    case "secureCtx":
      return true;
    // An fs.watch handle (Map<string, FSWatcher> — the watcher registry):
    // an ordinary refcounted pointer value (scr_watcher_retain/release_v),
    // like child. Its listeners hold closures until the watcher closes, so
    // a listener that captures the map is a cycle the collector cannot
    // trace through this handle; the watcher keeps its listeners and the
    // process alive until close() clears both, which is the same lifetime
    // Node's FSWatcher owns.
    case "fsWatcher":
      return true;
    // A Date object: immutable, holds no references.
    case "date":
      return true;
    // A promise (Map<string, Promise<SecureContext>> — the SNI callback's
    // in-flight dedupe map): refcounted, with trace/cycle support already
    // in place (scr_promise_trace_v — the race machinery's refcounting).
    // It holds reaction closures only until it settles (settled promises
    // drop them), so the child rule's temporary-cycle story applies: a
    // pending promise whose callbacks capture the map is a cycle only
    // until settlement, and the collector handles the never-settling case.
    case "promise":
      return true;
    // A class object (Map<string, typeof Shape> — the registry/factory
    // idiom): an immortal static behind no-op RC adapters — it holds no
    // references at all, so no trace, no cycles, ever.
    case "classval":
      return true;
    // A regex (Map<string, RegExp> — the per-EOL pattern table): the
    // array-element story (scr_regex retain/release adapters, no trace —
    // a regex holds no references), map form.
    case "regex":
      return true;
    // A closure (Map<string, (x: T) => U> — the factory/handler registry):
    // the index-signature overflow story (scr_closure adapters; closures
    // are cycle-headered and traced, so a handler capturing its own
    // registry collects).
    case "func":
      return true;
    default:
      return false;
  }
}

/** The INDEX-SIGNATURE value fence (`{ [k: string]: V }` shapes): the map
 * VALUE kinds — the overflow portion IS a string-keyed map — plus dyn
 * (`unknown`, an unknown-valued pricing-table shape: overflow reads surface ordinary
 * dyn values validated by the usual checked casts) and callable values:
 *   func — `Record<string, () => void>`, the command-registry pattern
 *          (scr_closure adapters; closures are cycle-headered and traced,
 *          so a handler capturing its own registry collects)
 * Nested index-signature RECORDS ride the record kind like any other.
 * Shared frontend (mapType) / validator. */
export function isSupportedIndexValue(t: IrType): boolean {
  return t.kind === "dyn" || isSupportedMapValue(t);
}

export function funcOf(params: IrType[], ret: IrType): IrType {
  return { kind: "func", params, ret };
}

/** The type of a primitive constructor read as a value (`String`, `Number`,
 * `Boolean`, `BigInt`): a function of one declared parameter (its `length`
 * is 1) that also sees every argument its caller actually passed, as the
 * builtin does (`String()` is "", `String(undefined)` is "undefined"). One
 * type per result, so the constructors are distinct arms of a union that
 * holds several. */
export function primitiveConstructorType(ret: IrType): IrType & { kind: "func" } {
  return {
    kind: "func",
    params: [DYN],
    ret,
    rest: true,
    argumentsAll: true,
    argumentsPresence: true,
  };
}

/** Maps and sets use tagged union storage and retain their native identity.
 * Joined unions (inferred joins of member reads and array elements) keep
 * promises nullable-only; declared maybe-promise unions are admitted by
 * maybePromiseUnionArmsOk. */
export function unionContainerArmsOk(arms: IrType[]): boolean {
  return arms.every(
    (a, i) => a.kind !== "promise" || arms.every((b, j) => j === i || isUnitType(b)),
  );
}

/** The MAYBE-PROMISE union (`T | Promise<T>`, `Promise<R | void> | R |
 * void`): at most one promise arm, beside unit or data arms. The union tag
 * is the `instanceof Promise` test, and `await` / async `return` branch on
 * it (the promise arm awaits or adopts, the other arms take the
 * non-thenable path). Data arms must not be thenable; the type mapper
 * checks that against the checker types before minting such a union. */
export function maybePromiseUnionArmsOk(arms: IrType[]): boolean {
  return arms.filter((a) => a.kind === "promise").length <= 1;
}

/** Canonical, injective text form of an IrType — the building block of
 * shape/union identity keys, generic-function instantiation keys, and the
 * backend's per-type helper interning (jsonStringify/dynCheck walkers).
 * Nested records/unions are represented by their (already interned, already
 * canonical) shapeId/unionId, so keys stay finite and comparable. Lives in
 * the IR (not the frontend) because both ends need it. */
/** Value kinds a record view's source may hold without the pair being
 * refused: a value of any other kind can reference an arbitrary object (a
 * function, a class instance, an untyped value, a promise or a handle), so
 * the record that holds it counts as holding every record type
 * (backend/llvm/record-views.ts, the frontend's view eligibility in
 * frontend/lowering/width-copies.ts). */
export const RECORD_VIEW_LEAF_KINDS: ReadonlySet<IrType["kind"]> = new Set<IrType["kind"]>([
  "f64",
  "bool",
  "string",
  "bigint",
  "date",
  "regex",
  "bytes",
  "symbol",
  "url",
  "searchParams",
  "stats",
  "bigintStats",
  "undefinedT",
  "nullT",
  "void",
]);

export function typeKey(t: IrType): string {
  if (HANDLE_KINDS.has(t.kind)) return t.kind;
  switch (t.kind) {
    case "f64":
    case "i64":
    case "u64":
    case "bigint":
    case "date":
    case "string":
    case "bool":
    case "regex":
    case "url":
    case "searchParams":
    case "symbol":
    case "dyn":
    case "jsval":
    case "caught":
    case "void":
      return t.kind;
    case "undefinedT":
      return "undefined";
    case "nullT":
      return "null";
    case "array":
      return `array<${typeKey(t.elem)}>`;
    case "bytes":
      return `bytes<${t.elem}>`;
    case "map":
      return `map<${typeKey(t.key)},${typeKey(t.value)}>`;
    case "set":
      return `set<${typeKey(t.elem)}>`;
    case "func": {
      const slots = t.params.map(typeKey);
      if (t.rest === true) {
        slots.push(
          t.restAbi === "typed"
            ? "...typed[]"
            : t.argumentsPresence
              ? "presence[]"
              : t.argumentsAll
                ? "arguments[]"
                : "...dyn[]",
        );
        // A typed rest array is one of `params`, so the actual-argument
        // array an `argumentsAll` value receives follows it
        // (funcHiddenParamCount); the key names both.
        if (t.restAbi === "typed" && t.argumentsAll === true) slots.push("arguments[]");
      }
      return `func(${slots.join(",")})=>${typeKey(t.ret)}`;
    }
    case "object":
      return `object:${t.className}`;
    case "classval":
      return `classval:${t.className}`;
    case "moduleNs":
      return `moduleNs:${t.moduleId}`;
    case "record":
      return `record:${t.shapeId}`;
    case "union":
      return `union:${t.unionId}`;
    case "promise":
      return `promise<${typeKey(t.inner)}>`;
    case "generator":
      return `${t.async ? "async-generator" : "generator"}<${typeKey(t.yieldT)},${typeKey(t.retT)},${typeKey(t.nextT)}>`;
    default: {
      const _exhaustive: never = t as Exclude<typeof t, HandleType>;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** Sorts arms into `typeKey` order, building each key once.
 *
 * The inline form this replaces, `arms.sort((a, b) => (typeKey(a) <
 * typeKey(b) ? -1 : 1))`, builds two keys for every comparison — 2·n·log n
 * key strings per sort, and a key walks its whole type. This form builds n
 * keys and compares them from a map. The comparator answers the same way for
 * every pair (a pure function of the two arms), so the sort visits the same
 * comparisons and leaves the arms in the same order; a sort compacts the
 * array in place, and so does this. */
export function sortArms(arms: IrType[]): IrType[] {
  if (arms.length < 2) return arms;
  const keys = new Map<IrType, string>();
  for (const arm of arms) if (!keys.has(arm)) keys.set(arm, typeKey(arm));
  return arms.sort((a, b) => (keys.get(a)! < keys.get(b)! ? -1 : 1));
}

/** `sortArms` for the total-order form `< -1 : > 1 : 0`, which leaves arms
 * with equal keys in their input order instead of reversing them. */
export function sortArmsTotal(arms: IrType[]): IrType[] {
  if (arms.length < 2) return arms;
  const keys = new Map<IrType, string>();
  for (const arm of arms) if (!keys.has(arm)) keys.set(arm, typeKey(arm));
  return arms.sort((a, b) => {
    const left = keys.get(a)!;
    const right = keys.get(b)!;
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/** The type a CALL SITE (or function value) receives from a module
 * function: an async body's returnType is the promise's INNER type, so
 * calls and closures over it see Promise<T>; a generator body's is the
 * TReturn channel, so call sites see the generator type. The one place
 * the body/call-site split is spelled out, for the validator and lowering. */
export function callSiteReturnType(fn: IrFunction): IrType {
  if (fn.async && fn.generator !== undefined) {
    return {
      kind: "generator",
      async: true,
      yieldT: fn.generator.yieldT,
      retT: fn.returnType,
      nextT: fn.generator.nextT,
    };
  }
  if (fn.async) return { kind: "promise", inner: fn.returnType };
  if (fn.generator !== undefined) {
    return {
      kind: "generator",
      yieldT: fn.generator.yieldT,
      retT: fn.returnType,
      nextT: fn.generator.nextT,
    };
  }
  return fn.returnType;
}

export function typeEquals(a: IrType, b: IrType): boolean {
  // Dispatch once: a chain of negative narrowing checks repeatedly retags
  // the remaining variants when this comparator runs in the native compiler.
  switch (a.kind) {
    case "array":
      return b.kind === "array" && typeEquals(a.elem, b.elem);
    case "bytes":
      return b.kind === "bytes" && a.elem === b.elem;
    case "map":
      return b.kind === "map" && typeEquals(a.key, b.key) && typeEquals(a.value, b.value);
    case "set":
      return b.kind === "set" && typeEquals(a.elem, b.elem);
    case "func":
      return (
        b.kind === "func" &&
        a.params.length === b.params.length &&
        (a.rest === true) === (b.rest === true) &&
        a.restAbi === b.restAbi &&
        a.argumentsAll === b.argumentsAll &&
        a.argumentsPresence === b.argumentsPresence &&
        a.params.every((p, i) => typeEquals(p, b.params[i]!)) &&
        typeEquals(a.ret, b.ret)
      );
    case "object":
      return b.kind === "object" && a.className === b.className;
    case "classval":
      return b.kind === "classval" && a.className === b.className;
    case "moduleNs":
      return b.kind === "moduleNs" && a.moduleId === b.moduleId;
    // Shapes and unions are interned, so their ids determine equality.
    case "record":
      return b.kind === "record" && a.shapeId === b.shapeId;
    case "union":
      return b.kind === "union" && a.unionId === b.unionId;
    case "promise":
      return b.kind === "promise" && typeEquals(a.inner, b.inner);
    case "generator":
      return (
        b.kind === "generator" &&
        (a.async === true) === (b.async === true) &&
        typeEquals(a.yieldT, b.yieldT) &&
        typeEquals(a.retT, b.retT) &&
        typeEquals(a.nextT, b.nextT)
      );
    default:
      return a.kind === b.kind;
  }
}

/** True for types whose values are heap-allocated and reference-counted.
 * The single dispatch point for the backend's RC machinery: retains,
 * releases, frame/scope tracking, and NULL-initialized locals all key off
 * this — adding a refcounted kind must not grow new per-kind checks outside
 * the type-directed helpers. */
export function isRefCounted(t: IrType): boolean {
  return RUNTIME_RC_STEMS[t.kind] !== "" || t.kind === "object" || t.kind === "record";
}

/* ── module ────────────────────────────────────────────────────────────── */

/** The island module tree of a program (node-islands/modules.ts): paths
 * relative to `root`, the directory on the build machine that holds them.
 * Only the relative paths enter an executable. */
export interface IrNodeIslandModules {
  root: string;
  /** `placeholder`: a program module the islands share, shipped as
   * providedModulePlaceholder (node-islands/modules.ts), not its source.
   * `generated`: the text of a module the build wrote (node-islands/
   * generated.ts); no file at `root` holds it. */
  files: { path: string; size: number; sha256: string; placeholder?: true; generated?: string }[];
  links: { path: string; target: string }[];
  /** Where the executable finds the tree: absent when it carries the tree
   * itself, else a `$ORIGIN/` path (`--libnode=beside`). */
  location?: string;
}

export interface IrModule {
  /** Bumped on any breaking IR change; serialize.ts refuses mismatches. */
  irVersion: 17;
  sourceFile: string;
  functions: IrFunction[];
  /** Class shapes. Constructors and methods are ordinary module functions
   * named `%Class.constructor` / `%Class.method` whose first param is
   * `this`. Dispatch is static by default; single inheritance (`base`)
   * routes the calls that can actually reach an override through per-class
   * vtables (`virtualCall`) — everything else stays a direct `call`. */
  classes?: IrClassDef[];
  /** Module-level variables (file-scope `const`/`let` of every source
   * file). Stable storage for the whole program: cross-module live
   * bindings, and functions can reference them directly (no capture —
   * globals are never boxed). Initialized by assignments inside the
   * per-file `%init.<i>` functions; ids live in a distinct "%g." namespace so
   * they can never collide with function-local ids. */
  globals?: IrGlobal[];
  /** Record shapes, in first-seen (`r0`, `r1`, ...) order. Fields are in
   * CANONICAL order (sorted by name) — the shape's identity; a `recordLit`'s
   * fields stay in source order (evaluation order) independently. The
   * frontend guarantees structural dedup: no two entries share a canonical
   * field list. Backends emit one struct per shape, exactly like classes. */
  records?: IrRecordShape[];
  /** Tagged unions, in first-seen (`u0`, `u1`, ...) order. `arms` are in
   * CANONICAL order (sorted by typeKey) — the union's identity; the arm's
   * INDEX in this list is its runtime tag. The frontend guarantees
   * structural dedup and that arms are pairwise-distinct IR types, none of
   * them void/func/union (the unit kinds undefinedT/nullT ARE valid arms —
   * union membership is the only place they exist). */
  unions?: IrUnionDef[];
  /** Name of the synthetic function holding top-level statements. */
  entry: string;
  /** The program links the worker-mode runtime units: it uses `Worker` or
   * another thread API, or the web `MessageChannel`/`MessagePort` pair the
   * worker unit serves. Selecting the units does not by itself mean compiled
   * code runs on more than one thread (`workerThreads`). */
  workers?: boolean;
  /** Compiled code can run on more than one thread: the program constructs a
   * `Worker`, is a worker entry, or can obtain `worker_threads` at run time
   * (`process.getBuiltinModule`). The emitter then puts the program's own
   * mutable storage — module globals, closure globals, class objects, IC
   * sites, the FFI callback table — in thread-local storage. A program that
   * only uses `MessageChannel`, `MessagePort`, `BroadcastChannel` or the
   * other port APIs links the worker runtime units (`workers`) but never runs
   * compiled code on another thread, so it keeps ordinary storage.
   *
   * Absent on IR from before the fact existed, and then `workers === true`
   * is the answer: those programs were compiled thread-local. */
  workerThreads?: boolean;
  /** The program has declaration-typed boundary casts (decl-projection.ts):
   * closures boxed for package code return records and arrays as live
   * capsules, so a value that comes back keeps its identity. */
  declBoundary?: true;
  /** Package files compiled from shape inference's typed overlay
   * (frontend/shape-inference/overlay.ts), each with its package name: a
   * checked conversion in them checks an analysis-proven fact, so its
   * failure reports a compiler analysis bug instead of a type error. */
  inferredFactFiles?: { file: string; pkg: string }[];
  /** Origins of package-declared types checked by `dynCheck.origin`
   * (frontend/lowering/decl-origin.ts): fields separated by \x1f —
   * package, version, suggested range, selector, where it is declared,
   * declared type. */
  declOrigins?: string[];
  /** The program constructs LifetimeRegion (@scriptc/experimental): every
   * ProgramLifetime instance lives in a counted region (the region.*
   * intrinsics; backend/llvm/regions.ts). */
  lifetimeRegions?: true;
  /** Element keys (typeKey of the element type) of native arrays that can
   * hold elements outside their element type (SCR_ARR_FOREIGN), stored
   * through dynamic views; "*" for every array. Absent when none can. */
  foreignElementKeys?: string[];
  /** The narrowing conversions that link a record copy to its source
   * (record.link): a conversion from record type `from` into the narrower
   * record type `to`, whose source has properties `to` does not declare.
   * `compose(copy, source)` answers a record of type `from` with the
   * copy's values for the fields both declare and the source's for the
   * others: what the copy's reflective surfaces answer from. `pair` is
   * the nonzero number the link stores. Absent when there are none. */
  recordLinks?: IrRecordLink[];
  /** Shape ids of the record types whose `record.sourceHas` tests the
   * frontend removed, with the branches they guarded, because no function
   * of the program can give a record a kept source (frontend
   * record-sources.ts). The backend stops when it emits a conversion or a
   * library call that keeps a source for one of them. Sorted; absent when
   * no test was removed. */
  recordSourcesFolded?: string[];
  /** Classes used as ThreadSlots keys (@scriptc/experimental): the root of
   * each one's hierarchy carries a slot word (the slots.* intrinsics;
   * backend/llvm/thread-slots.ts). */
  threadSlotKeys?: string[];
  /** The types of the keys the program makes WeakMap and WeakSet entries
   * for: the static type of the key argument of every `set` and `add`, as
   * the unit the cycle analysis names it by (`object:<class>`,
   * `record:<shape id>`). `*` stands for a key that is a checked value
   * already (`object`, `unknown`), which can be any value the program
   * converts to one. An entry's value can reference any object, its own
   * key included, and the runtime ends such an entry only when it can walk
   * from the value to the key, so the backend gives these types the
   * collector header (backend/weak-keys.ts). Sorted; absent when the
   * program has no such call. */
  weakKeys?: string[];
  /** A JavaScript source may resize, grow or detach an ArrayBuffer
   * (frontend/lowering/buffers.ts `mutableBuffers`): a view's ScrBytes header
   * is no longer fixed at construction, so bytes header loads keep their
   * alias tag but lose `!invariant.load`, and typed-array loop versioning
   * (bytes-loop-versions.ts) is off for this program. Absent in every other
   * program, whose IR and LLVM are unchanged. */
  bytesHeadersMutable?: true;
  /** typeKeys of the array types whose values the program may freeze
   * (frontend frozen-records.ts): their writes test the array's frozen bit
   * (SCR_ARR_FROZEN) and throw Node's TypeError when it is set. */
  freezableArrays?: string[];
  /** Source ranges ("file\0start\0end") of untyped property writes in
   * sloppy-mode code (frontend frozen-records.ts sloppyDynamicWrites):
   * their dyn.keySet/keySetComputed calls ignore an assignment that strict
   * mode refuses with a TypeError. */
  sloppyDynWrites?: string[];
  /** Array element writes in sloppy-mode code (loc keys): a write to a
   * frozen array is ignored there, where strict code throws. */
  sloppyArrayWrites?: string[];
  /** The program freezes, seals or prevents extensions of untyped values
   * (frontend frozen-records.ts noteUntypedIntegrity). Class hierarchies
   * that can be held there carry an integrity word, which the runtime sets
   * through the commit of the instance's checked view. */
  untypedIntegrity?: true;
  /** The entry module is CommonJS under Node's classification. Node runs a
   * CommonJS main synchronously and drains process.nextTick callbacks
   * before promise jobs at the first checkpoint; an ES-module main's
   * evaluation is itself awaited, so promise jobs queued by its body run
   * first. The event loop selects the matching first checkpoint. */
  commonJsEntry?: boolean;
  /** Programs that call into Node islands (`nodeIsland.*` libCalls): the
   * libnode pack directory (absolute, or `$ORIGIN/`-relative to the
   * executable) and the exact Node version its bridge links. Set by the
   * executable build (node-islands/libnode.ts); the emitted main records
   * both before %main. */
  nodeIsland?: {
    libnode: string;
    nodeVersion: string;
    /** The modules the calls load (node-islands/modules.ts), when any call
     * loads a file. */
    modules?: IrNodeIslandModules;
  };
  /** Outbound native FFI declarations used by `ffiCall` expressions.
   * These are link-time C ABI imports, not runtime dynamic-library handles:
   * executable builds resolve their symbols from the manifest's archive
   * and system-library inputs. Absent when the build has no FFI manifest. */
  ffiImports?: IrFfiImport[];
  /** LIBRARY mode: the profile's resolved export map plus the
   * mode-provided symbol names, landed ON the IR so the backend emits the
   * external-linkage wrappers and entries from the same facts — the two
   * emissions stay conformance-identical by construction. Absent on every
   * executable build (the backends emit main() exactly as always). */
  lib?: IrLibSection;
  /** Contract types (@scriptc/types) the frontend verified against every
   * write in the program (ir/contract-check.ts). Backends may rely on them
   * unconditionally. Absent when the program writes no contract. */
  contracts?: IrContracts;
  /** Local number arrays (`function\0local`) the backend may store as
   * int32 slots, proposed by ir/int32-arrays.ts after their element-reader
   * calls were inlined; the int32 slot analysis keeps the ones whose every
   * stored element it proves an int32, and those whose stores are exact
   * integers with checked stores. Absent when there is none. */
  int32ArrayCandidates?: string[];
  /** The WebAssembly modules translated into this program (wasm/
   * translate.ts), present exactly when the program uses the WebAssembly
   * API (possibly empty). The backend appends each module's translation
   * and emits the registry the runtime looks modules up in. */
  wasmModules?: IrWasmModule[];
  /** The modules the build saw but does not translate, with the reason,
   * present with wasmModules. The backend emits them in a second table, so
   * loading one rejects with a CompileError that names the reason. */
  wasmUntranslated?: IrWasmUntranslated[];
  /** The program calls WebAssembly.Module.customSections, so translated
   * modules keep their custom sections (otherwise they carry none, and
   * debug sections cost nothing). */
  wasmCustomSections?: boolean;
  /** Element kinds (SCR_ELEM_* numbers) whose arrays the program can give a
   * prototype: those arrays are allocated with the collector header, so a
   * prototype whose closure captures the array forms a cycle the collector
   * can reclaim. Only programs that prototype an array of the kind pay. */
  prototypeOverrideArrayKinds?: number[];
}

/** A WebAssembly module whose bytes the build saw, validated within the
 * translatable feature level. */
export interface IrWasmModule {
  /** Hex SHA-256 of the bytes. */
  sha256: string;
  /** The bytes, base64. */
  bytes: string;
}

/** A WebAssembly module whose bytes the build saw but does not translate. */
export interface IrWasmUntranslated {
  /** Hex SHA-256 of the bytes. */
  sha256: string;
  /** The byte length. */
  size: number;
  /** Why the module is not translated, as a clause ("it uses simd, ..."). */
  reason: string;
}

/** Verified contract facts, keyed by IR names. */
export interface IrContracts {
  /** Int32 class field families: `${topmost declaring class}\0${field}`. */
  int32Fields?: string[];
  /** Int32 parameters: `${function}\0${localId}`. */
  int32Params?: string[];
  /** Functions whose every return is an int32. */
  int32Returns?: string[];
  /** Int32 locals (`${function}\0${localId}`, including every capture of a
   * captured binding) and module globals (`\0${globalId}`). */
  int32Locals?: string[];
  /** Number-array slots whose arrays hold only int32 elements (Int32[]):
   * every element store into any array that can reach them was proven an
   * int32, so a present element read through them is an int32 (holes and
   * missing indices still read as undefined). Keys: `l:${function}\0${localId}`
   * (locals and parameters), `g:${globalId}`, `f:${field family}`,
   * `s:${shapeId}\0${field}` (record fields) and `r:${function}` (results);
   * see int32-slots.ts int32ElementSlot. */
  int32Elements?: string[];
  /** Functions that cannot throw (NoThrow). */
  noThrow?: string[];
  /** Acyclic classes and object types, as cycle-analysis units
   * (`object:<class>`, `record:<id>`, `union:<id>`): proven unable to lie
   * on a reference cycle, so they carry no cycle header. */
  acyclic?: string[];
  /** Immutable module constants built from fresh literals: the backend
   * makes their graphs immortal once initialized, and reads through them
   * need no reference counting. */
  immortalGlobals?: string[];
  /** Root classes declared `implements ProgramLifetime`: instances of every
   * class in their hierarchies are never freed (no collector header, a
   * reference count that publication alone turns into SIZE_MAX), their
   * static reference counting is elided, and the cycle analysis treats them
   * as leaves. */
  programLifetime?: string[];
  /** Inline array fields, `${declaring class}\0${field}`: an array field of
   * a ProgramLifetime class that its constructor writes once, from one of
   * its parameters, and nothing else writes. Its elements are fixed for the
   * instance's lifetime, so the backend may keep them in the instance itself
   * (ir/inline-arrays.ts). */
  inlineArrays?: string[];
  /** Classes declared `implements SingleOwner`: the instances of one may
   * have a single owner, which backend/tree-classes.ts proves before it
   * drops their reference count and frees a subtree through its owner. A
   * class the proof rejects is a compile error (SC7010). */
  singleOwner?: string[];
}

export type IrFfiValueParamClass =
  | "f64"
  | "f32"
  | "bool"
  | "u8"
  | "i8"
  | "u16"
  | "i16"
  | "u32"
  | "i32"
  | "i64"
  | "u64"
  | "pointer"
  | "string"
  | "bytes"
  | "mutable-bytes";
export type IrFfiCallbackParamClass =
  | "f64"
  | "f32"
  | "bool"
  | "u8"
  | "i8"
  | "u16"
  | "i16"
  | "u32"
  | "i32"
  | "i64"
  | "u64"
  | "pointer"
  | "cstring"
  | "string"
  | "bytes";
export type IrFfiReturnClass =
  | "f64"
  | "f32"
  | "bool"
  | "u8"
  | "i8"
  | "u16"
  | "i16"
  | "u32"
  | "i32"
  | "i64"
  | "u64"
  | "pointer"
  | "void";

export interface IrFfiContextParam {
  /** Manifest-local id of the callback whose ScrClosure* occupies this ABI slot. */
  context: string;
}

export interface IrFfiCallbackParam {
  callback: {
    id: string;
    /** Exact callback ABI order; context entries consume no TS argument. */
    params: (IrFfiCallbackParamClass | IrFfiContextParam)[];
    returns: IrFfiReturnClass;
    lifetime: "call" | "retained";
    invoke: "script-thread" | "foreign";
  };
}

export interface IrFfiReleaseParam {
  callback: {
    /** `<binding>:<callback-id>` of the retained registration descriptor. */
    release: string;
    /** Resolved/inherited callback ABI. */
    params: (IrFfiCallbackParamClass | IrFfiContextParam)[];
    /** Resolved/inherited callback return ABI. */
    returns: IrFfiReturnClass;
  };
}

export type IrFfiParam =
  | IrFfiValueParamClass
  | IrFfiCallbackParam
  | IrFfiReleaseParam
  | IrFfiContextParam;

export function isFfiCallbackParam(param: IrFfiParam): param is IrFfiCallbackParam {
  return typeof param === "object" && "callback" in param && "id" in param.callback;
}

export function isFfiReleaseParam(param: IrFfiParam): param is IrFfiReleaseParam {
  return typeof param === "object" && "callback" in param && "release" in param.callback;
}

export function isFfiContextParam(
  param: IrFfiParam | IrFfiCallbackParam["callback"]["params"][number],
): param is IrFfiContextParam {
  return typeof param === "object" && "context" in param;
}

/** Script-side type represented by one scalar/span FFI class. */
export function ffiClassType(
  cls: IrFfiCallbackParamClass | IrFfiValueParamClass | IrFfiReturnClass,
): IrType {
  switch (cls) {
    case "i64":
    case "u64":
    case "pointer":
      return BIGINT_T;
    case "bool":
      return BOOL;
    case "cstring":
    case "string":
      return STRING;
    case "bytes":
    case "mutable-bytes":
      return BYTES_U8;
    case "void":
      return VOID;
    default:
      return F64;
  }
}

/** The ordinary TypeScript function type a native callback descriptor consumes. */
export function ffiCallbackType(
  callback: IrFfiCallbackParam["callback"] | IrFfiReleaseParam["callback"],
): IrType & { kind: "func" } {
  const params: IrType[] = [];
  for (const param of callback.params) {
    if (!isFfiContextParam(param)) params.push(ffiClassType(param));
  }
  return {
    kind: "func",
    params,
    ret: ffiClassType(callback.returns),
  };
}

/** Source parameters consume values; synthetic context ABI entries do not. */
export function ffiSourceParamTypes(params: readonly IrFfiParam[]): IrType[] {
  return params.flatMap((param): IrType[] => {
    if (isFfiContextParam(param)) return [];
    if (isFfiCallbackParam(param)) return [ffiCallbackType(param.callback)];
    if (isFfiReleaseParam(param)) return [ffiCallbackType(param.callback)];
    return [ffiClassType(param)];
  });
}

/** One outbound native FFI declaration. Format 1 contains only value
 * classes. Format 2 additionally carries exact-position callback/context
 * entries. Format 3 adds callback copy-in cstrings and spans. Format 4 adds
 * retained callbacks and resolved release entries. Outer string/bytes
 * values still expand to pointer+length pairs; callbacks, releases, and
 * contexts are each one native pointer slot. */
export interface IrFfiImport {
  /** The signature-only ambient TypeScript binding name. */
  name: string;
  /** The external C symbol. */
  symbol: string;
  /** Exact node:ffi.dlopen library name when exposed as a checked callable. */
  library?: string;
  callbackOperation?: "register" | "release";
  callbackTarget?: string;
  params: IrFfiParam[];
  returns: IrFfiReturnClass;
}

/** One export-map entry, resolved: the external ccc symbol, the IR
 * function it wraps, and the marshalling class of each parameter and the
 * return (already validated against the function's IR types — SC4003 ran
 * before this landed on the module). */
export interface IrLibExport {
  symbol: string;
  /** IR function name (entry-file top-level, so unqualified). */
  fnName: string;
  /** i64/u64 (ask 4): int64_t/uint64_t at the C edge — inbound values
   * range-check in the wrapper (`inboundIntTrap`), internal call sites
   * and returns are compile-time proven before this lands on the IR. */
  params: (
    | "f64"
    | "bool"
    | "string"
    | "cstring"
    | "bytes"
    | "u8"
    | "u32"
    | "i32"
    | "i64"
    | "u64"
  )[];
  returns: "f64" | "bool" | "string" | "cstring" | "bytes" | "void" | "i64" | "u64";
  /** Host-loop only (profile_format 3): the mapped declaration is an
   * `async function` returning `Promise<void>`. The generated wrapper calls
   * the spawn entry, releases the promise, and runs the export-return
   * checkpoint before returning to the host. */
  async?: boolean;
  /** The exact sink-message bytes this wrapper passes to the inbound-bytes
   * marshalling helper's trap — present exactly when a parameter is
   * bytes-classed. Already the assembled structured trap-teaching form
   * (library/trap-teaching.ts): 0x01, teaching text, 0x1F, SC4012, 0x1F,
   * this export's C symbol, and the profile's remediation behind one more
   * 0x1F when supplied. Assembled ONCE at export resolution so both
   * backends emit identical bytes by construction. */
  inboundBytesTrap?: string;
  /** The sibling message for the inbound INTEGER host-contract trap
   * (ask 4): present exactly when a parameter is i64/u64-classed, passed
   * to the scr_library_i64_in/u64_in helpers, which trap when the inbound
   * value cannot ride f64 exactly (|v| past 2^53−1). Same assembled
   * structured form and the same SC4012 code — one host-contract story. */
  inboundIntTrap?: string;
  /** The sibling message for a NULL cstring parameter: present exactly
   * when a parameter is cstring-classed, passed to scr_library_cstr_in.
   * Same assembled structured form and the same SC4012 code. */
  inboundCstringTrap?: string;
}

/** One runtime-trap overlay row: the profile's teaching (replaces the
 * baseline human line as field 0) and/or remediation (the optional fourth
 * field) for one runtime detected-trap code. At least one of the two is
 * present, or the row is not emitted. Text is profile-validated free of
 * the encoding's reserved bytes (SC4001). */
export interface IrLibTrapOverlay {
  code: string;
  teaching?: string;
  remediation?: string;
}

/** One resolved host-callback channel (the profile's `callbacks` entry
 * landed on the IR): compiled call sites of the channel's ambient binding
 * lower as ffiCall nodes carrying the channel name, and the backend emits
 * the same dispatch — fetch the slot's registered pointer through
 * scr_library_cb_require (which delivers `unregisteredTrap` through the
 * library funnel when the host never registered), then the typed indirect
 * call with the slot's opaque context first. */
export interface IrLibCallback {
  /** The channel name — the registration name string, the ambient
   * TypeScript binding, and the matching IrFfiImport's `name`. */
  name: string;
  /** The runtime channel slot (profile declaration order). */
  slot: number;
  params: ("f64" | "bool" | "string" | "cstring" | "bytes" | "u8" | "u32" | "i32")[];
  returns: "f64" | "bool" | "u8" | "u32" | "i32" | "i64" | "u64" | "pointer" | "void";
  /** The unregistered-call trap text (a DETECTED trap: plain bytes the
   * library funnel classifies SC4025 and assembles with the current
   * entry's symbol — unlike the SC4012 wrapper traps, the entry is only
   * known at runtime). Built once at export resolution so generated wrappers
   * emit identical constants by construction. */
  unregisteredTrap: string;
}

export interface IrLibSection {
  /** The profile's identity string (artifact header comments only). */
  profileName: string;
  /** Symbol-space hygiene: every external definition below carries it. */
  prefix: string;
  initSymbol: string;
  sinkRegisterSymbol: string;
  /** The mode-provided collect entry (cycle collector + arena reset), or
   * null when the profile declares none. */
  collectSymbol: string | null;
  /** The declared result-arena reset entry; null selects the auto-reset
   * posture (every entry prologue resets the arena). */
  resultResetSymbol: string | null;
  /** Thread-instanced state (the profile's abi.instance_per_thread): both
   * backends emit the program TU's mutable statics — module globals,
   * run-once guards, and the lazily-compiled regex literal caches — as
   * thread-local storage, matching the runtime objects compiled with
   * -DSCR_THREAD_INSTANCES: one full instance per embedder thread. */
  threadInstances: boolean;
  /** The host-callback registration symbol; present exactly when
   * `callbacks` is (the profile pairs them — SC4001 otherwise). Both
   * fields stay ABSENT on callback-free profiles so their serialized IR
   * and emitted TU stay identical. */
  callbackRegisterSymbol?: string;
  /** The resolved host-callback channels, slot-ordered. */
  callbacks?: IrLibCallback[];
  /** The opt-in host-loop pump (profile_format 3). Absent keeps every
   * async_free library's serialized IR and emitted TU identical. */
  hostLoop?: IrLibHostLoop;
  /** Declared host operations, in profile order (the runtime slot order). */
  hostOperations?: string[];
  exports: IrLibExport[];
  /** Profile-declared teaching/remediation overlays for the runtime
   * detected-trap code family (SC4013–SC4019, diagnostics registry): both
   * backends emit these as the program TU's overlay table
   * (scr_library_trap_overlays — flat code/teaching/remediation triples)
   * that the library trap funnel consults when it assembles a detected
   * trap's structured sink message. Only declared codes appear, in the
   * registry family's order, so the two emissions' data is identical by
   * construction. */
  trapOverlays: IrLibTrapOverlay[];
  /** The ask-2 identity getters (present exactly when the profile
   * declares a sidecar): pure data returns emitted with NO entry
   * prologue — exempt from the poisoned guard and every runtime touch
   * (ratified), so a host can read them before init and after a trap. */
  identity?: IrLibIdentity;
}

/** The profile_format-3 host-loop pump's profile-named entries. */
export interface IrLibHostLoop {
  initSymbol: string;
  stepSymbol: string;
  nextDeadlineSymbol: string;
  pollFdsSymbol: string;
  /** Windows wait-handle readiness; absent when the profile declares none
   * (the WASM/POSIX story needs only poll_fds). */
  waitHandlesSymbol?: string;
  shutdownSymbol: string;
  opResolveSymbol?: string;
  opRejectSymbol?: string;
  opCancelSymbol?: string;
}

/** The profile-declared identity getters' facts, landed on the IR so native
 * archive assembly emits the same constants the sidecar records (V12's
 * identity coherence is one-value-two-writes by construction). */
export interface IrLibIdentity {
  buildIdSymbol: string;
  abiVersionSymbol: string;
  /** The build_id u64 as exactly 16 lowercase hex digits (the sidecar's
   * encoding; backends parse it back to emit the integer constant). */
  buildId: string;
  abiVersion: number;
}

/** One narrowing conversion that links copies to sources (IrModule.recordLinks). */
export interface IrRecordLink {
  pair: number;
  from: string;
  to: string;
  compose: string;
}

export interface IrClassDef {
  name: string;
  /** Single-owner / unique object marker: instances drop their reference-count
   * word, skip cycle tracing, and tear down their owned subtree iteratively
   * when released. Verified by `backend/tree-classes.ts` (SC7010 on violation). */
  singleOwner?: true;
  /** Present for a class evaluated inside a function. Each evaluation owns
   * fresh identity and these shared binding boxes; instance layouts carry a
   * private class-object pointer after their source fields. */
  localCaptures?: IrParam[];
  /** Capture holding the evaluated local base constructor, if any. */
  localBaseCapture?: number;
  /** Evaluated module-scope heritage constructor for a factory-produced base. */
  baseValueGlobal?: string;
  /** The JS-observable `.name` of the class (the runtime class object's
   * name string, and what `C.name` folds to). Differs from `name` because
   * IR names are program-qualified (`%m1.C`, `%cx…` for class
   * expressions); jsName follows NamedEvaluation — the declared name, the
   * binding name for `const x = class {}`, or "" for truly anonymous
   * expressions. Absent on the runtime-provided defs (never valuable). */
  jsName?: string;
  /** JavaScript constructor arity, ending before the first default or rest parameter. */
  jsLength?: number;
  /** The class declares public static fields. util.inspect prints them
   * after the class tag; a class object reached through `unknown` does
   * not carry them unless the runtime holds its static table. */
  ownStaticFields?: true;
  /** Zero-argument native helper returning the shared prototype data object.
   * Used when materializing an instance's own-property view. */
  prototypeDataHelper?: string;
  /** Native instance to its actual prototype, including factory captures and subclasses. */
  instancePrototypeHelper?: string;
  /** Native instance to the string its inherited Symbol.toStringTag getter
   * answers, read by the runtime for an instance seen as `unknown`. */
  stringTagHelper?: string;
  /** The class's accessor-backed members, nearest declaration first: one
   * helper per name a `get` accessor at or above the class answers, which
   * an instance's checked view installs so a field behind an accessor
   * reads the value the getter answers. `member` is the accessor's IR
   * name (`get:<name>`). */
  viewAccessors?: { member: string; helper: string }[];
  /** Public JavaScript fields record their creation in the shared property
   * bag. Its descriptors preserve presence and insertion order independently
   * of native layout order; field values remain in their native slots. */
  tracksOwnFields?: boolean;
  /** Error subclasses: the field an instance's own `name` follows among its
   * own properties, or null when it precedes every field. Absent when no
   * class of the chain sets `name` during construction, and then an own
   * `name` follows every other own property. */
  errorNameAfter?: string | null;
  /** JavaScript Error subclasses with a property bag: a view committed by a
   * dynamic write keeps `name` and `message` where the bag recorded them
   * (scr_error_dyn_follow_bag). */
  errorBagOrder?: boolean;
  /** Stable symbol identities for public instance layout fields: the
   * module global holding the key, or the name of the well-known symbol
   * (`toStringTag` for `Symbol.toStringTag`). */
  symbolFields?: ({ field: string } & (
    | { globalId: string }
    | { wellKnown: string }
    | { registry: string }
  ))[];
  /** RUNTIME-PROVIDED class (the builtin Error hierarchy): the struct, RC
   * helpers, and vtable live in the runtime (ScrError / scr_error_*), so
   * backends emit no definitions for it — only the preorder-interval
   * stamping in main() (the intervals are program-dependent; see
   * RUNTIME_ERROR_CLASSES). User subclasses are ordinary emitted classes
   * whose layout prefix embeds ScrError's fields. */
  runtime?: true;
  /** A class declared `extends Array`: its instances are arrays of this
   * element type. The struct begins with the runtime's array header (the
   * reference count is the array's, field 0) and the class's fields follow
   * it; the runtime finds the class through the array's ext. */
  arrayElem?: IrType;
  /** The function (array) => dyn listing such a class's own fields
   * (ScrArrClass.fields); absent when it declares none. */
  arrayFields?: string;
  /** The function (length) => array constructing such a class for
   * ArraySpeciesCreate (ScrArrClass.species). */
  arraySpecies?: string;
  /** Base class name (single inheritance, `extends`). A class is IN A
   * HIERARCHY when it has a base or is some class's base; hierarchy classes
   * carry a vtable word after `rc` (backends), standalone classes are laid
   * out exactly as before inheritance existed. */
  base?: string;
  /** ALL fields in layout order: the base chain's fields first — an
   * IDENTICAL prefix, so an upcast is a pointer reinterpret and base-field
   * offsets agree through any static type — then this class's own fields.
   * The validator enforces the prefix property. */
  fields: { name: string; type: IrType }[];
  /** Method names DECLARED on this class (not inherited), in declaration
   * order. Every entry EXCEPT the ones listed in `abstractMethods` has a
   * module function `%<name>.<method>`; the backend derives vtable layout
   * and devirtualization from these plus the base links (a method
   * overridden nowhere keeps direct static calls). Accessors appear as
   * `get:<prop>` / `set:<prop>` entries — names no user identifier can
   * spell — and behave as ordinary methods here. */
  methods?: string[];
  /** String names of the methods and accessors this class declares on its
   * prototype (not inherited), independent of method reachability. A
   * reflective `in` over an instance seen as `unknown` answers them. */
  prototypeNames?: string[];
  /** Declared `abstract class` — never instantiated (tsc rejects `new` on
   * it, including through class values), so its own vtable entries for
   * abstract slots may stay empty. */
  abstract?: true;
  /** The subset of `methods` declared `abstract` (bodies are type-world):
   * no module function exists for them. They still declare vtable slots —
   * the slot's ABI signature comes from any concrete override (the
   * frontend's override-exactness rule makes every implementation ABI-
   * identical), and tsc guarantees each instantiable class in the
   * declaring subtree implements them. */
  abstractMethods?: string[];
  /** Generic family identity, separate from the concrete layout base.
   * Type arguments specialize storage; JavaScript class identity remains
   * shared by every specialization and its derived instances. */
  genericOf?: string;
  loc: SrcLoc;
}

/** The runtime-provided error classes, keyed by IR class name. The names
 * are '%'-prefixed ('%' cannot appear in a TS identifier, so a user's own
 * `class Error` can never collide). `lib` is the standard-library name the
 * frontend recognizes; `kind` is the runtime's SCR_ERR_* index (backends
 * stamp scr_error_vts[kind] and pick constructor kinds by it). Every
 * emitted module carries the builtin class defs (flagged `runtime`) so the
 * program's preorder numbering always covers them — the runtime's own
 * throws (JSON/dynCheck/regex) mint instances of these classes whether or
 * not user code mentions Error. */
export const RUNTIME_ERROR_CLASSES: ReadonlyMap<
  string,
  { lib: string; kind: number; base: string | null }
> = new Map([
  ["%Error", { lib: "Error", kind: 0, base: null }],
  ["%TypeError", { lib: "TypeError", kind: 1, base: "%Error" }],
  ["%RangeError", { lib: "RangeError", kind: 2, base: "%Error" }],
  ["%SyntaxError", { lib: "SyntaxError", kind: 3, base: "%Error" }],
  // DOMException — the web-standard error shape (a Node global since
  // v17). Its extra state (the legacy numeric code, the options form's
  // cause) lives in runtime-side slots BEYOND the ScrError prefix the IR
  // fields describe, reached only through the error.dom* libCalls — so
  // user `extends DOMException` is fenced (the subclass layout would
  // overlap the hidden slots), while the standard Error classes extend freely.
  ["%DOMException", { lib: "DOMException", kind: 4, base: "%Error" }],
  ["%ReferenceError", { lib: "ReferenceError", kind: 5, base: "%Error" }],
  ["%EvalError", { lib: "EvalError", kind: 6, base: "%Error" }],
  ["%URIError", { lib: "URIError", kind: 7, base: "%Error" }],
  // AggregateError — Promise.any's rejection and its own constructor. Its
  // `errors` list lives in a runtime-side slot beyond the ScrError prefix
  // (the DOMException arrangement), read through error.aggregateErrors, so
  // user `extends AggregateError` is fenced too.
  ["%AggregateError", { lib: "AggregateError", kind: 8, base: "%Error" }],
  // node:assert's AssertionError — every assertion failure and its own
  // constructor. The Error layout; actual, expected, operator,
  // generatedMessage and diff are properties of the error's dyn view.
  ["%AssertionError", { lib: "AssertionError", kind: 9, base: "%Error" }],
  // SuppressedError — the error a `using` disposal raises over a pending
  // error, and its own constructor. The Error layout; error and suppressed
  // are non-enumerable properties of the error's dyn view.
  ["%SuppressedError", { lib: "SuppressedError", kind: 10, base: "%Error" }],
]);

/** The runtime-provided node:events EventEmitter class (ScrEmitter /
 * scr_emitter_*, scr_events_emitter.c — link-gated by moduleUsesEmitter,
 * so unlike the error classes its def rides a module only when the
 * program touches the surface). The '%' name keeps it clear of user
 * identifiers, exactly like the error classes. Backends emit no struct/
 * RC/vtable for it; user subclasses embed the ScrEmitter prefix (the
 * registry pointer and the display-name slot, stamped by the emitted
 * allocation) and main() stamps the runtime vtable's preorder interval.
 * The emitter hierarchy is UNCONDITIONALLY cycle-capable: the registry
 * owns listener closures, whatever the subclass fields say. */
export const RUNTIME_EMITTER_CLASS = "%EventEmitter";

/** The function that construction through a class value calls, and the
 * index of its first argument. A program class constructs through
 * `%C.constructor(this, ...)` after the thunk allocates; a runtime-provided
 * class (EventEmitter, the stream and error classes) through the
 * frontend's `%C.construct(...)`, which allocates through the runtime and
 * returns the new instance. */
export function classValueConstructor(def: { name: string; runtime?: true }): {
  fn: string;
  firstArg: number;
} {
  return def.runtime
    ? { fn: `%${def.name}.construct`, firstArg: 0 }
    : { fn: `%${def.name}.constructor`, firstArg: 1 };
}

/** Whether construction through a class value typed as `sup` may call
 * `sub`'s construct thunk: both class-value constructors exist and take the
 * same argument types after the receiver. The classval upcast rule and the
 * checked class-value boundary both rest on it. */
export function classValueAbiEquals(
  sub: { name: string; runtime?: true },
  sup: { name: string; runtime?: true },
  functions: ReadonlyMap<string, IrFunction>,
): boolean {
  const subValueCtor = classValueConstructor(sub);
  const supValueCtor = classValueConstructor(sup);
  const subCtor = functions.get(subValueCtor.fn);
  const supCtor = functions.get(supValueCtor.fn);
  if (!subCtor || !supCtor) return false;
  const subArgs = subCtor.params.slice(subValueCtor.firstArg);
  const supArgs = supCtor.params.slice(supValueCtor.firstArg);
  return (
    subArgs.length === supArgs.length &&
    subArgs.every((p, i) => typeEquals(p.type, supArgs[i]!.type))
  );
}

/** The JavaScript `.name` of a class: its jsName, or the runtime-provided
 * class's own name (`%TypeError` is TypeError). */
export function classJsName(def: { name: string; runtime?: true; jsName?: string }): string {
  return def.jsName ?? (def.runtime ? def.name.replace(/^%/, "") : "");
}

/** The runtime-provided node:stream classes (ScrStream / scr_stream_*,
 * scr_stream.c — link-gated by moduleUsesStream). They root at the
 * emitter class (base chains below), so the emitter method surface and
 * upcasts apply unchanged; every instance shares ONE runtime layout (the
 * ScrEmitter prefix plus a lazily-allocated stream-state pointer), so a
 * Duplex upcast to Readable is the usual pointer reinterpret. `sides`
 * names which halves the class carries — the lowering admits readable
 * members on "r"-siders, writable members on "w"-siders. User `extends`
 * compiles (phase 2): subclass structs embed the full ScrStream prefix
 * (registry, display name, state pointer — one slot past the emitter
 * prefix), construction runs the emitted allocation then a stream .init
 * libCall at super(options), and overridden underscore methods bind as
 * synthesized wrapper closures dispatching through the vtable; main()
 * stamps each runtime vtable's preorder interval like the emitter's. */
export const RUNTIME_STREAM_CLASSES: ReadonlyMap<
  string,
  { lib: string; base: string; sides: "r" | "w" | "rw" }
> = new Map([
  ["%Readable", { lib: "Readable", base: RUNTIME_EMITTER_CLASS, sides: "r" }],
  ["%Writable", { lib: "Writable", base: RUNTIME_EMITTER_CLASS, sides: "w" }],
  ["%Duplex", { lib: "Duplex", base: "%Readable", sides: "rw" }],
  ["%Transform", { lib: "Transform", base: "%Duplex", sides: "rw" }],
  ["%PassThrough", { lib: "PassThrough", base: "%Transform", sides: "rw" }],
]);

/** The runtime-provided EventTarget and Event bases of compiled
 * subclasses (`class Bus extends EventTarget`, `class Ping extends
 * Event`; scr_event_target.c, link-gated with the rest of the EventTarget
 * surface). Plain `new EventTarget()` / `new Event()` values stay
 * checked-dynamic handles; these classes exist only as roots of program
 * hierarchies. Like the emitter, backends emit no struct/RC/vtable for
 * them: subclass structs embed the runtime prefix (the engine-state
 * pointer created by super() and the display-name slot stamped by the
 * emitted allocation), and the instances' checked-dynamic capsules use
 * the runtime RC adapters, which is how the engine recognizes them. */
export const RUNTIME_EVENT_TARGET_CLASS = "%EventTarget";
export const RUNTIME_EVENT_CLASS = "%Event";

/** node:zlib's stream classes and their node_zlib_mode numbers. Instances
 * are runtime Transform streams (`%Transform` values built by the
 * zlib.streamNew libCall, scr_zlib_stream.c); the class name only sets
 * the display name. */
export const ZLIB_STREAM_MODES: ReadonlyMap<string, number> = new Map([
  ["Deflate", 1],
  ["Inflate", 2],
  ["Gzip", 3],
  ["Gunzip", 4],
  ["DeflateRaw", 5],
  ["InflateRaw", 6],
  ["Unzip", 7],
  ["BrotliDecompress", 8],
  ["BrotliCompress", 9],
  ["ZstdCompress", 10],
  ["ZstdDecompress", 11],
]);

/** One declared field of a record shape. */
export interface IrRecordField {
  name: string;
  type: IrType;
  /** A checked-dynamic (`unknown`/`any`) field declared `?:` — the slot can
   * hold the ABSENT marker (@sc_dyn_absent), so an omitted or deleted
   * property reads absent to recordHas and every presence surface, and an
   * explicit `undefined` stays present. Part of the shape's interned
   * identity: `{ a?: unknown }` and `{ a: unknown }` are distinct shapes,
   * because only the optional one can lack its key. */
  optional?: true;
}

export interface IrRecordShape {
  /** Frontend-assigned shape id (`r0`, `r1`, ...). */
  id: string;
  /** Sorted by field name (canonical order). Types are never void. */
  fields: IrRecordField[];
  /** A TUPLE shape (`[string, number]`): fields are exactly "0".."n-1" —
   * one per position, arity = fields.length. Same struct/RC/trace emission
   * as any record; the flag changes the SURFACE (literal-index access,
   * constant length, JSON as an array with exact-arity validation) and is
   * part of the shape's interned identity, keeping tuples distinct from
   * numeric-keyed object records (which serialize as objects). */
  tuple?: true;
  /** A STRING INDEX SIGNATURE's value type (`{ input?: string;
   * [key: string]: unknown }`, `Record<string, string>`): the shape is a
   * HYBRID — declared fields keep their static struct slots (field access
   * stays a struct read), and undeclared keys live in an OVERFLOW map the
   * struct embeds (string-keyed, insertion-ordered, values uniformly this
   * type). Part of the interned identity: `{a: string}` with and without
   * an index signature are distinct shapes. `unknown` values are `dyn`
   * (the ONE position besides locals/params where dyn rides a container —
   * internal to the shape, reads surface it as an ordinary dyn value);
   * otherwise the supported value kinds mirror map values. Never combined
   * with `tuple`. dynCheck against such a shape CAPTURES undeclared keys
   * into the overflow (width tolerance becomes width capture — see
   * dynCheck), and JSON serialization appends overflow entries after the
   * declared fields in insertion order. */
  indexValue?: IrType;
  /** Values of this shape may be frozen (frozen-records.ts): their rc word
   * can carry the frozen bit, which their release ignores, and every write
   * to them checks it. */
  freezable?: true;
  /** Field names in FIRST-SEEN declaration order (the checker's property
   * order of the first ts.Type interned to this shape) — metadata, NOT
   * part of the interned identity: a later structurally-equal type with a
   * different member order shares the shape and the first one's order.
   * JSON.stringify, Object.keys/values/entries, record→dyn conversion,
   * and util.inspect all emit this order; JS's per-object insertion order
   * matches it whenever objects are constructed in declaration order
   * (SEMANTICS.md 36 documents the divergence when they are not).
   * Absent on tuples (positional by construction). Names the shape's
   * fields carry that declaredOrder OMITS are internal '%'-fields (Dirent's
   * %dtype) — hidden from every key-order surface, JSON included. */
  declaredOrder?: string[];
  /** Shapes with accessor slots: every own key in declaration order, with
   * an accessor property named once (see accessorSlotProp). The
   * checked-dynamic copy lists its keys in this order. */
  accessorOrder?: string[];
  /** Every order the shape's values enumerate their keys in, when its
   * object literals write the keys in more than one order (see
   * key-order-witness.ts); declaredOrder is the first. Each value holds the
   * index of its order in the hidden number field KEY_ORDER_FIELD: the
   * literal that wrote it stores its order's index, a copy its source's,
   * and every other construction leaves 0. Each key-order surface
   * dispatches on that field. */
  orderVariants?: string[][];
}

/** The hidden field of a shape with orderVariants: the index of the value's
 * key order. */
export const KEY_ORDER_FIELD = "%order";

/** The fields a property key can name: every field but KEY_ORDER_FIELD,
 * which is bookkeeping in the value's storage and no property of it. A
 * keyed read or write (`r[k]`) dispatches over these, and a key spelled
 * like the hidden field misses as any undeclared key does. The field
 * joins a shape after the bodies lowered, so every stage that reasons
 * about a keyed access goes through here. */
export function keyedRecordFields(shape: IrRecordShape): readonly IrRecordField[] {
  return shape.fields.some((f) => f.name === KEY_ORDER_FIELD)
    ? shape.fields.filter((f) => f.name !== KEY_ORDER_FIELD)
    : shape.fields;
}

/** The orders a record shape's values enumerate their keys in: each order
 * of a shape with orderVariants, or its one table. */
export function shapeKeyOrders(shape: IrRecordShape): readonly (readonly string[])[] {
  return shape.orderVariants ?? [shape.declaredOrder ?? shape.fields.map((f) => f.name)];
}

/** fs.Dirent rows: the hidden %dtype entry kind (libuv's UV_DIRENT
 * encoding), then name and parentPath (type-mapper's interned shape). */
export function isDirentShape(shape: IrRecordShape): boolean {
  return (
    !shape.tuple &&
    shape.indexValue === undefined &&
    shape.fields.length === 3 &&
    shape.fields[0]!.name === "%dtype" &&
    shape.fields[0]!.type.kind === "f64" &&
    shape.fields[1]!.name === "name" &&
    shape.fields[1]!.type.kind === "string" &&
    shape.fields[2]!.name === "parentPath" &&
    shape.fields[2]!.type.kind === "string"
  );
}

/** The hidden field that marks the perf_hooks entry row (type-mapper's
 * perfEntryShape). */
export const PERF_ENTRY_MARKER = "%perfEntry";

/** PerformanceEntry's toJSON field order (the entry row's shape also
 * carries the resource-timing fields; JSON.stringify runs the entry's
 * toJSON, so only these serialize). */
export const PERF_ENTRY_JSON_FIELDS = [
  "name",
  "entryType",
  "startTime",
  "duration",
  "detail",
] as const;

/** perf_hooks entry rows: the marker field names the shape (nothing else
 * interns a '%perfEntry' field; user object literals with a '%' key get a
 * shape of their own, as the spread fence assumes). A dyn conversion of
 * this row takes the entry class prototype its entryType field names. */
export function isPerfEntryShape(shape: IrRecordShape): boolean {
  return (
    !shape.tuple &&
    shape.indexValue === undefined &&
    shape.fields.some((f) => f.name === PERF_ENTRY_MARKER)
  );
}

/** The hidden field that marks performance.nodeTiming's row (type-mapper's
 * perfNodeTimingShape). Unlike an entry, Node keeps its fields as own
 * enumerable properties, so key walks and spreads see them; only the class
 * (inspect, the dyn prototype, toJSON's dropped uvMetricsInfo) is special. */
export const PERF_NODE_TIMING_MARKER = "%perfNodeTiming";

/** performance.nodeTiming's row: the marker names the shape, and a dyn
 * conversion takes the PerformanceNodeTiming prototype. */
export function isPerfNodeTimingShape(shape: IrRecordShape): boolean {
  return (
    !shape.tuple &&
    shape.indexValue === undefined &&
    shape.fields.some((f) => f.name === PERF_NODE_TIMING_MARKER)
  );
}

/** PerformanceNodeTiming.prototype.toJSON's fields, in toJSON's order.
 * `JSON.stringify` of the value serializes this list (the runtime's
 * scr_dyn_perf_node_timing_to_json writes the same one, and uvMetricsInfo
 * is in neither): Node's toJSON answers an object without the metrics. */
export const PERF_NODE_TIMING_JSON_FIELDS = [
  "name",
  "entryType",
  "startTime",
  "duration",
  "nodeStart",
  "v8Start",
  "bootstrapComplete",
  "environment",
  "loopStart",
  "loopExit",
  "idleTime",
];

/** Codec records have private native state, not a structurally checkable
 * data surface. Reserve the same '%' namespace as other internal slots. */
export function recordTextCodecClass(shape: IrRecordShape): "TextEncoder" | "TextDecoder" | null {
  if (shape.fields.some((f) => f.name === "%TextEncoder")) return "TextEncoder";
  if (shape.fields.some((f) => f.name === "%TextDecoder")) return "TextDecoder";
  return null;
}

/** The class of a record that crosses checked-dynamic slots as a native
 * handle: the codecs, and a StringDecoder (type-mapper.ts: its canonical
 * encoding and the packing of its pending bytes). */
export function recordHandleCodecClass(
  shape: IrRecordShape,
): "TextEncoder" | "TextDecoder" | "StringDecoder" | null {
  const codec = recordTextCodecClass(shape);
  if (codec !== null) return codec;
  return shape.fields.length === 2 &&
    shape.fields[0]!.name === "%enc" &&
    shape.fields[1]!.name === "%pending"
    ? "StringDecoder"
    : null;
}

/** The codec class of a TextEncoder, TextDecoder or StringDecoder record
 * type, else null. Such a record crosses an `unknown` slot as a native
 * handle that holds the record itself (scr_text_codec_dyn.c), never as a
 * copy or a field view. */
export function textCodecRecordClass(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
): "TextEncoder" | "TextDecoder" | "StringDecoder" | null {
  if (t.kind !== "record") return null;
  const shape = getRecord(t.shapeId);
  return shape ? recordHandleCodecClass(shape) : null;
}

/** Whether a typed value of type `t` boxes as a live capsule of itself
 * (LlDyn.liveToDyn): a record, an array, or a union with a record or array
 * arm. A text codec record boxes as its own handle instead. An adoption is
 * emitted only for such a type, and the rule that links the adoption unit
 * reads the same answer, so the unit is linked only where it is called. */
export function boxesAsLiveCapsule(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  if (t.kind === "union") {
    const arms = getUnion(t.unionId)?.arms ?? [];
    return arms.some((arm) => arm.kind === "record" || arm.kind === "array");
  }
  if (t.kind !== "record" && t.kind !== "array") return false;
  return textCodecRecordClass(t, getRecord) === null;
}

/** Whether a value of type `t` can hold a record that declares no field and
 * no index signature: the type of an empty object literal kept as a union's
 * arm (type-mapper.ts, emptyLiteralArm), as the type itself or inside a
 * field, an element or an arm. Such a record has no place for the
 * properties of the object it was converted from and keeps no view of that
 * object, so a source adopted as its live capsule would read as an empty
 * object through every other name. */
export function holdsFieldlessRecord(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  seen: Set<string> = new Set<string>(),
): boolean {
  if (t.kind === "array") return holdsFieldlessRecord(t.elem, getRecord, getUnion, seen);
  if (t.kind === "union") {
    const key = `u:${t.unionId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const arms = getUnion(t.unionId)?.arms ?? [];
    return arms.some((arm) => holdsFieldlessRecord(arm, getRecord, getUnion, seen));
  }
  if (t.kind !== "record") return false;
  const key = `r:${t.shapeId}`;
  if (seen.has(key)) return false;
  seen.add(key);
  const shape = getRecord(t.shapeId);
  if (shape === undefined) return false;
  if (shape.fields.length === 0 && shape.indexValue === undefined) return true;
  if (
    shape.indexValue !== undefined &&
    holdsFieldlessRecord(shape.indexValue, getRecord, getUnion, seen)
  )
    return true;
  return shape.fields.some((field) => holdsFieldlessRecord(field.type, getRecord, getUnion, seen));
}

/** Whether the checked conversion of a dynamic value to `t` at a typed slot
 * adopts its source (dynCheck.shared): `t` boxes as a live capsule, and the
 * adoption can reach no record that would lose the source's properties
 * (holdsFieldlessRecord). The lowering sets the flag and the backend emits
 * the adoption by this one answer; every other conversion keeps the copy. */
export function adoptsAtTypedSlot(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return (
    boxesAsLiveCapsule(t, getRecord, getUnion) && !holdsFieldlessRecord(t, getRecord, getUnion)
  );
}

/** Object-literal ACCESSOR properties (`{ get x() {...}, set x(v) {...} }`)
 * live on the shape as reserved '%'-fields holding closures: `%get:x` a
 * `() => T` invoked once per property READ (side effects and all — JS's
 * evaluation), `%set:x` a `(v: T) => void` invoked per WRITE. The property
 * name itself has NO data slot. Like every '%'-field the slots stay out of
 * declaredOrder — and because the slot types are funcs, accessor-carrying
 * shapes are never JSON-safe or dyn-convertible; the enumeration surfaces
 * Node would answer differently (Object.keys includes accessor names,
 * values/entries and spread invoke the getters) fence by name at their
 * lowerings. */
export function accessorSlotProp(fieldName: string): { kind: "get" | "set"; prop: string } | null {
  if (fieldName.startsWith("%get:")) return { kind: "get", prop: fieldName.slice(5) };
  if (fieldName.startsWith("%set:")) return { kind: "set", prop: fieldName.slice(5) };
  return null;
}

/** True when the shape carries at least one accessor slot (see
 * accessorSlotProp) — the predicate behind every enumeration-surface
 * fence. */
export function shapeHasAccessorSlots(shape: IrRecordShape): boolean {
  return shape.fields.some((f) => accessorSlotProp(f.name) !== null);
}

/** Literal fields that select a record layout at a checked-dynamic boundary.
 * These are part of union identity: equal storage arms can have different
 * discriminator contracts. Several source variants can share one layout. */
export interface IrUnionDiscriminant {
  field: string;
  cases: { tag: number; values: (string | number | boolean)[] }[];
}

export interface IrUnionDef {
  /** Frontend-assigned union id (`u0`, `u1`, ...). */
  id: string;
  /** ≥2 pairwise-distinct arm types in canonical (typeKey-sorted) order;
   * an arm's index here is its runtime tag. Never void/func/union; the
   * unit kinds (undefinedT/nullT) are payload-less arms. */
  arms: IrType[];
  discriminant?: IrUnionDiscriminant;
}

export interface IrFunction {
  /** Original TS name (mangling is a backend concern). Lifted lambdas get
   * synthetic '%'-prefixed names ('%' can't appear in a TS identifier). */
  name: string;
  /** Source function name for native error stack frames. */
  sourceName?: string;
  /** The function's JavaScript `name` when it differs from sourceName: an
   * object literal's method. Present only in modules that box function
   * values into checked values (function-names.ts). */
  displayName?: string;
  /** The function's source text with its TypeScript syntax erased, as
   * Function.prototype.toString prints it. Present only for a function a
   * module boxes into a checked value while the module converts dynamic
   * values to text (function-source-text.ts). */
  sourceText?: string;
  /** Ordinary authored function declarations/expressions own a prototype. */
  ownsPrototype?: true;
  params: IrParam[];
  returnType: IrType;
  /** All locals including params, pre-collected and scope-flat: ids are
   * unique per function ("x.0", "x.1" for shadowing). The frontend resolves
   * lexical scoping; backends and future SSA both want exactly this. */
  locals: IrLocal[];
  /** Present on lifted functions that capture enclosing bindings: the boxed
   * variables received through the closure environment, in caps[] order.
   * Each is also listed in `locals` (with boxed: true); it is NOT a param. */
  captures?: IrParam[];
  /** Instance methods/constructors of local classes borrow captures through
   * their first (`this`) parameter. The slot indexes the class object's
   * capture array; no closure parameter is added to the method ABI. */
  classCaptures?: (IrParam & { slot: number })[];
  body: IrStmt[];
  loc: SrcLoc;
  /** A closure body's jsval entry (ir/jsval.ts): a function with the same
   * captures that takes jsval parameters. The backend gives each function
   * value boxed from this closure a jsval call entry into it. */
  jsEntry?: string;
  /** A view's body (frontend/lowering/function-views.ts): a closure over it
   * stands, at this function's signature, for the function value in its
   * first capture. Set on the views an untyped caller must see through:
   * the backend's box builder for the signature boxes the captured
   * function instead of the closure, so a dynamic call reaches that
   * function with the arguments as given. */
  boxesSource?: true;
  /** The function's execution tier (ir/tiers.ts). Absent means static: the
   * function may use dynamic values only through boundary operations
   * (dynFrom, dynCheck, kind tests) and moves, which the validator enforces
   * (invariant I1). "dynamic" admits the dynamic operation vocabulary
   * (dynKeyGet, dynCall, dyn.* builtins, ...). Lowering assigns the field
   * from the body (assignLegacyTiers); stage S2 of the two-tier design
   * keeps it out of serialized IR, so loaders derive it again. */
  tier?: "dynamic";
  /** Generated reflection dispatch contains speculative source-member edges.
   * Target-only host operations behind those edges retain runtime refusals. */
  speculativeDispatch?: boolean;
  /** A read helper the backend can answer directly for dyn arrays and live
   * array capsules, calling the helper only when that read has no answer.
   * `index`: a computed read `(value, key)` whose callers pass a number
   * converted to a string as the key. */
  fastRead?: "index";
  /** The original body of a function versioned for int32 loop bounds, moved
   * to `<fn>.int32Fallback` (parameter-versions.ts). It runs for arguments
   * the version does not take, so the backend emits each of its loops once,
   * as in the copy a failed version guard runs. */
  plainLoops?: true;
  /** Async: the body runs on a fiber; `returnType` is the INNER type T (a
   * `return v` fulfills with v) while ordinary call sites receive
   * Promise<T>. With `generator` present, call sites receive the lazy
   * async-generator object instead. */
  async?: true;
  /** Generator (`function*` / `async function*`): the body runs on a fiber created SUSPENDED
   * (nothing runs until the first `.next()`; backends may instead compile a
   * synchronous body as a stackless coroutine with the same protocol); `returnType` is the
   * generator's TReturn (VOID when it carries no value — `return;`
   * completes with the undefined arm) while call sites receive the
   * generator type `{ async?, yieldT, retT: returnType, nextT }` from an emitted
   * spawn wrapper that only allocates. `yieldT` is what `yield e` sends
   * out, `nextT` what `.next(v)` sends in (the yield expression's result
   * type). `async` alongside this field marks an async generator: its
   * resume methods queue requests and return promises. */
  generator?: {
    yieldT: IrType;
    nextT: IrType;
    resultType: IrType & { kind: "record" };
    /** The first parameter is a generator this one reads from (an
     * iterator helper's source): `.return()` before the first `.next()`
     * closes it. */
    closesSource?: true;
    /** The @@toStringTag the object prints with (util.inspect,
     * Object.prototype.toString) when it is not a generator object:
     * "Iterator Helper", "Array Iterator", "String Iterator". A tag that
     * starts with '!' marks a generator standing in for an object of
     * another class, which those refuse to print. */
    tag?: string;
    /** The first parameter is a generator this one adapts: it prints with
     * that generator's tag. */
    inheritsTag?: true;
    /** The parameter prologue ends in a `genBindBarrier`: the body binds its
     * parameters at the CALL (FunctionDeclarationInstantiation runs before
     * GeneratorStart), so the spawn wrapper enters the suspended body once,
     * runs to the barrier, and returns the generator with the bindings
     * already made. Absent when the parameters bind nothing (identifiers
     * only), in which case nothing runs before the first resume. */
    bindAtCall?: true;
  };
  /** Async module initializers only: a module-global Promise<T> slot where
   * the spawn wrapper caches its first evaluation promise. Every later
   * static/dynamic import receives that same promise, including while the
   * first evaluation is suspended. */
  asyncCacheGlobal?: string;
  /** Async cyclic module initializers only: the SCC's shared Promise<T>
   * slot. Eager recursive spawning writes member promises from the inside
   * out, so the member that actually initiated evaluation writes last and
   * becomes the runtime cycle root. Dynamic imports wait on this shared
   * completion verdict instead of a build-time-selected member. */
  asyncCycleCacheGlobal?: string;
}

export interface IrParam {
  localId: string;
  name: string;
  type: IrType;
  /** Callers pass an owned reference, which the body holds for its whole
   * run, even when the parameter is never rebound. */
  owned?: true;
  /** Every call passes an array of exactly this many present elements, and
   * neither the length nor the hole-free prefix changes during the run:
   * element-count reads are this value, and an index proven in [0, length)
   * names a present element. Specialized calls set it (constant-length
   * clones); every other caller leaves it off. */
  constLength?: number;
}

export interface IrGlobal {
  /** "%g.<qualifier>.<name>" — distinct namespace from local ids. */
  id: string;
  name: string;
  type: IrType;
  mutable: boolean;
  /** Lexical record/function/checked-value bindings use their initially-null
   * pointer as a TDZ sentinel. Reads and later writes throw until initializing assign. */
  tdz?: true;
  /** An import-cycle binding whose initialization state lives in this BOOL
   * global instead: the declaration's store is the `assign` marked
   * `initializes`, followed by the flag's set; accesses that can run
   * earlier test it with the module.tdzCheck intrinsic. */
  initFlag?: string;
  /** Original declaration and lexical scope, when this is a source binding. */
  source?: IrBindingSource;
}

export interface IrBindingSource {
  loc: SrcLoc;
  scope: SrcLoc;
}

export interface IrLocal {
  id: string;
  name: string;
  type: IrType;
  mutable: boolean;
  /** Absent for compiler temporaries and hidden ABI parameters. */
  source?: IrBindingSource;
  /** Captured by a nested function: the variable lives in a refcounted box
   * (a shared binding — mutations are visible through every capture). All
   * access, including in the declaring function, goes through the box. */
  boxed?: true;
  /** A forward-captured lexical binding (a function declared BEFORE the binding it
   * captures): the box is allocated TDZ-empty at scope entry (a `varDecl`
   * with `init: null`) so earlier closures can capture it, and the source
   * declaration initializes it via `assign` with `initializes: true`.
   * Every read and non-initializing write tests the box —
   * empty throws JS's catchable ReferenceError ("Cannot access 'name'
   * before initialization"), exactly Node's temporal dead zone. Always
   * paired with `boxed`; scalar payloads use a one-element array cell so
   * the NULL slot remains the TDZ sentinel. Backends whose values of the
   * binding's type can themselves be NULL (the LLVM backend's nullable
   * unions, where NULL is `null`/`undefined`) mark the empty box with a
   * distinct sentinel instead. Capture entries inherit the flag. */
  tdz?: true;
}

/* ── statements ────────────────────────────────────────────────────────── */

export type IrStmt =
  /** First initialization of a local at its source position. `init: null`
   * means "declared, uninitialized" (`let x: number;`) — the local must be
   * `mutable`. SOUNDNESS: the frontend emits it only for a binding no read
   * can reach before a store. tsc's definite-assignment analysis (TS2454
   * "used before being assigned") rejects such a read in the declaring
   * function's own code; a binding that a nested function or an unchecked
   * declaration (`let x!: number`) can read earlier is declared with an
   * undefined-armed type and an undefined `init` instead
   * (frontend/lowering/var-hoisting.ts). Backends therefore never need a
   * runtime initialized-check; refcounted locals simply stay NULL until
   * the first `assign`. */
  | { kind: "varDecl"; localId: string; init: IrExpr | null; loc: SrcLoc }
  /** `initializes` marks a TDZ binding's declaration, whose store may
   * initialize an empty box. Ordinary assignments must check it first. */
  | { kind: "assign"; localId: string; value: IrExpr; initializes?: true; loc: SrcLoc }
  | { kind: "exprStmt"; expr: IrExpr; loc: SrcLoc }
  | { kind: "if"; cond: IrExpr; then: IrStmt[]; else_: IrStmt[] | null; loc: SrcLoc }
  /** `labels` (here and on doWhile/for/forOf/switch/block): the JS label
   * names of the enclosing `lbl:` statements, outermost first — the targets
   * a labeled `break lbl`/`continue lbl` names. A statement without labels
   * omits the field. The frontend attaches labels only to constructs a
   * labeled jump can bind to (loops, switch, and the block wrapper it puts
   * around every other labeled statement form); label RESOLUTION is done by
   * matching a jump's `label` against the innermost enclosing statement
   * whose `labels` contains it (names are unique per nesting chain — tsc
   * rejects duplicate labels). */
  | { kind: "while"; cond: IrExpr; body: IrStmt[]; labels?: string[]; loc: SrcLoc }
  /** `do { body } while (cond)`: body executes at least once; the condition
   * (bool-typed, truthiness pre-wrapped like while) evaluates after each
   * pass. `continue` jumps to the CONDITION, not the top of the body. */
  | { kind: "doWhile"; body: IrStmt[]; cond: IrExpr; labels?: string[]; loc: SrcLoc }
  /** JS-exact switch. The discriminant evaluates exactly once; case `test`
   * expressions evaluate lazily IN SOURCE ORDER (a test after the matching
   * one never evaluates), compared against the discriminant with strict
   * equality (f64/bool: `===`; string: content equality). `test: null` is
   * the default clause — it may appear in any position: it is entered only
   * after every test misses, but execution FALLS THROUGH case bodies in
   * source order (default's included) until a `break` or the end. The whole
   * case-body sequence is ONE lexical scope (a `let` in one case is visible
   * in later cases). `break` inside binds to the switch; `continue` binds to
   * the enclosing loop. Discriminant and tests share one IR kind:
   * f64, string, or bool. */
  | {
      kind: "switch";
      disc: IrExpr;
      cases: { test: IrExpr | null; body: IrStmt[] }[];
      labels?: string[];
      loc: SrcLoc;
    }
  | {
      kind: "for";
      init: IrStmt | null; // varDecl or assign
      cond: IrExpr | null;
      update: IrStmt | null; // assign or exprStmt
      body: IrStmt[];
      labels?: string[];
      loc: SrcLoc;
    }
  /** Element write `a[i] = v` — statement-only, like `assign`. Valid indices
   * are canonical array indices; writes beyond length grow the array and
   * leave the intervening positions as holes. Ownership of a refcounted value
   * MOVES into the array; the replaced element is released. `inBounds: true`
   * asserts `0 <= i < a.filled` (dense, hole-free prefix) under `checked-facts`. */
  | { kind: "arraySet"; arr: IrExpr; index: IrExpr; value: IrExpr; loc: SrcLoc; inBounds?: true }
  /** Writable `a.length = n`: growth creates holes and truncation releases
   * removed reference elements. Invalid array lengths raise a catchable
   * RangeError from the runtime. `pop` marks the stores that implement
   * `pop()`: a frozen (published) array fails with pop's TypeError rather
   * than the length assignment's, and pop's `length = 0` store on an empty
   * array is dropped unless the array may be frozen. `reserve` marks a
   * capacity hint instead: dense storage for `length` elements of a fresh
   * array that statements fill next, with no change to its length and no
   * observable effect. */
  | {
      kind: "arraySetLength";
      arr: IrExpr;
      length: IrExpr;
      loc: SrcLoc;
      pop?: boolean;
      reserve?: boolean;
    }
  /** Write an explicit present `undefined` state without shrinking length. */
  | { kind: "arraySetUndefined"; arr: IrExpr; index: IrExpr; loc: SrcLoc }
  /** Delete an indexed/property slot without changing Array.length. */
  | { kind: "arrayDelete"; arr: IrExpr; index: IrExpr; loc: SrcLoc }
  /** Typed-array element write `b[i] = v` — arraySet's sibling for bytes
   * receivers: statement-only, receiver and index like bytesIntrinsic
   * `get` (any invalid index TRAPS — JS would ignore the write, a
   * documented divergence), value an f64 coerced per the element kind
   * (ToUint8/ToUint32 modular truncation, double→float rounding). Unlike
   * arraySet there is NO append at i == len: typed arrays are
   * fixed-length. */
  | { kind: "bytesSet"; arr: IrExpr; index: IrExpr; value: IrExpr; loc: SrcLoc }
  /** `for (const x of arr)`: iterates by ascending index, re-reading the
   * length each iteration (JS-exact for arrays). `localId` is a fresh const
   * binding per iteration holding the element (for refcounted elements: an
   * owned +1 reference, released when the iteration's scope exits). */
  | {
      kind: "forOf";
      localId: string;
      iterable: IrExpr;
      body: IrStmt[];
      labels?: string[];
      loc: SrcLoc;
    }
  /** `awaited`: a return of an async generator that needs no Await of its
   * own — its operand's await performed it (`return p` of a promise), or
   * it has no operand (`return;`). The request settles as the body
   * completes instead of one microtask turn later. */
  | { kind: "return"; value: IrExpr | null; awaited?: true; loc: SrcLoc }
  /** The end of a generator's parameter prologue (fn.generator.bindAtCall).
   * Parameters bind at the CALL — before GeneratorStart — so the spawn
   * wrapper enters the suspended body once and runs to this statement. The
   * barrier itself suspends invisibly: no OUT value is produced and no IN
   * value is taken, and it carries the ordinary resumption check so
   * `.return()`/`.throw()` before the first `.next()` still skip the body.
   * Only a generator body may contain it, at most once, before its first
   * yield. */
  | { kind: "genBindBarrier"; loc: SrcLoc }
  /** Field write `obj.f = v` — statement-only, like `assign`/`arraySet`.
   * Evaluation order: obj, then value. The old value is released; ownership
   * of a refcounted new value MOVES into the object. `sloppy` marks a write
   * in sloppy-mode code, which skips a read-only field instead of throwing.
   * `define` marks a class field initializer, which defines the property
   * (a non-extensible instance rejects it). `attributesChecked` marks a
   * write that already honors the instance's property attributes
   * (CLASS_ATTRIBUTES). */
  | {
      kind: "fieldSet";
      obj: IrExpr;
      className: string;
      field: string;
      value: IrExpr;
      sloppy?: true;
      define?: true;
      attributesChecked?: true;
      loc: SrcLoc;
    }
  /** Record field write `r.f = v` — mirrors `fieldSet` exactly (evaluation
   * order obj then value; old value released; refcounted new value moved
   * in), with a shape id in place of a class name. */
  | { kind: "recordSet"; obj: IrExpr; shapeId: string; field: string; value: IrExpr; loc: SrcLoc }
  /** Dynamic-keyed record write `r[k] = v` — index-signature shapes only.
   * `value` has the index signature's value type (dyn included). Declared
   * keys write THROUGH to the struct slot: a dyn value validates against
   * the field's type first (the dynCheck walker — a mismatched write
   * throws the catchable TypeError instead of corrupting the slot; JS
   * would store anything, a documented divergence), non-dyn values store
   * directly (their type equals the field's by the index-signature
   * consistency rule). Undeclared keys insert/replace in the overflow map
   * (insertion order preserved, exactly Map). Evaluation order: obj, key,
   * value. Ownership of a refcounted value MOVES in; replaced values are
   * released. MAY THROW when the shape has dyn-valued declared fields to
   * validate (the emitted helper is in the may-throw seed set then).
   * `overflowOnly` (a LITERAL key naming no declared field): a pure
   * overflow insert — no declared collision exists, so no validation, no
   * throw, and declared fields need not take the index-value type. */
  | {
      kind: "recordKeySet";
      obj: IrExpr;
      shapeId: string;
      key: IrExpr;
      value: IrExpr;
      overflowOnly?: true;
      loc: SrcLoc;
    }
  /** Statement-position `delete obj[k]` on a PURE index-signature shape
   * (no declared fields — the frontend fences hybrids: a struct slot
   * cannot be removed): drop the overflow entry, releasing its key and
   * value — exactly a Map delete, insertion order of survivors kept.
   * Deleting an absent key is a no-op, like JS. Evaluation order: obj,
   * key; both borrowed. Never throws. */
  | { kind: "recordKeyDelete"; obj: IrExpr; shapeId: string; key: IrExpr; loc: SrcLoc }
  /** Unlabeled: `break` binds to the innermost enclosing loop OR switch
   * (labeled BLOCK targets are skipped); `continue` to the innermost
   * enclosing loop, skipping any switches in between (validated). With
   * `label`: the jump binds to the innermost enclosing statement whose
   * `labels` contains it — any labeled loop/switch/block for `break`, a
   * labeled loop for `continue` (`continue` re-enters at the loop's own
   * continue point: the condition for while/doWhile, the update for
   * for/forOf). The frontend guarantees the label resolves (tsc validates
   * label targets); the validator re-checks. */
  | { kind: "break"; label?: string; loc: SrcLoc }
  | { kind: "continue"; label?: string; loc: SrcLoc }
  /** A bare lexical block `{ ... }` — its own scope. `labels` makes it a
   * labeled-break target (`lbl: { ... break lbl; ... }` and the wrapper
   * the frontend puts around labeled non-loop statements). */
  | { kind: "block"; labels?: string[]; body: IrStmt[]; loc: SrcLoc }
  /** `throw v`. Any non-void value type can be thrown; ownership of a
   * refcounted value MOVES into the runtime's exception cell. Terminates
   * the path like `return`: control unwinds to the innermost enclosing
   * tryCatch handler, or out of the function (backends release the frames
   * and scopes the unwind exits — exactly the release-on-jump discipline). */
  | { kind: "throw"; value: IrExpr; loc: SrcLoc }
  /** A DEFERRED compile fence (JavaScript sources only): the statement's
   * construct has no static lowering, and JS carries no annotations to
   * change that — so the fence fires when the statement RUNS instead of
   * failing the build (the JS-input design: inference gaps land where
   * `any` lands — a runtime fence instead of undiagnosed misbehavior).
   * Executing it throws a catchable Error whose message names the construct
   * and whose `code` carries the SC diagnostic code; unwinds exactly like
   * `throw`.
   * TypeScript sources produce it only as the tsc-unreachable fallthrough
   * trap (appendImplicitUndefinedReturn's SC9002) and for a typed-array
   * store through an element index that is undefined at run time
   * (undefined-index.ts); their construct fences stay compile errors.
   * In a JavaScript source, a message that ends with its diagnostic's tag
   * ("[SC2020 at file:line]") marks a diagnostic deferred from a
   * statement, which the program reports on stderr the first time the site
   * fires (deferred-fence.ts). `guarded` marks such a fence that sits in the
   * `try` block of a `try`/`catch` of the same function, in the source: the
   * program has its own handler for the statement, so the build names the
   * site (SC6012) and the run reports it only when asked to. */
  | {
      kind: "runtimeFence";
      code: string;
      message: string;
      guarded?: true;
      /** A parameter boundary the compiler guards Node's way: throws a
       * TypeError (a value outside the declared parameter type) rather
       * than the generic Error a deferred compiler fence throws. */
      errorClass?: "type";
      loc: SrcLoc;
    }
  /** Rethrow of a catch binding (`throw e` where e is the binding):
   * re-raises the SAVED exception exactly — kind and payload preserved,
   * payload retained (the binding stays live until its scope exits).
   * Terminates the path like `throw`. */
  | { kind: "rethrow"; localId: string; loc: SrcLoc }
  /** `try { } catch (e)? { } finally { }`. At least one of
   * catchBody/finallyBody is present. `catchBody` runs iff the try body
   * raised; entering it TAKES the exception (the pending flag clears).
   * With `catchLocalId` null (bindingless `catch { }`) the payload is
   * discarded; with a binding, the payload MOVES into a fresh caught
   * snapshot box bound to that local (declared in `locals` with the
   * `caught` type), scoped to the catch body. `finallyBody` runs on normal
   * completion AND on the exception path (after catch, or with the
   * exception still pending when there is no catch — it keeps propagating
   * after the finally completes; a throw inside the finally replaces it).
   * Every abrupt completion crossing the region runs the finally
   * inner-to-outer. Return values are snapshotted first; break/continue
   * retain their resolved targets; and a completion raised inside the
   * finally replaces the pending one. Each body is its own lexical scope. */
  | {
      kind: "tryCatch";
      tryBody: IrStmt[];
      catchBody: IrStmt[] | null;
      catchLocalId: string | null;
      /** Iterator closing: if the guarded body threw and the cleanup throws
       * too, the cleanup's error is dropped and the first one propagates.
       * After a generator .return() the cleanup's error replaces it, and on
       * normal exits it propagates. */
      dropFinallyErrors?: true;
      finallyBody: IrStmt[] | null;
      /** Resource-management cleanup: if the guarded body and cleanup both
       * throw, raise a SuppressedError instead of replacing the first error. */
      suppressFinallyErrors?: true;
      loc: SrcLoc;
    };

/* ── expressions ───────────────────────────────────────────────────────── */

/** The complete array method/property surface (mirrors ambient/scriptc.d.ts).
 * `map`/`filter`/`forEach` are NOT here: the frontend desugars them to
 * synthetic loop functions over existing nodes (see docs/ir.md). */
/** `slice` is JS-exact shallow copy (ToIntegerOrInfinity indices, negatives
 * from the end, clamping; omitted args omitted from `args` — backends fill
 * 0 / +Infinity, the strIntrinsic convention); ref elements retain into
 * the fresh array. */
export type IrArrIntrinsicMethod =
  /** Default String ordering for f64/bool/string payloads; no user callbacks. */
  | "sortPrimitive"
  | "toSortedPrimitive"
  /** Internal stable comparator sort of a private, compacted snapshot:
   * arguments are [value count, comparator]. Every slot below the count is
   * a value of an `isSortValuesElement` type; the comparator is invoked
   * with exactly its declared arity. Returns void; comparator exceptions
   * propagate and leave the snapshot unchanged. Optional trailing
   * arguments [order, key] describe a comparator that orders numbers
   * ascending (order 1) or descending (-1), a numeric literal: the runtime
   * may then sort by key without calling it. Number elements are their own
   * keys; record and class elements pass the capture-free key reader
   * `(elem) => number` both comparator operands apply. Keys the runtime
   * does not order directly (NaN, -0) still sort through the comparator. */
  | "sortValues"
  /** Internal stable comparator sort of a dense array in place: arguments
   * are [comparator, owned]. Returns false, without calling the comparator,
   * when the receiver has holes, storage-level undefined or sparse slots, or
   * is published; the caller then sorts a compacted snapshot. Otherwise the
   * receiver's values are sorted outside it and written back only after
   * success, as the spec's sort writes them, and it returns true. `owned`
   * (a boolean literal) marks a private copy no user code can reach.
   * Optional trailing arguments [order, key] as for sortValues. */
  | "sortDense"
  | "length"
  /** Internal ToNumber(a[index]) for f64-backed arrays: one numeric index,
   * returning the stored number or NaN for a hole/undefined/missing key.
   * Borrows the receiver and never traps on missing values. */
  | "getNumber"
  /** Internal strict equality of two f64/bool/string array slots. Arguments
   * are [left index, right array, right index]; holes and present undefined
   * compare as undefined. Both arrays have the same primitive element type. */
  | "indexEq"
  | "push"
  | "pushSpread"
  | "concatSpread"
  | "unshift"
  | "unshiftSpread"
  | "pop"
  | "indexOf"
  | "includes"
  /** Internal sparse traversal: the first present index at/after start,
   * or length when the remaining positions are holes. */
  | "nextPresent"
  | "join"
  | "slice"
  | "shift"
  | "splice"
  /** One dense copy pass, or one level of flattening into an empty typed
   * result array. The supplied result is borrowed and returned retained. */
  | "flatCopy"
  | "flatOne"
  /** Mutating splice with evaluated insertion items; returns removed slots. */
  | "spliceInsert"
  | "reverse"
  /** Evaluated numeric bounds; same-type fill values stay borrowed. */
  | "copyWithin"
  | "fill"
  | "fillUndefined"
  /** ES2023 copying methods. `toSpliced` receives [start, deleteCount,
   * itemsArray], with omitted arguments completed by the frontend;
   * `with` receives [index, value] and throws Node's catchable RangeError
   * when the relative index is out of range. */
  | "toReversed"
  | "toSpliced"
  /** `.with()` replacement carrying present undefined while retaining the
   * scalar array payload ABI; it has the same catchable index validation as
   * the typed replacement forms. */
  | "withUndefined"
  | "with";

/** Array intrinsics whose runtime implementation can raise a catchable
 * exception (rather than the static tier's deliberate index traps). */
export const MAY_THROW_ARR_METHODS: ReadonlySet<IrArrIntrinsicMethod> = new Set([
  "with",
  "withUndefined",
  "sortValues",
  "sortDense",
  // A join past the maximum string length throws Node's RangeError, and an
  // element's ToString can throw; callers of a helper that joins must keep
  // their exception check.
  "join",
]);

/** Element types whose comparator sort can run in the runtime over raw
 * slots: numbers, and reference-counted values passed to the comparator by
 * pointer. Unions with an undefined arm order undefined last without a
 * comparator call, and checked values have their own ABI; those
 * keep the IR sort helper. */
export function isSortValuesElement(elem: IrType, unionArms?: readonly IrType[]): boolean {
  if (elem.kind === "f64") return true;
  if (elem.kind === "dyn" || elem.kind === "caught") return false;
  if (elem.kind === "union" && (!unionArms || unionArms.some((arm) => arm.kind === "undefinedT")))
    return false;
  return isRefCounted(elem);
}

/** The Map method/property surface (mirrors ambient/scriptc.d.ts) plus the
 * iteration primitives behind the forEach desugar. `forEach` itself is NOT
 * here — like array map/filter/forEach it desugars in the frontend to a
 * synthetic loop function whose body walks the dense entries array with
 * `iterCount`/`iterLive`/`iterKey`/`iterValue` (indices stay stable under
 * callback mutation because the runtime never compacts between
 * `iterEnter`/`iterExit` — live-iteration semantics, Node-exact). The iter*
 * members are compiler-internal: no ambient declaration reaches them. */
export type IrMapIntrinsicMethod =
  /** Internal shallow-copy constructors over builtin collection storage. */
  | "clone"
  | "keySet"
  | "valueSet"
  | "get"
  | "set"
  | "has"
  | "delete"
  | "size"
  | "clear"
  | "iterCount"
  /** The first live index, or iterCount when none is live
   * (scr_map_iter_start). for-of starts its index there. */
  | "iterStart"
  | "iterLive"
  | "iterKey"
  | "iterValue"
  | "iterEnter"
  | "iterExit";

/** The Set method/property surface — Map's minus get/set/iterValue (there
 * is no value slot; `add` fills set's role) plus `add`. `forEach` desugars
 * in the frontend exactly like Map's, over the same iteration primitives —
 * iterKey doubles as the element read (JS's Set forEach passes the element
 * as both `value` and `key`). */
export type IrSetIntrinsicMethod =
  | "clone"
  | "add"
  | "has"
  | "delete"
  | "size"
  | "clear"
  | "iterCount"
  | "iterStart"
  | "iterLive"
  | "iterKey"
  | "iterEnter"
  | "iterExit"
  /** `[...set]` and friends: drain the live entries into a FRESH elem[]
   * in insertion order (tombstones skipped — the same walk the forEach
   * desugar does, folded into one runtime call; no user code runs during
   * the drain, so live-iteration rules are moot). Receiver borrowed;
   * the array is owned (+1), string elements retained into it. */
  | "toArray";

/** The complete string method/property surface (mirrors ambient/scriptc.d.ts).
 * toLowerCase/toUpperCase are the one lre-backed pair (ECMA Default Case
 * Conversion via libunicode's tables — scr_regex.c): their presence sets
 * the regex LINK flag like a regex literal does (moduleUsesRegex).
 * `split` is the STRING-separator form (regex separators are
 * regexIntrinsic): args[0] is the separator and args[1] the numeric limit
 * (an omitted source limit is completed to 2^32-1), result a fresh +1
 * string[] — the empty separator splits per UTF-16 code unit (astral
 * halves become lone surrogates). `padStart`/`padEnd` take (target
 * length, fill) — the frontend completes an omitted fill to " ", Node's
 * default. `trimStart`/`trimEnd` are trim's one-sided halves. */
export type IrStrIntrinsicMethod =
  | "length"
  | "charCodeAt"
  | "charAt"
  | "indexOf"
  | "includes"
  | "startsWith"
  | "endsWith"
  | "slice"
  | "substring"
  | "repeat"
  | "trim"
  | "trimStart"
  | "trimEnd"
  | "split"
  | "padStart"
  | "padEnd"
  | "toLowerCase"
  | "toUpperCase"
  | "normalize"
  // isWellFormed()/toWellFormed(): whether the string holds a lone
  // surrogate, and the copy with each one replaced by U+FFFD.
  | "isWellFormed"
  | "toWellFormed"
  // The string iterator over the WTF-8 bytes: the byte count of a string,
  // and the code-point character that starts at a byte offset (a lone
  // surrogate is a one-unit character). for-of, spread and Array.from of a
  // string walk a byte cursor with them, advancing by the character's
  // byte count; the cursor is always a character start below the count.
  | "byteLength"
  | "cpAtByte";

/** The typed-array/Buffer method surface (bytesIntrinsic). Receiver/arg
 * conventions (validated): `length`/`byteLength` are property reads → f64;
 * `get` takes one f64 index → f64 (trap on any invalid index, like
 * arrayGet — the write side is the bytesSet STATEMENT); `slice` takes
 * 0–2 f64 relative indices (omitted args are OMITTED from `args`, like
 * strIntrinsic — backends fill start 0 / end +Infinity) → a fresh
 * same-elem bytes COPY; `subarray` takes the same 0–2 f64 relative
 * indices → a same-elem VIEW aliasing the receiver's storage (JS's
 * TypedArray.prototype.subarray; Buffer's slice(), subarray's deprecated
 * Node alias, lowers here too — only plain typed arrays' slice copies);
 * `setFrom` (`dst.set(src, offset?)`) takes a
 * same-elem bytes src and an optional f64 offset (omitted = 0) → void,
 * THROWS Node's RangeError on overflow (may-throw seed); `toString` takes
 * one canonical literal encoding arg (the frontend completes omitted or
 * undefined to "utf8"; u8 receivers only) → owned +1 string, never
 * throws; `toStringVar` has the same signature for runtime-valued
 * BufferEncoding arguments, normalizes aliases/case, and throws
 * ERR_UNKNOWN_ENCODING for an invalid cast; the numeric families (u8
 * receivers only) carry their KIND as args[0], always a strLit the
 * backend maps to the runtime's tag: `readNum` [kind, offset] /
 * `writeNum` [kind, value, offset] cover the fixed widths (kind "u8",
 * "i8", then "u16be"/"u16le"-style width+endian tokens through "f64le");
 * `readNumVar` [kind, offset, byteLength] / `writeNumVar` [kind, value,
 * offset, byteLength] are the variable-width read/writeUIntLE family
 * (kind "ube"/"ule"/"ibe"/"ile"). All four THROW Node's RangeErrors on
 * bad values/offsets/byteLengths (may-throw seeds); writes return
 * offset + width. Receivers and args are BORROWED; refcounted
 * results are owned (+1).
 *
 * The DataView surface rides the same node (DataView maps to bytes<u8> —
 * at runtime a borrowed VIEW aliasing its owner's storage, so no aliasing
 * divergence exists): `byteOffset` is a property read → f64 (0 for owners,
 * the view's offset for a DataView); `dataViewNew` (`new
 * DataView(x.buffer, byteOffset?, byteLength?)`) takes the BYTES value x
 * as the receiver (the frontend peels the syntactic `.buffer`) and 0–2
 * f64 args (omitted args OMITTED, like slice) → a fresh bytes<u8> view
 * retaining x's owner, THROWS Node's RangeErrors on bad indices; the
 * `dvGet*` getters take one f64 byte offset plus, on the multi-byte kinds,
 * an optional bool littleEndian (omitted = big-endian, the JS default) →
 * f64, THROWING Node's constant "Offset is outside the bounds of the
 * DataView" RangeError on any bad offset. `dvGetBigUint64Number`/
 * `dvGetBigInt64Number` are the COMPOSED `Number(view.getBigUint64(...))`
 * lowerings — the bare bigint-returning calls are fenced, the wrapped
 * form converts the 8-byte integer to double exactly as Number(bigint).
 * The `dvSet*` setters mirror the getters: [offset, value] plus the
 * optional bool littleEndian on the multi-byte kinds → void, the same
 * constant RangeError on any bad offset; values coerce JS-exactly
 * (integer kinds by modular truncation, Float32 by double→float
 * rounding). No BIG setters exist — bigint arguments never lower. */
export type IrBytesIntrinsicMethod =
  | "buffer"
  | "length"
  | "byteLength"
  | "get"
  | "slice"
  | "subarray"
  /** In-place overlapping copy, [target, start, end] relative indices;
   * returns the receiver (+1). */
  | "copyWithin"
  /** In-place numeric sort, [order]: a numeric literal 0 for the default
   * TypedArray order (NaN last, -0 before +0), or 1 / -1 for a recognized
   * ascending / descending numeric comparator. Returns true when sorted;
   * a comparator order answers false, having written nothing, for a NaN
   * or -0 float element, and the caller sorts through the comparator.
   * Runs no script code. */
  | "sortNumeric"
  /** In-place comparator sort, [comparator]: a `(number, number) =>
   * number` function of at most two parameters, called with the comparison
   * schedule of Node's typed-array sort over a snapshot that is written
   * back after the last comparison. Returns void; a comparator exception
   * propagates and leaves the receiver unwritten. */
  | "sortCompare"
  /** Fresh Uint8Array copying methods. `with` takes [index, value] and
   * throws a catchable RangeError for an invalid relative index. */
  | "toReversed"
  | "with"
  /** Uint8Array.prototype.join(separator), with the omitted separator
   * completed to "," by the frontend. */
  | "join"
  /** Drain numeric typed-array elements into a fresh number[]. Used by
   * array spread and typed-array destructuring rest. */
  | "toArray"
  | "setFrom"
  | "setFromDyn"
  | "toString"
  /** Buffer.toString with a runtime-valued encoding. Same signature as
   * toString, but canonicalizes aliases/case and may throw
   * ERR_UNKNOWN_ENCODING. */
  | "toStringVar"
  | "readNum"
  | "writeNum"
  | "readNumVar"
  | "writeNumVar"
  /** The comparison/search/mutation surface (u8 receivers only; see the
   * runtime contract): `equals` [bytes] → bool (never throws);
   * `compareBuf` [bytes, 0-4 f64 index args — omitted args OMITTED,
   * Node skips their validation] → f64, THROWS; `indexOf`/`lastIndexOf`
   * [bytes needle, f64 align (2 = utf16le's even-offset stride), f64
   * byteOffset?] → f64 and `includes` → bool, never throw (byteOffset
   * coerces; omitted = Node's search-everything default); the *Num
   * flavors take [f64 value, f64 byteOffset?] (the value wraps & 0xFF);
   * `fill` [bytes pattern, 0-2 f64s] / `fillNum`
   * [f64, 0-2 f64s] / `fillStr` [string, strLit enc, 0-2 f64s] → the
   * RECEIVER (+1, chaining), THROW; `copy` [bytes target, 0-3 f64s] →
   * f64 copied count, THROWS; `swap16/32/64` [] → the receiver (+1,
   * in-place), THROW; `writeStr` [string, strLit enc, f64 offset, f64
   * length?] → f64 bytes written, THROWS. */
  | "equals"
  | "compareBuf"
  | "indexOf"
  | "lastIndexOf"
  | "includes"
  | "indexOfNum"
  | "lastIndexOfNum"
  | "includesNum"
  /** TypedArray.prototype.indexOf / lastIndexOf / includes on any element
   * kind: [f64 needle, f64 fromIndex]. indexOf and lastIndexOf compare
   * with strict equality (NaN is never found, -0 matches 0), includes with
   * SameValueZero (NaN is found). An omitted fromIndex is 0, or +Infinity
   * for lastIndexOf (which clamps to the last index). */
  | "indexOfElem"
  | "lastIndexOfElem"
  | "includesElem"
  | "fill"
  | "fillNum"
  | "fillStr"
  /** TypedArray.prototype.fill on NON-u8 receivers: [f64 value, 0-2 f64
   * relative indices] → the RECEIVER (+1, chaining); the value coerces
   * per element kind (the scr_bytes_set discipline), indices clamp like
   * slice, never throws. u8 receivers keep the Buffer fill family above
   * (same observable number-fill result; Buffer's throwing offset
   * validation). */
  | "fillElem"
  | "copy"
  | "swap16"
  | "swap32"
  | "swap64"
  | "writeStr"
  | "byteOffset"
  | "dataViewNew"
  | "dvGetUint8"
  | "dvGetInt8"
  | "dvGetUint16"
  | "dvGetInt16"
  | "dvGetUint32"
  | "dvGetInt32"
  | "dvGetFloat16"
  | "dvGetFloat32"
  | "dvGetFloat64"
  | "dvGetBigUint64Number"
  | "dvGetBigInt64Number"
  | "dvSetUint8"
  | "dvSetInt8"
  | "dvSetUint16"
  | "dvSetInt16"
  | "dvSetUint32"
  | "dvSetInt32"
  | "dvSetFloat16"
  | "dvSetFloat32"
  | "dvSetFloat64";

/** The bytesIntrinsic methods that can raise a catchable error — backends'
 * may-throw analyses seed on these exactly like MAY_THROW_LIB_FNS. */
export const MAY_THROW_BYTES_METHODS: ReadonlySet<IrBytesIntrinsicMethod> = new Set([
  "sortCompare",
  "toStringVar",
  "with",
  "setFrom",
  "setFromDyn",
  "readNum",
  "writeNum",
  "readNumVar",
  "writeNumVar",
  "compareBuf",
  "fill",
  "fillNum",
  "fillStr",
  "copy",
  "swap16",
  "swap32",
  "swap64",
  "writeStr",
  "dataViewNew",
  "dvGetUint8",
  "dvGetInt8",
  "dvGetUint16",
  "dvGetInt16",
  "dvGetUint32",
  "dvGetInt32",
  "dvGetFloat16",
  "dvGetFloat32",
  "dvGetFloat64",
  "dvGetBigUint64Number",
  "dvGetBigInt64Number",
  "dvSetUint8",
  "dvSetInt8",
  "dvSetUint16",
  "dvSetInt16",
  "dvSetUint32",
  "dvSetInt32",
  "dvSetFloat16",
  "dvSetFloat32",
  "dvSetFloat64",
]);

/** The regex operation surface. Receiver/arg conventions (validated):
 * `test` takes a regex receiver and one string arg (bool result); `source`
 * and `flags` are property reads on a regex receiver (owned string result);
 * `replace`/`replaceAll`/`split` take a STRING receiver with args[0] the
 * regex and (for the replaces) args[1] the replacement template — string
 * replacements only, function replacements are checker-rejected (the
 * ambient overloads accept only strings). `replaceAll` THROWS Node's
 * TypeError when the regex lacks /g. For `split`, args[1] is the numeric
 * limit (an omitted source limit is completed to 2^32-1); it THROWS on a pattern with
 * capture groups (JS would splice the captured values into the result) —
 * both catchable: backends' may-throw analyses must seed on these two
 * methods like a `throw`. */
/** `match` takes a STRING receiver with args[0] the regex and produces
 * the PROGRAM-DEPENDENT `string[] | null` union: all whole matches for a
 * global regex, otherwise [whole, ...captures], or null for no match. A
 * NONPARTICIPATING capture holds "" where Node's slot is undefined
 * (SEMANTICS.md divergence). Never throws. */
export type IrRegexIntrinsicMethod =
  | "test"
  | "match"
  /** exec uses the same string-first operands but keeps the g/y
   * lastIndex refusal, independently of global String.match iteration. */
  | "exec"
  /** exec whose result is read only by null tests and constant-index
   * element reads: args[1] is a numeric literal whose bit k marks capture k
   * as read (k < 53). Unmarked captures read as undefined and the result
   * carries no index/input properties; the match, lastIndex transitions
   * and null result are exec's. */
  | "execGroups"
  /** execGroups whose args[2] (a numeric literal, a subset of args[1])
   * marks the captures read only through the regex.groupEquals/
   * groupNumber/groupParseInt libCalls; the runtime may keep those as
   * spans of the subject rather than strings. */
  | "execSpans"
  /** `s.match(re)` read like an execGroups result: a global regex answers
   * match's whole-match array; otherwise execSpans with args[1], args[2]
   * (args[2] is 0 until regex span folding marks lazy captures). */
  | "matchGroups"
  | "lastIndex"
  /** `s.matchAll(re)` — every match as its honest string[] slice (match's
   * rule), drained EAGERLY into a fresh string[][]: the lazy iterator is
   * unobservable across the lowered surface (strings are immutable; the
   * spec clones the regex at the call, so lastIndex games can't reach the
   * drain either). Non-global regexes THROW Node's exact TypeError
   * (catchable — replaceAll's stance). Each row carries its index, input
   * and groups properties. */
  | "matchAll"
  /** matchAll whose rows are read only through their elements
   * (matchAllRowsReadByElements): the rows carry no index, input or
   * groups properties. Same result and throw contract as matchAll. */
  | "matchAllCaptures"
  /** matchAll's companion-index form (the for-of-over-matchAll desugar):
   * args[1] is a number[] the drain ALSO fills with each match's UTF-16
   * start index — the row's `.index`, always present (every drained row
   * matched). Same result and throw contract as matchAll. */
  | "matchAllInto"
  /** matchAllInto whose rows are read only through their elements and the
   * companion index: the rows carry no index, input or groups properties. */
  | "matchAllCapturesInto"
  /** `s.search(re)` — the first match's UTF-16 index, or -1. Symbol.search
   * neither reads nor writes lastIndex (a fresh exec from position 0), so
   * no g/y fence applies: /g is irrelevant and /y anchors at 0 — exactly
   * Node. Never throws. */
  | "search"
  | "source"
  | "flags"
  | "toString"
  | "replace"
  | "replaceAll"
  | "split";

/** Numeric binary ops. The bitwise six (`&`/`|`/`^`/`<<`/`>>`/`>>>`) have
 * JS ToInt32/ToUint32 semantics — operands convert (NaN/±Infinity → 0,
 * truncate, wrap mod 2^32), the operation runs in 32-bit space (shift
 * counts mask to 5 bits), and the result returns to f64 (`>>>` as Uint32,
 * the rest as Int32) — backends emit the scr_bit_* runtime helpers. */
export type IrNumBinOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "%"
  | "**"
  | "&"
  | "|"
  | "^"
  | "<<"
  | ">>"
  | ">>>"
  | "<"
  | "<="
  | ">"
  | ">="
  | "==="
  | "!==";
export type IrStrCmpOp = "<" | "<=" | ">" | ">=";

export type IrExpr =
  /** `spelling` (ask 4's representability input) is the author's SOURCE
   * spelling of a decimal integer literal, present exactly when that
   * spelling does not round-trip f64 (`9007199254740993` reads back as
   * 9007199254740992) — the library integer-boundary check refuses on the
   * spelling, never on the already-rounded value. Round-tripping literals
   * and non-integer spellings carry nothing, so the IR is byte-identical
   * for every program that held its numbers. */
  | { kind: "numLit"; value: number; spelling?: string; type: IrType; loc: SrcLoc }
  | { kind: "strLit"; value: string; type: IrType; loc: SrcLoc }
  /** The singleton namespace token for one compiled or builtin module.
   * `esmNamespace` marks a builtin namespace that the ES module spelling
   * (`import * as ns`, `await import("node:path")`) answers: the value is a
   * module namespace OBJECT, while a require()/default-import/named-import
   * value of the same module is its CommonJS exports object. Node brands
   * only the former as a module namespace (util.types.isModuleNamespaceObject). */
  | { kind: "moduleNsRef"; moduleId: string; type: IrType; loc: SrcLoc; esmNamespace?: true }
  | { kind: "boolLit"; value: boolean; type: IrType; loc: SrcLoc }
  /** An `undefined` or `null` literal; `type` is the matching unit kind.
   * Valid ONLY as the immediate value of a `unionWrap` (the frontend's slot
   * coercion wraps it with the unit arm's tag) — unit types have no
   * standalone runtime value, so a bare unitLit anywhere else is a
   * validator error and an emitter bug. */
  | { kind: "unitLit"; unit: "undefined" | "null"; type: IrType; loc: SrcLoc }
  | { kind: "varRef"; localId: string; type: IrType; loc: SrcLoc }
  /** Numeric operands; comparisons yield bool. `===`/`!==` additionally
   * accept two same-typed arrays: reference identity (pointer compare),
   * matching JS object equality — and two same-typed CLASS VALUES, where
   * the pointer compare IS class identity. */
  | { kind: "bin"; op: IrNumBinOp; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** `~` is JS bitwise NOT: ToInt32 the operand, complement, back to f64. */
  | { kind: "unary"; op: "-" | "!" | "~"; operand: IrExpr; type: IrType; loc: SrcLoc }
  /** `x++` / `x--` / `++x` / `--x` in EXPRESSION position over an f64 local
   * or module global: reads the binding, writes the binding ±1, and yields
   * the OLD value (postfix, prefix=false) or the NEW value (prefix=true) —
   * JS-exact for typed-number receivers (no ToNumber coercion can be
   * observed). Statement-position ++/-- keeps its historic `assign`
   * desugar; this node exists for value positions (`arr[i++]`, `{ index:
   * jobIndex++ }`). Type is always f64. */
  | { kind: "incDec"; op: "+" | "-"; prefix: boolean; localId: string; type: IrType; loc: SrcLoc }
  /** `--obj.f` / `obj.f++` in EXPRESSION position over a CLASS field: one
   * receiver evaluation, read-modify-write of the field, yielding the OLD
   * (postfix) or NEW (prefix) value — countdown.js's `if (--this.limit ===
   * 0)`. f64 fields compute in place (JS-exact); fieldDyn marks a
   * CHECKED-DYNAMIC field (a JS implicit-any ctor assignment): the number
   * validates OUT of the box (dynCheck's catchable TypeError on
   * non-numbers — the documented dyn arithmetic stance, instead of an
   * implicit ToNumber), computes, and boxes back into the slot (old box released
   * after the unlink, like fieldSet). Type is always f64. */
  | {
      kind: "fieldIncDec";
      op: "+" | "-";
      prefix: boolean;
      obj: IrExpr;
      className: string;
      field: string;
      fieldDyn: boolean;
      type: IrType;
      loc: SrcLoc;
    }
  /** `x = e` in EXPRESSION position over a local or module global: evaluates
   * `value` once, writes the binding, and yields the assigned value — JS
   * evaluation order (`while ((idx = s.indexOf("\n")) !== -1)`). The type is
   * the binding's type (the frontend coerces the RHS into it, exactly like
   * statement-position `assign`). Statement position keeps the `assign`
   * statement; this node exists for value positions. */
  | { kind: "assignExpr"; localId: string; value: IrExpr; type: IrType; loc: SrcLoc }
  /** JS ToBoolean: f64 is false iff 0, -0, or NaN; string is false iff empty;
   * dyn asks its runtime kind. The other operand form is a UNION — the ARM
   * value's ToBoolean via a per-union interned helper (unit arms false;
   * f64/string/bool arms per-value; ref arms — arrays, records, objects,
   * functions, maps, sets, promises, ... — always true). Result is bool. */
  | { kind: "toBool"; operand: IrExpr; type: IrType; loc: SrcLoc }
  /** Distinct from `bin`: short-circuits, and has JS value semantics — the
   * result is the deciding operand itself (`a && b` ≡ `toBool(a) ? b : a`),
   * not a bool. Operands and result share one kind: f64, string, bool, or
   * one UNION type (the deciding test is the union's per-arm ToBoolean; the
   * frontend pre-coerces plain arm operands into the union, so both sides
   * arrive union-typed). */
  | { kind: "logical"; op: "&&" | "||"; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  | { kind: "strConcat"; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  | { kind: "strEq"; negated: boolean; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** String ordering in ECMAScript's UTF-16 code-unit order. */
  | { kind: "strCmp"; op: IrStrCmpOp; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** f64|bool → string, JS-exact (Number::toString / "true"/"false").
   * Union operands dispatch through the per-union ToString helper (arms
   * fenced to unit/string/f64/bool by the frontend); a CAUGHT operand is
   * `String(e)` over the exception snapshot (scr_caught_to_string). */
  | { kind: "toString"; operand: IrExpr; type: IrType; loc: SrcLoc }
  /** Lazily-branched conditional: exactly one arm evaluates. */
  | { kind: "ternary"; cond: IrExpr; then: IrExpr; else_: IrExpr; type: IrType; loc: SrcLoc }
  /** Nullish coalescing `a ?? b` — `logical`'s lazily-branched shape with
   * the left's runtime TAG against its unit arms as the test instead of
   * ToBoolean (JS-exact: ONLY null/undefined take the right side — 0, "",
   * and false do not). `left` is a unit-armed union; `right` evaluates
   * lazily, only when the tag IS a unit arm, and has the node's type.
   * Exactly two result shapes exist (frontend-enforced, validated):
   * pass-through — `type` equals `left.type` and the non-unit left value is
   * the result box itself — and narrowed — the union has ONE non-unit arm,
   * `type` equals it, and the payload is extracted unionNarrow-style (+1
   * for ref kinds) under the checker's proof that the tag matches. Unions
   * with several non-unit arms narrowing to a sub-union are fenced. */
  | { kind: "nullish"; left: IrExpr; right: IrExpr; type: IrType; loc: SrcLoc }
  /** `u || d` where u is a union and the checker types the RESULT as u's
   * single non-unit arm (`value || null`-style picks resolved to a plain
   * default: `marker() || "default"`): evaluate u exactly ONCE, ToBoolean
   * of the ARM value (the per-union truthy helper — unit arms falsy,
   * ""/0/NaN/false falsy, object arms truthy), extract the arm when
   * truthy (+1 for ref kinds — the only truthy values live in that arm),
   * evaluate d lazily otherwise. JS value semantics exactly; `nullish`'s
   * sibling with truthiness in place of the unit-tag test.
   *
   * `retag` widens that to the case where the checker types the result as
   * ANOTHER UNION (`process.env.X || null` is `string | null`; `||
   * 3000` is `string | number`): `type` is then that union and the truthy
   * side hands the whole left box to the named union→union retag helper
   * instead of extracting one arm, so u may have any number of non-unit
   * arms. The helper's stranded-unit-arm throw is unreachable here BY
   * CONSTRUCTION — the truthiness test has already ruled those arms out,
   * which is exactly why the left cannot be coerced eagerly into a target
   * the checker built by DROPPING them. The helper consumes its argument
   * (the ordinary call convention), so the truthy side must not also
   * release the left. */
  | { kind: "orDefault"; left: IrExpr; right: IrExpr; retag?: string; type: IrType; loc: SrcLoc }
  /** Optional chaining `a?.b` / `a?.m(...)` / `f?.()` / `a?.[i]` — the
   * `nullish` test inverted: `receiver` is a unit-armed union with at least
   * one non-unit arm, evaluated exactly once; when its runtime tag is a
   * unit arm the result is the interned undefined arm of `type` (JS-exact:
   * a null receiver still yields undefined) and `body` never evaluates —
   * argument side effects included. Otherwise the receiver binds
   * to `id` (read via chainRecv inside `body`, +1 per read for ref kinds)
   * and `body` produces the result: `type` when non-void (an
   * undefined-armed union; the frontend pre-wraps the member value into
   * it), or nothing (`type` void — the `cb?.()` statement form, where the
   * checker's `void | undefined` maps to void). */
  | { kind: "optChain"; id: string; receiver: IrExpr; body: IrExpr; type: IrType; loc: SrcLoc }
  /** The narrowed receiver inside an enclosing optChain's `body`, by the
   * chain's `id` — typed as the single non-unit arm when there is one,
   * or as the original union when there are several (the body can retag
   * it to the present sub-union). Each read is
   * +1 for ref kinds (a borrowed bind temp backs it). Valid nowhere else
   * (validated against the active-chain stack). */
  | { kind: "chainRecv"; id: string; type: IrType; loc: SrcLoc }
  /** String method/property with UTF-16 (JS-exact) index semantics. Optional
   * arguments are OMITTED from `args` (never encoded as non-finite literals —
   * the IR must stay JSON-safe); backends fill the defaults: indexOf position
   * 0, slice start 0, slice end +Infinity. */
  | {
      kind: "strIntrinsic";
      method: IrStrIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** A regex literal `/ab+c/gi`. `pattern` is the text between the slashes
   * exactly as written (escapes UNprocessed — the regex engine parses them),
   * `flags` the trailing flags in getter order (alphabet fenced to gimsuvy by
   * the frontend). Backends intern ONE immortal static per (pattern, flags)
   * pair — like string literals, so repeated evaluation is free and
   * `re === re` would hold — and compile the pattern lazily at first use
   * (a pattern the engine rejects aborts with a clear message; Node throws
   * SyntaxError at parse time — documented divergence). Result is +1 (a
   * no-op retain on the immortal). */
  | { kind: "regexLit"; pattern: string; flags: string; type: IrType; loc: SrcLoc }
  /** The strings object of a tagged template `tag\`a${x}b\`` — the COOKED
   * span texts. `key` is a per-SITE identity (the spec canonicalizes the
   * template object per template-literal occurrence, so two sites with
   * identical text are DISTINCT objects while one site evaluated twice is
   * the SAME object — the memoizing-tag idiom): backends intern ONE
   * immortal static string array per key, like regex literals. `type` is
   * always string[]. Result is +1 (a no-op retain on the immortal).
   * Divergences live at the frontend: the array is not frozen (a tag
   * mutating its readonly parameter would diverge — tsc rejects the
   * spelling) and `.raw` does not exist on it (reads fence by name;
   * String.raw itself lowers separately, splicing raw text directly). */
  | { kind: "templateStrings"; key: string; cooked: string[]; type: IrType; loc: SrcLoc }
  /** A regex operation (see IrRegexIntrinsicMethod for the surface and the
   * receiver/arg conventions). The receiver and args are BORROWED;
   * string/array results are owned (+1). `replaceAll` and `split` MAY THROW
   * catchable TypeErrors (backends seed their may-throw analyses on them);
   * `test` on a g/y-flagged regex aborts at runtime (the frontend rejects
   * the literal-receiver cases it can see at compile time). */
  | {
      kind: "regexIntrinsic";
      method: IrRegexIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Array literal `[a, b, c]`, spreads included (`[...xs, b]`). `type` is
   * the array type; every element's type is `type.elem` EXCEPT positions
   * listed in `spreads`, whose expressions are same-typed ARRAYS copied
   * element-by-element at construction (JS-exact: a fresh array, source
   * untouched). Allocates; the result is owned (+1); ownership of
   * refcounted plain elements MOVES into the array, spread sources are
   * BORROWED (their elements copy in retained). `capacity` is an optional
   * dense-storage hint for an empty literal that statements fill right
   * away; it has no observable effect. */
  | {
      kind: "arrayLit";
      elems: IrExpr[];
      spreads?: number[];
      capacity?: number;
      type: IrType;
      loc: SrcLoc;
    }
  /** Mapper-less `Array.from({ length: n })` — a length-n array of ABSENT
   * slots: unions carrying an undefined arm hold the interned undefined
   * instance (reads are JS-exact), every other refcounted element kind
   * holds NULL — a slot that MUST be assigned before it is read (the
   * pMap/allSettled fill-by-index pattern; reads of unassigned slots trap
   * where Node yields undefined — SEMANTICS.md 46). Scalar elements have
   * no absent value and are fenced by the frontend. The bound is ToLength
   * via the `i <= n - 1` loop form (fractions truncate; negative/NaN give
   * an empty array). Allocates; the result is owned (+1). */
  | { kind: "arrayNewLen"; length: IrExpr; type: IrType; loc: SrcLoc }
  /** Element read `a[i]`. Index is f64; the low-level accessors require a
   * proven present slot and trap on a hole. For refcounted elements the result
   * is a fresh owned (+1) reference. `inBounds: true` asserts
   * `0 <= i < a.filled` (dense, hole-free prefix) under `checked-facts`. */
  | { kind: "arrayGet"; arr: IrExpr; index: IrExpr; type: IrType; loc: SrcLoc; inBounds?: true }
  /** Presence query for an array index. Invalid/non-index keys and holes
   * answer false without reading the slot; present undefined answers true.
   * The ordinary-read lowering must use arrayState before selecting its
   * undefined arm. */
  | { kind: "arrayHas"; arr: IrExpr; index: IrExpr; type: IrType; loc: SrcLoc }
  /** Array slot state as f64: HOLE=0, VALUE=1, UNDEFINED=2. */
  | { kind: "arrayState"; arr: IrExpr; index: IrExpr; type: IrType; loc: SrcLoc }
  /** Row `index` of a column of constants the program image holds. The
   * literal-table pass (ir/literal-tables.ts) builds the rows of a large
   * literal in a counted loop and reads each constant that differs between
   * rows with one of these. The column is `numbers` for an f64 cell and
   * `strings` for a string cell; exactly one is present. `index` is an
   * integer in [0, column length), which only that pass's loop counter
   * guarantees, so nothing else may create the node. Reads only: allocates
   * nothing and never throws, and a string is an immortal literal. */
  | {
      kind: "constCell";
      numbers?: number[];
      strings?: string[];
      index: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** Array method/property on an array receiver: `length` (f64), `push`
   * (VARIADIC like JS — zero or more elem-typed args; every argument
   * evaluates before any appends, then each appends in order; returns the
   * new length as f64, the unchanged length for the zero-argument call —
   * ownership of refcounted args MOVES into the array), `pushSpread` (`a.push(...src)`:
   * one arg of the RECEIVER's own array type, BORROWED — its elements
   * append in order, count snapshotted first so `a.push(...a)` duplicates
   * exactly like JS; returns the new length), `unshift` (the matching
   * variadic front insertion; all arguments evaluate before mutation and
   * ref ownership moves in), `unshiftSpread` (one borrowed same-typed array,
   * with self-spread snapshot semantics), `pop` (returns `elem | undefined`
   * and leaves an empty array unchanged; ownership moves OUT to the caller), `indexOf` (one
   * elem-typed arg, BORROWED; strict equality — NaN never matches; → f64),
   * `includes` (one elem-typed arg, borrowed; SameValueZero — NaN DOES
   * match; → bool), `join` (one string arg, borrowed; f64/bool/string
   * elements only — validated; → owned string), `shift` (zero args; JS
   * shift exactly — undefined on an empty array, else the first element
   * out with the tail sliding down; the result type is the interned
   * `elem | undefined` union — union ELEMENTS are frontend-fenced, so the
   * arms never collide; ref ownership moves out into the box), and
   * `splice` (the REMOVAL forms only — one or two f64 args, Node's
   * relative/clamped start and clamped count, an omitted count removes to
   * the end [backends fill +Infinity, the slice convention]; the result is
   * a fresh +1 array of the removed elements IN ORDER, their ownership
   * MOVED from the receiver; insertion forms are frontend-fenced), and
   * `reverse` (zero args; swaps the receiver's slots in place and returns
   * the same array identity as an owned reference). */
  | {
      kind: "arrIntrinsic";
      method: IrArrIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Typed-array / Buffer construction — `new Uint8Array(x)`,
   * `Buffer.from(u8 | number[])`, `Buffer.alloc(n)`. `type` is the bytes
   * type; the SOURCE's static type picks the form:
   * - null — `new Uint8Array()`: a fresh zero-length buffer. Never throws.
   * - f64 — a zero-filled buffer of that length (ToIndex: NaN → 0,
   *   truncate; a negative/huge result THROWS Node's "Invalid typed array
   *   length" RangeError catchably — backends' may-throw analyses seed on
   *   bytesNew with a non-bytes, non-array source).
   * - bytes — an independent, element-coerced COPY. Never throws.
   * - array of f64 — a per-element-coerced copy (ToUint8/ToUint32/float).
   *   Never throws.
   * - dyn — checked native input; can throw on invalid lengths/coercion.
   *   `from` selects TypedArray.from's iterable/array-like semantics instead
   *   of constructor length coercion (notably for strings and numbers).
   * The source is BORROWED; the result is owned (+1). */
  | { kind: "bytesNew"; source: IrExpr | null; from?: true; type: IrType; loc: SrcLoc }
  /** Typed-array/Buffer method or property on a bytes receiver — see
   * IrBytesIntrinsicMethod for the surface and conventions. Methods in
   * MAY_THROW_BYTES_METHODS raise catchable RangeErrors (may-throw
   * seeds); `get` traps on an invalid index unless `invalidNaN` is set,
   * in which case the invalid read answers NaN without touching storage
   * (the numeric view of Node's undefined; ordinary reads test the index
   * first and answer undefined itself). */
  | {
      kind: "bytesIntrinsic";
      method: IrBytesIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
      invalidNaN?: true;
    }
  /** `new Map<K, V>()` — allocate an empty map. `type` is the map type
   * (key/value fences already enforced by the frontend); the result is
   * owned (+1). `seed` carries the entries of the SUPPORTED seeded form —
   * `new Map([[k, v], ...])`, an array literal of pair literals at the
   * construction site — lowered pairwise (each key K-typed, each value
   * V-typed, source order; a repeated key overwrites like set()). The
   * entries array itself never exists at runtime: backends construct the
   * empty map and set() each pair. Tuple-array VALUE seeds desugar in the
   * frontend to a construct-and-set loop (lowerMapSeedArrayNew) and never
   * reach this node; other argument shapes (iterables, another Map) stay
   * frontend-fenced. */
  | { kind: "mapNew"; seed?: { key: IrExpr; value: IrExpr }[]; type: IrType; loc: SrcLoc }
  /** Map method/property on a map receiver (`type` of the receiver is the
   * map; K/V below are its key/value types): `get` (one K arg, borrowed →
   * the interned `V | undefined` union, owned +1 — the undefined arm is the
   * miss; because `undefined` sorts LAST in canonical arm order, a union V
   * keeps its tags and the stored box IS the result), `set` (K borrowed,
   * V moves in; replacing releases the old value; → void — the ambient
   * declares void, not the JS `this`, so chaining is a type error), `has`
   * (K borrowed → bool, SameValueZero), `delete` (K borrowed → bool;
   * releases the entry), `size` (→ f64 live count), `clear` (→ void), and
   * the desugar-internal iteration primitives: `iterCount` (→ f64, dense
   * entries INCLUDING tombstones — re-read each pass so callback appends
   * are visited), `iterLive` (f64 index → bool), `iterKey` (f64 index → K,
   * +1 for strings), `iterValue` (f64 index → V, +1 for ref kinds),
   * `iterEnter`/`iterExit` (→ void, bracket a forEach loop: no compaction
   * while the depth is nonzero). The receiver is borrowed. */
  | {
      kind: "mapIntrinsic";
      method: IrMapIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** `new Set<T>()` — allocate an empty set. `type` is the set type (the
   * element fence already enforced by the frontend); the result is owned
   * (+1). `seed` is one borrowed array whose elements add() in order
   * (duplicates collapse, first insertion position wins, SameValueZero).
   * The frontend materializes supported non-array seeds, including Sets,
   * strings, tuples, and collection iterators, before constructing this IR. */
  | { kind: "setNew"; seed?: IrExpr; type: IrType; loc: SrcLoc }
  /** Set method/property on a set receiver (`type` of the receiver is the
   * set; T below is its element type): `add` (one T arg, borrowed — the
   * runtime retains stored strings; → void, the JS `this` result is
   * frontend-fenced like Map set's chaining), `has`/`delete` (T borrowed →
   * bool, SameValueZero), `size` (→ f64 live count), `clear` (→ void), and
   * the desugar-internal iteration primitives with mapIntrinsic's exact
   * contract — `iterKey` reads the ELEMENT (f64 index → T, +1 for
   * strings); there is no iterValue. The receiver is borrowed. */
  | {
      kind: "setIntrinsic";
      method: IrSetIntrinsicMethod;
      receiver: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Call of a user function declared in this module, by name. */
  | { kind: "call"; callee: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** Direct call of a manifest-bound native C symbol. Arguments are
   * borrowed (native code may inspect but never retain string/bytes
   * pointers); scalar results return by value. The import's ABI signature
   * lives once on IrModule.ffiImports and the validator checks this call
   * against it. Native code is outside scriptc's exception protocol: it
   * must return normally and must not retain or mutate borrowed storage. */
  | { kind: "ffiCall"; import: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** Closure creation: a function value over `fnName` (a module function),
   * capturing the listed boxed locals of the CREATING function (localIds,
   * in the callee's captures[] order). The result is owned (+1); the closure
   * itself retains each captured box. A reference to a top-level declared
   * function lowers to a zero-capture closure — backends must intern that
   * case so `f === f` is true (JS function identity). `adapts` marks a
   * signature adapter: captures[0] holds the function it forwards to, and
   * the new closure takes that function's identity (JS sees one function,
   * so `===`, SameValue and searches compare identity roots). An adapter
   * whose captures[0] is checked-dynamic holds a boxed function and is a
   * checked adapter: boxing the closure answers that boxed function
   * itself, so untyped code calls the original. `length` is
   * the function's own `length` where the type's parameter list does not
   * give it: a function literal lowered with the parameter list of the slot
   * it is written into receives the slot's remaining arguments in
   * parameters it never declared, and a method value takes the parameter
   * list of the slot its class inherits. On an interned closure every
   * mention carries the same length. */
  | {
      kind: "closure";
      fnName: string;
      captures: string[];
      adapts?: true;
      length?: number;
      type: IrType;
      loc: SrcLoc;
    }
  /** Indirect call of a func-typed value. Args follow `call`'s convention
   * (callee owns its params, callers pass +1). The callee expression is an
   * ordinary owned temp, released at statement end. receiver supplies the
   * call-time this value; absence means undefined. Evaluate callee, receiver,
   * then args, and restore the ambient receiver before unwinding. */
  | {
      kind: "callValue";
      callee: IrExpr;
      receiver?: IrExpr;
      args: IrExpr[];
      /** The program wrote this call through `any`: the callee is a binding
       * declared `any` that lowering knows holds a function, and an untyped
       * argument is checked here against that function type's parameter.
       * The source claims nothing about the argument, so where the callee
       * is a view (function-views.ts) the check belongs to the function the
       * view forwards to. */
      untyped?: true;
      type: IrType;
      loc: SrcLoc;
    }
  /** Whether the function value `value` is a view of another function
   * value. With `adapter`, the view a signature adapter makes: `adapter`
   * names that adapter's body, the code of an `adapts` closure, whose
   * captures[0] is the function it forwards to. With `adapter` null, the
   * view the checked-dynamic function boundary makes (a `dynCheck` of a
   * callable into a function type), whose captures[0] is the checked-dynamic
   * callable. Reads the closure's code pointer or its kind and nothing
   * else. A consumer that hands a function more arguments than the value's
   * type has asks this first, and starts from the function instead of from
   * the view (function-views.ts). */
  | { kind: "viewOf"; value: IrExpr; adapter: string | null; type: IrType; loc: SrcLoc }
  /** What the view `value` forwards to (+1): captures[0] of the closure,
   * the function of type `type` for a signature adapter's view and the
   * checked-dynamic callable for the boundary's. Valid only where `viewOf`
   * with the same operands answered true. */
  | { kind: "viewSource"; value: IrExpr; adapter: string | null; type: IrType; loc: SrcLoc }
  /** The currently-executing closure, as a value (+1). Valid only inside a
   * lifted function. Exists so a named nested function can recurse on itself
   * WITHOUT capturing its own binding — a box holding its own closure would
   * be a reference cycle, which naive RC can never free. */
  | { kind: "selfRef"; type: IrType; loc: SrcLoc }
  /** `yield e` — only inside generator functions (validated). Stores the
   * operand in the generator's out-slot (moved in, typed `yieldT`; null =
   * `yield;`, the undefined arm — the frontend guarantees yieldT admits
   * it) and switches back to the resumer; the expression's value is the
   * NEXT `.next(v)` argument (typed `nextT`, +1 for refcounted kinds).
   * MAY-THROW SEED: a consumer `.throw(e)` surfaces here as the pending
   * exception (catchable by the body's own try/catch), and `.return(v)`
   * as the GENRET sentinel — pending like an exception, it unwinds
   * through finally blocks but must NOT be taken by catch handlers
   * (backends emit a sentinel re-unwind prologue at catch entry inside
   * generator bodies; scr_exc_genret_pending answers it). `delegated`:
   * only as the `arg` of a `delegate` genResume, which reads the resumed
   * value and handles a pending throw or return; the yield itself is VOID. */
  | {
      kind: "yieldExpr";
      value: IrExpr | null;
      awaited?: true;
      delegated?: true;
      captureCompletion?: { returnType: IrType };
      type: IrType;
      loc: SrcLoc;
    }
  /** One consumer resume of a generator: `g.next(arg)`, `g.return(arg)`,
   * `g.throw(arg)`, and the for-of/yield* desugars. `gen` is a borrowed
   * generator-typed temp. `arg` is the sent value (moves in): next's
   * TNext (null = valueless resume — only when nextT is the undefined
   * unit or dyn), return's TReturn (null = `.return()`, the undefined
   * done-value), throw's payload (any throwable type — the throw
   * statement's operand contract). Result is the interned IteratorResult
   * record `{ done: bool, value: V }` (+1) where V is the canonical union
   * of yieldT, retT (when it carries a value), and undefined — collapsed
   * when one member survives. Semantics per mode on an UNSTARTED /
   * SUSPENDED / DONE generator: next runs the body to its next
   * suspension or completion / return completes without running the body
   * unless suspended (then the GENRET unwind runs finallys; a finally
   * yield answers done:false and parks the return value) / throw on a
   * non-suspended generator marks it done and re-throws at the call site.
   * Sync generators return that record directly and propagate body errors
   * synchronously. Async generators return Promise<record>; requests queue,
   * and body errors reject the corresponding promise.
   *
   * Three record-free modes serve the compiler's own drives of a sync
   * generator (for-of, spread, yield*), which read only `done` and then the
   * yielded value: `step` is a valueless next() answering `done` (BOOL;
   * throws like next); `value` moves the yielded value out, typed as the
   * yield channel (valid only right after a `step` or `delegate` that
   * answered false; never throws), or the completion value typed as the
   * return channel (once a `delegate` answered true); `close` is a valueless return() whose result is dropped
   * (IteratorClose; VOID; throws like return). All three have a null
   * `arg`.
   *
   * `delegate` drives a sync generator from a `yield*` in a sync generator
   * body. With a null `arg` it is the delegation's first resume: a
   * valueless next() on any next channel (a suspended delegate whose next
   * channel is typed throws an SC1071 fence error instead). Otherwise `arg`
   * is a `delegated` yieldExpr, and once the body resumes, the consumer's
   * next(v), return(v), or throw(e) passes to the delegate; the body
   * itself unwinds only on a delegate exception or when the delegate
   * completes a forwarded return(). The delegate's next channel is
   * undefined, dyn, or the body's own. The result is the delegate's
   * IteratorResult record, or BOOL `done` for a record-free drive (then
   * `value` reads a yielded value or the completion; an empty completion
   * on a valued return channel throws an SC1071 fence error). */
  | {
      kind: "genResume";
      mode: "next" | "return" | "throw" | "step" | "value" | "close" | "delegate";
      gen: IrExpr;
      arg: IrExpr | null;
      /** The answer as a checked value: the record `rawResult.record` (the
       * record this resume builds) converted to dyn — except that a
       * suspension the body reached through `yield*` over a checked iterator
       * answers the DELEGATE's own IteratorResult object, the object the
       * delegation loop parked for this resume. 15.5.5 hands that object
       * through unchanged, so an untyped consumer sees the same object, its
       * extra properties and all; a typed consumer keeps the record, since
       * its result type IS the record. Valid only for the record-answering
       * modes (next, return, throw) of a sync generator, with `type` DYN and
       * `rawResult.record` the record `type` would otherwise be. */
      rawResult?: { record: IrType };
      type: IrType;
      loc: SrcLoc;
    }
  /** Await a promise: parks the current fiber until it settles; a rejected
   * promise re-throws into the awaiter (may-throw seed). Result is the
   * promise's inner value (+1 for refcounted kinds). Only inside async fns.
   * `adopt`: the operand of `return` in an async (non-generator) function.
   * JS resolves the function's promise with the returned promise, which
   * adopts its settlement through a then job: one microtask turn before
   * the await proper. Any enclosing finally runs first, and a rejection
   * leaves the function without reaching its catch handlers. */
  /** `unobserved` marks an internal await (the module-namespace mapper):
   * it extracts the settlement without marking the promise handled, so the
   * program still sees an unhandled rejection it never awaited. */
  | { kind: "awaitExpr"; value: IrExpr; type: IrType; adopt?: true; unobserved?: true; loc: SrcLoc }
  /** Await of a promise-or-absent union (`Promise<T> | undefined`, the
   * mapped `Promise<T> | void`): `value` is a union whose arm `promiseTag`
   * is a promise and whose other arms are all units. The promise arm awaits
   * like awaitExpr (parks, re-throws rejections — may-throw seed); a unit
   * arm takes exactly ONE microtask hop (JS: await of a non-thenable) and
   * yields itself. `type` is void when the promise's inner is void and the
   * only unit arm is undefined; otherwise the interned union of the inner
   * type and the unit arms (+1). Only inside async fns. */
  | { kind: "awaitUnionExpr"; value: IrExpr; promiseTag: number; type: IrType; loc: SrcLoc }
  /** `new Promise<T>((resolve) => ...)`: creates a pending promise and runs
   * the executor synchronously with a resolve closure; an executor throw
   * rejects the promise (JS-exact). Result +1.
   * `resolves`: the resolve function runs the promise resolution procedure:
   * a promise it is given is adopted, and from then on neither resolving
   * function nor a throw of the executor changes the promise. On a promise
   * of a checked-dynamic value the resolve function asks each value the
   * static types do not prove plain. On a typed promise the resolve function
   * is the fulfilling one, sharing its target with the reject function, and
   * the executor hands it a promise through `promise.adopt` where the
   * value's static type has a promise arm. */
  | { kind: "newPromise"; executor: IrExpr; resolves?: true; type: IrType; loc: SrcLoc }
  /** `Promise.withResolvers<T>()`: a pending promise plus its runtime
   * resolve/reject closures (the newPromise pieces without an executor),
   * assembled into the record `{ promise, resolve, reject }` — `type` is
   * that record; the shape's promise field carries T, resolve is
   * (T) => void (() => void for void T), reject is (%Error) => void.
   * Result +1; never throws. The resolve function of a promise of a
   * checked-dynamic value runs the promise resolution procedure, as a
   * newPromise with `resolves` does: its callers are not known here. */
  | { kind: "promiseWithResolvers"; type: IrType; loc: SrcLoc }
  /** `new C(args)`: allocate (fields zeroed), then call `%C.constructor`
   * with the new object as arg 0 (retained — the ctor owns and releases its
   * `this` param like any callee). Result is owned (+1). */
  | { kind: "new"; className: string; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** The class itself as an owned value. `captures` creates fresh identity
   * and retains the named boxes; absent captures use an immortal template.
   * The frontend notes an edge to `%className.constructor` at
   * every classRef, so a value's construct thunk always has a constructor
   * to call; backends emit class objects (and thunks) for exactly the
   * classes some classRef in the module names. */
  | { kind: "classRef"; className: string; type: IrType; loc: SrcLoc; captures?: string[] }
  /** `new X(args)` through a class VALUE: call the class object's
   * construct thunk. `callee` is classval-typed; args are completed
   * against `%<callee.className>.constructor`'s ABI — sound because every
   * legal classval flow preserves the constructor ABI (the upcast rule) —
   * and follow `call`'s ownership (callee owns, +1 in). `type` is
   * `object:<callee.className>` (a runtime descendant rides the ordinary
   * upcast story); result owned (+1). May throw whenever constructors may
   * (backends treat it like an indirect call). */
  | { kind: "newValue"; callee: IrExpr; args: IrExpr[]; type: IrType; loc: SrcLoc }
  /** `x instanceof X` with a DYNAMIC right-hand side (a classval-typed
   * value): the preorder-interval check with the interval loaded from the
   * class object — `vt(x)->pre` within `[X->pre, X->post]`. The frontend
   * emits this only when the operand's static class and the target
   * classval's class are both hierarchy members (the operand carries a
   * vt; a standalone target has exactly one possible runtime value and
   * folds statically instead). Operands borrowed; result bool. */
  | { kind: "instanceOfValue"; value: IrExpr; classValue: IrExpr; type: IrType; loc: SrcLoc }
  /** Implicit widening of a derived-class value into a base-class slot
   * (`type` is the base; the operand's class is a strict descendant).
   * Prefix layout makes this a pointer reinterpret: SAME object, no RC
   * traffic — ownership of the operand transfers to the result. Also
   * widens CLASS VALUES (`classval:D` into `classval:C`): the identical
   * pointer, type-only — legal exactly when D strictly descends from C
   * AND the two constructors' completed ABIs are equal (param-wise
   * typeEquals; validator-enforced), the invariant `newValue` completion
   * rests on. Function values may also widen a nominal class return with
   * identical parameter/rest types: the closure identity and pointer-return
   * ABI remain unchanged. */
  | { kind: "upcast"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Implicit widening of a promise value into a VOID-promise slot (an
   * inferred Promise<never>/Promise<void> return whose body built a
   * concrete-inner promise — `return Promise.reject(value)` typed
   * promise<dyn>). One C representation (ScrPromise*), so this is a
   * type-only reinterpret: awaiting through the slot ignores the
   * fulfillment payload (scr_await_void) and rejections flow untyped.
   * Ownership of the operand transfers to the result, like upcast. */
  | { kind: "promiseVoidWiden"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Narrowing of a base-class value to a subclass (`type` is the
   * subclass). The frontend emits this only where tsc's control-flow
   * narrowing has already proven the dynamic class (an `instanceof` guard),
   * like unionNarrow. Backends verify the class once and trap on a mismatch
   * (a compiler bug or a lying type predicate or assertion function), then
   * reinterpret the pointer with ownership transferring like upcast. */
  | { kind: "downcast"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** `x instanceof C` where x's static class and C are both in extends-
   * hierarchies: an O(1) preorder-interval check against the vtable the
   * value carries (`C.pre <= vt(x)->pre <= C.post`). Statically-decided
   * cases (standalone classes, and always-true/unrelated combinations)
   * never reach the IR — the frontend folds them. The operand is borrowed;
   * the result is a plain bool. */
  | { kind: "instanceOf"; value: IrExpr; className: string; type: IrType; loc: SrcLoc }
  /** Method call that must dispatch on the receiver's DYNAMIC class:
   * `className` is the receiver's static class, `args[0]` the receiver
   * (typed exactly `object:className`), and some strict subclass overrides
   * `method` — the backend calls through the vtable slot of the method's
   * root-most declaring class. Monomorphic calls (no override reachable
   * from the static class) stay ordinary `call` nodes — whole-program
   * devirtualization is the frontend's job. Ownership follows `call`:
   * callees own their params, callers pass +1.
   *
   * `targets`, when present, is the closed set of classes whose OWN
   * declaration of `method` can run here: the frontend enumerated every
   * class that may be instantiated below `className` (devirtualize.ts) and
   * found a few distinct implementations. The backend then compares the
   * loaded slot against those implementations and calls them directly
   * (inlinable), with no indirect fallback. */
  | {
      kind: "virtualCall";
      className: string;
      method: string;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
      targets?: string[];
    }
  /** Field read `obj.f`. Refcounted fields come out retained (+1), unless
   * `take: true` atomically moves the pointer out and writes NULL back into
   * the nullable field without touching any reference count. */
  | {
      kind: "fieldGet";
      obj: IrExpr;
      className: string;
      field: string;
      type: IrType;
      loc: SrcLoc;
      take?: true;
    }
  /** Record literal `{ a: 1, b: "x" }`. `type` is the record type; `fields`
   * are in SOURCE order (JS evaluates property values in source order) and
   * cover the shape's fields exactly once each (validated — a source literal
   * omitting OPTIONAL fields reaches the IR already completed: the frontend
   * appends the wrapped undefined arm for each omitted one). Allocates
   * (fields zeroed) and returns owned (+1); ownership of refcounted field
   * values MOVES into the record. */
  /** Entries flagged `overflow` are UNDECLARED keys of an index-signature
   * shape (their values have the shape's indexValue type — dyn included);
   * they insert into the overflow map in list order, interleaved with the
   * declared writes (one list keeps JS source-order evaluation). */
  /** `nullProto` (index-signature shapes only) gives the record a null
   * prototype, as Object.groupBy's result has (recordNullProto reads it). */
  | {
      kind: "recordLit";
      fields: { name: string; value: IrExpr; overflow?: true }[];
      nullProto?: true;
      type: IrType;
      loc: SrcLoc;
    }
  /** Same-shape object spread with explicit overrides: `{ ...source,
   * field: value }`. `source` is evaluated first and borrowed by one
   * per-shape clone helper; `overrides` then evaluate in source order and
   * replace the cloned slots. Refcounted override values MOVE in and the
   * replaced cloned values release after unlinking. Restricted to plain
   * declared-field records (no tuple/index/accessor shapes), so every
   * omitted field is copied exactly once by the helper. */
  | {
      kind: "recordClone";
      source: IrExpr;
      overrides: { name: string; value: IrExpr }[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Record field read `r.f` — mirrors `fieldGet`: refcounted fields come
   * out retained (+1), unless `take: true` atomically moves the pointer out
   * and writes NULL back into the nullable field without touching any
   * reference count. A field in its ABSENT state (fieldAbsent) reads as
   * the ordinary undefined arm. */
  | {
      kind: "recordGet";
      obj: IrExpr;
      shapeId: string;
      field: string;
      type: IrType;
      loc: SrcLoc;
      take?: true;
    }
  /** Dynamic-keyed record read `r[k]` (string key, evaluated at runtime).
   * Declared fields are tried FIRST (an emitted string-switch — field
   * access exactness is preserved: a declared name always answers from the
   * struct slot), then the overflow map on index-signature shapes. `type`
   * is the index signature's value type armed with undefined (dyn for
   * `unknown`), so a missing key reads undefined as in JavaScript, or the
   * declared fields' common type on signature-free shapes. A MISSING key
   * produces: the undefined dyn singleton when `type` is dyn; the undefined
   * arm when `type` is an undefined-armed union; NaN with `missNaN`;
   * otherwise a TRAP (declared-only shapes, where tsc's keyof check makes
   * the trap unreachable without an `as` smuggle). Declared-field values
   * surface as `type`: V-typed fields read directly, dyn results build a
   * dyn COPY of the field value (the dynFrom conversion — deep for
   * composites, documented), union results wrap.
   * The key and object are borrowed; refcounted results are owned (+1).
   * `overflowOnly` (set when the key is a LITERAL that names no declared
   * field): the read touches only the overflow map — declared fields need
   * not surface as `type`, and the emitted helper skips the string-switch.
   * `missNaN` (with an f64 `type`): a missing key produces NaN instead of
   * trapping, for reads whose every consumer treats undefined like NaN
   * (nan-coded-reads.ts). */
  | {
      kind: "recordKeyGet";
      obj: IrExpr;
      shapeId: string;
      key: IrExpr;
      overflowOnly?: true;
      missNaN?: true;
      type: IrType;
      loc: SrcLoc;
    }
  /** Static value → dyn conversion (`type` is always dyn): the operand
   * (a JSON-safe type — f64/string/bool/record/array/union, validated)
   * converts to a fresh dyn tree, DEEP-COPYING composites (the jsMarshal
   * aliasing stance; a dyn value can never alias static storage). An
   * undefined-armed union's undefined arm becomes the undefined dyn
   * singleton. A FUNCTION operand (canBoxFuncIntoDyn — the mustCall shape:
   * a typed closure flowing into an untyped JS helper's implicit-any
   * param) BOXES instead of copying: the checked-dynamic tree's function kind carries the
   * retained closure, a compiled per-signature call thunk (per-argument
   * dynCheck into the declared param types, result dynFrom'd back — JS
   * arity: extras ignored, missing args are the undefined dyn value and
   * must satisfy the param's type or the thunk throws the catchable
   * TypeError), the interned signature key (dynCheck's exact-unwrap fast
   * path), and `fnName` — the best-effort static spelling for inspect
   * ([Function: name]) and Node-shaped call errors. The operand is
   * borrowed; the result is owned (+1). Never throws. Program class
   * instances always use a typed capsule so an exact checked cast recovers
   * the original identity. `liveRef` requests the same capsule form for
   * record/array/bytes values (including mutable arms selected at runtime
   * from a union) whose Web API contract exposes the reference again, such
   * as stream chunks and abort reasons; ordinary JSON-shaped values retain
   * the documented deep-copy boundary. */
  | {
      kind: "dynFrom";
      value: IrExpr;
      type: IrType;
      loc: SrcLoc;
      liveRef?: true;
      fnName?: string;
      /** The callable answers `fnName` on the main thread and the empty
       * string on a worker thread (Node's main-thread wrapper for
       * `process.cwd`). */
      fnNameMainThreadOnly?: true;
      /** A boxed function's `length` when it differs from its parameter
       * count (builtin function values). */
      fnLength?: number;
    }
  /** CALLING a dyn value — `fn(a, b)` where fn is checked-dynamic (an
   * implicit-any JS binding, a dyn record member, a dynKeyGet result).
   * Arguments are ALREADY dyn-typed (typed values box through dynFrom at
   * the call's coercion — function args included); `type` is always dyn.
   * A non-function callee kind throws the catchable Node-shaped TypeError
   * "`calleeName` is not a function" BEFORE evaluating no arguments —
   * actually args evaluate first, source order, then the callee kind is
   * tested (JS evaluates callee before args, but the callee EXPRESSION
   * already evaluated; only the callability test is deferred — Node's
   * message exactly). A function callee calls through the boxed thunk:
   * per-arg validation against the boxed signature (mismatches throw the
   * path-annotated TypeError), result converted back to dyn. Callee and
   * args are borrowed; the result is owned (+1). MAY THROW. In a
   * dynamic-tier function the jsval pass may make an argument of the
   * fixed-arity form a jsval (ir/jsval.ts): a callee with a jsval entry
   * takes it as is, any other callee gets it boxed.
   *
   * `spreads` (the runtime-arity form — `f(...args)`, the rest-forwarding
   * idiom): entries name indices into `args` whose dyn values FLATTEN into
   * the argument vector at the call — JS's spread over the checked-dynamic tree's iterable
   * kinds (arrays element-by-element, strings by code point, bytes by
   * byte; every other kind throws V8's exact spread-call TypeError,
   * catchably — `what` is the spread expression's source spelling, which
   * the nullish text spells), evaluated and flattened left-to-right (JS's
   * ArgumentListEvaluation). The emitters build one fresh argument array
   * and apply through it. */
  | {
      kind: "dynCall";
      callee: IrExpr;
      receiver?: IrExpr;
      calleeName: string;
      calleeNameValue?: IrExpr;
      args: IrExpr[];
      spreads?: { arg: number; what: string }[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Prototype-method DISPATCH on a dyn receiver — `recv.m(...)` where `m`
   * is a name a dyn-representable prototype declares (Array/String/
   * Function shared names: push, slice, join, forEach, map, apply, ...),
   * so a stored-member read would return wrong results for real methods. The
   * runtime (scr_dyn_invoke) dispatches on the receiver's KIND:
   * implemented (kind, name) pairs run JS-exact semantics; a real-but-
   * unimplemented method throws a "not supported yet" Error; a name
   * the kind's prototype lacks throws Node's catchable "<calleeName> is
   * not a function"; OBJ receivers call the own member (own properties
   * shadow prototypes in JS too); undefined/null receivers throw Node's
   * "Cannot read properties of ...". Arguments are already dyn, or jsvals
   * as for dynCall.
   * `calleeName` is the source spelling for the error texts. Receiver and
   * args are borrowed; the result is owned (+1). MAY THROW. */
  | {
      kind: "dynInvoke";
      recv: IrExpr;
      method: string;
      calleeName: string;
      calleeNameValue?: IrExpr;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** A dyn ARRAY built element-by-element (JS mixed-element literals —
   * `['pwd', []]` — and evolving `[]` declarations): each element is
   * already a dyn value; the result owns them. Never throws. */
  | { kind: "dynArrLit"; elems: IrExpr[]; type: IrType; loc: SrcLoc }
  /** A dyn OBJECT built member-by-member. With no `fields` it is an empty
   * object. With `fields` it is a JS object literal whose
   * keys are RUNTIME values (the computed-key idiom `{ [field]: criteria,
   * actual: 0 }` in test/common's _mustCallInner): each entry's key is a
   * string-typed expression (identifier/string keys lower to strLits;
   * computed keys evaluate their expression and pass through ToString —
   * JS's ToPropertyKey on the string side), each value is already dyn, and
   * entries evaluate key-then-value in SOURCE order (JS's object-literal
   * evaluation order; later duplicate keys win, insertion order preserved —
   * the checked-dynamic tree's own set semantics). Keys and values are borrowed (the member
   * retains the value in). Never throws itself. */
  | { kind: "dynObjLit"; fields?: { key: IrExpr; value: IrExpr }[]; type: IrType; loc: SrcLoc }
  /** Runtime kind test on a dyn value — the narrowing tests tsc's
   * control flow understands on `unknown`: `typeof v === "string" |
   * "number" | "boolean" | "undefined"` and the unit comparisons `v ===
   * undefined` / `v === null` (`"nullish"` is the LOOSE `v == null` pair —
   * undefined or null in one test), and `v instanceof TypedArray`
   * (`"bytes"` plus bytesElem, default u8; Node's Buffer is a Uint8Array
   * subclass), plus
   * the two object-family tests: `"object"` is `typeof v === "object"`
   * exactly (true for the checked-dynamic tree's object, array, bytes, AND null kinds —
   * JS's oldest wart preserved), `"array"` is `Array.isArray(v)` (the
   * array kind alone), and `"truthy"` is ToBoolean over the whole dyn
   * (`if (v)` on unknown): undefined/null false, bool by value, number
   * falsy exactly for 0, -0, and NaN, string falsy exactly when empty,
   * object/array/bytes always true — JS-exact for every kind. A pure
   * kind-tag compare against the dyn node's kind (truthy also reads the
   * scalar payload); the operand is
   * borrowed, nothing allocates, never throws. Result is bool. Narrowed
   * READS afterwards bridge through `dynCheck` extraction
   * (trust-but-VERIFY: unlike unionNarrow, a read reached with a lying
   * kind throws instead of misreading the payload). `"error"` is
   * `v instanceof Error` on an unknown value: true exactly for the checked-dynamic tree's
   * error encoding — an object carrying the reserved "%error" key, the
   * shape caughtToDyn builds for Error payloads (SEMANTICS.md 67) — so a
   * caught Error passed through an unknown slot answers true like Node;
   * dynCheck against %Error extracts it. `"function"` is `typeof v ===
   * "function"` — true exactly for the checked-dynamic tree's function kind (boxed
   * closures); function values are truthy and answer FALSE to the
   * `"object"` test, JS-exact. */
  | {
      kind: "dynTest";
      test:
        | "promise"
        | "bigint"
        | "symbol"
        | "string"
        | "number"
        | "boolean"
        | "undefined"
        | "null"
        | "nullish"
        | "bytes"
        | "buffer"
        | "object"
        | "array"
        | "truthy"
        | "error"
        | "function"
        /** The value is a capsule of a compiled class instance. */
        | "classCapsule"
        /** The value is a boxed function or class value (exact kind test). */
        | "funcKind";
      bytesElem?: IrBytesElem;
      negated?: true;
      value: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** Keyed read on a dyn value — `pkg.name` / `pkg["k"]` / the
   * `pkg?.scripts` chain step on a JSON.parse result. `key` is
   * string-typed (a strLit for the dot form); `type` is always dyn. An
   * OBJ receiver answers the member (+1), an inherited Object.prototype
   * member (the Object constructor and the interned valueOf/toString/
   * hasOwnProperty/propertyIsEnumerable values), or the undefined singleton;
   * ARR answers `length` and canonical
   * in-range indices, STR answers `length` (UTF-16-exact), both
   * undefined otherwise; NUM/BOOL/BYTES answer undefined. An
   * undefined/null receiver THROWS the catchable Node-shaped TypeError
   * ("Cannot read properties of undefined (reading 'k')") — unless
   * `optional` is set (a `?.` step, or a later step of a chain whose
   * earlier `?.` guards it): then it answers the undefined singleton,
   * JS's short-circuit. Receiver and key are borrowed; the result is
   * owned (+1). */
  | { kind: "dynKeyGet"; key: IrExpr; optional?: true; value: IrExpr; type: IrType; loc: SrcLoc }
  /** `"k" in pkg` on a dyn receiver (literal keys only): OBJ answers
   * own-member presence (a member holding the undefined value still
   * answers true — the checked-dynamic tree stores presence, unlike the record form's
   * SEMANTICS.md 55 stance), ARR answers true for "length" and canonical
   * in-range indices, everything else answers false (tsc admits `in`
   * only on object-typed operands, so unit receivers — where JS throws —
   * are checker-unreachable and answer false). Borrowed operand, no
   * allocation, never throws. Result is bool. */
  | { kind: "dynHasKey"; key: string; negated?: true; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Strict equality between a dyn value and a SCALAR-typed value
   * (`v !== ""`, `v === 5` — one side `unknown`, the other f64/string/
   * bool): a guarded kind test plus payload compare — true exactly when
   * the checked-dynamic tree holds that scalar kind AND the payloads are strictly equal
   * (C == for numbers: NaN false, ±0 equal — JS-exact; bytewise for
   * strings). `left`/`right` keep SOURCE order (evaluation order is
   * JS's); at least one side is dyn-typed — BOTH-dyn compares run the
   * runtime's whole-dyn strict equality (scr_dyn_strict_eq: scalars by
   * value, units by kind, reference kinds by node identity — JS-exact
   * within the checked-dynamic tree's aliasing story). Both operands are borrowed,
   * nothing allocates, never throws. Result is bool. */
  | { kind: "dynScalarEq"; left: IrExpr; right: IrExpr; negated?: true; type: IrType; loc: SrcLoc }
  /** Statements inside an expression: `stmts` run in order, then `result`
   * is the expression's value — the lift behind assignment-as-expression
   * forms whose statement lowering needs temps and writes (destructuring
   * assignments in value position, keyed dyn writes yielding the RHS).
   * `type` IS result's type. Restricted on purpose: stmts must be
   * local statements (including blocks, branches, and loops, but no jumps;
   * the validator enforces the subset). Hidden locals retain function-wide
   * ids, but their owned values live through the enclosing expression's
   * frame: later call arguments may reuse a saved operand. Release them
   * on the same path that initialized them, not an outer lexical scope. */
  | {
      kind: "seqExpr";
      stmts: IrStmt[];
      result: IrExpr;
      generatorDelegate?: true;
      /** The statements end in a `runtimeFence` that control never reaches:
       * the value of a call whose checked type is `never` (it throws or exits)
       * flowing into a typed slot. `result` is a placeholder read of an
       * uninitialized hidden local and is never evaluated. */
      diverges?: true;
      type: IrType;
      loc: SrcLoc;
    }
  /** RequireObjectCoercible with V8's destructuring TypeError: throws
   * "Cannot destructure 'SPELLING' as it is undefined." (or "…null.") on
   * a nullish value — the property form "Cannot destructure property
   * 'FIRSTPROP' of 'SPELLING' …" when `firstProp` is set (V8 names the
   * pattern's first property) — and yields the value unchanged otherwise.
   * `spelling` is the RHS's compile-time source spelling. `firstProp` is
   * message text, so a quoted key's embedded NUL bytes belong to it and
   * the backend passes it length-prefixed, never as a C string. Value and
   * type are dyn; the helper throws a catchable error. */
  | {
      kind: "dynDestrCheck";
      value: IrExpr;
      spelling: string;
      firstProp?: string;
      type: IrType;
      loc: SrcLoc;
    }
  /** GetIterator + the first `count` steps, as array destructuring sees
   * it. Over a dyn value: arrays step by index, strings by code point,
   * Buffers by byte; everything else throws V8's exact "<desc> is not
   * iterable (cannot read property Symbol(Symbol.iterator))" TypeError.
   * The result is a fresh dyn array of exactly `count` elements
   * (undefined-padded past the end) — the empty pattern passes count 0
   * and uses only the validation. Value is borrowed; the result is owned
   * (+1). */
  | {
      kind: "dynIterN";
      value: IrExpr;
      count: number;
      notIterableMessage?: string;
      type: IrType;
      loc: SrcLoc;
    }
  /** The OVERFLOW key list of an index-signature record, in JS OWN-KEY
   * order (canonical array indices ascending first, then insertion order —
   * the runtime's scr_map_keys_js_order): a fresh string[] snapshot, the
   * iteration surface behind Object.keys/values/entries over hybrid
   * shapes. `obj` must be a record whose shape carries an indexValue; the
   * receiver is borrowed, the array is owned (+1). Declared fields are NOT
   * listed (they never live in the overflow map — the lowering prepends
   * them from the shape). Never throws. */
  | { kind: "recordOvfKeys"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** Own-key presence in an index-signature record's overflow map. Unlike
   * a keyed read, this distinguishes a missing key from a stored undefined
   * value. Declared fields are handled separately by the lowering. Both
   * operands are borrowed, the key is string, the result is bool. */
  | { kind: "recordOvfHas"; obj: IrExpr; shapeId: string; key: IrExpr; type: IrType; loc: SrcLoc }
  /** Whether an index-signature record has a null prototype: the flag a
   * `nullProto` recordLit sets on its overflow map. The receiver is
   * borrowed, the result is bool. Never throws. */
  | { kind: "recordNullProto"; obj: IrExpr; shapeId: string; type: IrType; loc: SrcLoc }
  /** Own-property presence of a DECLARED record field (`"f" in r`,
   * Object.keys/hasOwn and every other key surface). A field whose type
   * has no undefined arm is always present; an undefined-armed union field
   * is present unless its slot holds the field's ABSENT state (see
   * fieldAbsent), so `{ f: undefined }` keeps `f` while an omitted or
   * deleted optional field lacks it. The receiver is borrowed; the result
   * is bool. */
  | { kind: "recordHas"; obj: IrExpr; shapeId: string; field: string; type: IrType; loc: SrcLoc }
  /** The ABSENT state of an undefined-armed record field slot: the value
   * stored for an omitted optional property, a `delete`d property, or a
   * checked-dynamic key that does not exist. It is the union's undefined
   * arm in every respect (tag tests, narrowing, equality, JSON), but the
   * slot remembers that no property exists, which recordHas observes.
   * Record field reads surface the ordinary undefined arm, so the state
   * never escapes its slot. Legal only where a field slot is written
   * directly: a recordLit field value, a recordSet value, a recordClone
   * override, or a ternary arm in one of those positions. `type` is the
   * union named by `unionId`, which has an undefined arm. Immortal.
   *
   * Without `unionId` it is the same state for an OPTIONAL dyn field
   * (`optional: true` on the shape): an immortal ScrDyn of kind
   * SCR_DYN_UNDEF that the module emits as @sc_dyn_absent when referenced.
   * Field reads of such a slot select it to the ordinary dyn undefined, so
   * the marker itself never escapes its slot; `type` is then the dyn type
   * and the marker is address-distinct from scr_dyn_undefined(). */
  | { kind: "fieldAbsent"; unionId?: string; type: IrType; loc: SrcLoc }
  /** Union construction: wrap an arm value into a fresh tagged box (the
   * frontend inserts these wherever a `B` flows into an `A | B` slot).
   * `tag` is the arm's index in the union's canonical arm list; `value` has
   * exactly that arm's type; `type` is the union. Allocates, returns owned
   * (+1); ownership of a refcounted payload MOVES into the union. Unions are
   * immutable once constructed. */
  | { kind: "unionWrap"; unionId: string; tag: number; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Identity union conversion: `value` (union `fromId`) currently holds
   * one of `tags`, and each listed tag names an equal arm at the same index
   * of the target union `unionId` (`type`). The result is the same value
   * viewed as the target union: owned (+1), and for two tagged unions the
   * very same box (unions are immutable and box identity is unobservable).
   * The operand is therefore a whole-value use: it escapes through the
   * result, so it can never be a stack box. Never throws. */
  | {
      kind: "unionRetype";
      fromId: string;
      unionId: string;
      tags: number[];
      value: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** Array conversion of `value` (an array of the record type at arm `tag`
   * of union `unionId`) into an array of that union (`type`). Where the
   * union's values are the arm pointers themselves (a shape, class or
   * single-pointer union with no cycle-carrying arm) the result is the very
   * same array, its elements already the union's values: array identity and
   * element identity both hold, as the erased cast does in Node.js. Every
   * other case calls `fallback` (a lifted `%arr.width` helper) and copies.
   * Owned (+1). Never throws where it shares the array. */
  | {
      kind: "arrayRetype";
      unionId: string;
      tag: number;
      value: IrExpr;
      fallback: string;
      type: IrType;
      loc: SrcLoc;
    }
  /** Strict identity comparison between a function arm of a union and a
   * function value with a potentially different static signature. This is
   * non-coercing: closures share one pointer representation, but the value
   * never enters the union or becomes callable through its arm type. */
  | {
      kind: "unionFuncEq";
      unionId: string;
      tag: number;
      union: IrExpr;
      func: IrExpr;
      negated: boolean;
      type: IrType;
      loc: SrcLoc;
    }
  /** Runtime test on a catch binding (`value` is a caught-typed varRef,
   * borrowed). The primitive tests ("string"/"number"/"boolean") compare
   * the snapshot's kind tag. "object" also checks reference payloads,
   * excluding callable and primitive references;
   * "instanceof" requires `className`: hierarchy payloads use the vtable
   * interval, while standalone classes use their exact retain adapter.
   * Other payloads answer false. "dynamic" is a value thrown as unknown
   * (the payload caughtToDyn returns by reference). `negated` flips the
   * result (the `!==` spelling). */
  | {
      kind: "caughtTest";
      value: IrExpr;
      test: "string" | "number" | "boolean" | "object" | "instanceof" | "dynamic";
      className?: string;
      negated?: boolean;
      type: IrType;
      loc: SrcLoc;
    }
  /** Extraction of a catch binding's payload as `type` — the caught
   * analog of unionNarrow: the frontend emits this only where tsc's
   * control-flow narrowing has already proven the matching test
   * (`e instanceof C` / `typeof e === "string"`). Backends verify the kind
   * or class once and trap on a mismatch (a compiler bug or a lying type
   * predicate or assertion function). `type` is f64, bool, string, or a class object; refcounted results come
   * out retained (+1). */
  | { kind: "caughtNarrow"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** CHECKED extraction of a catch binding's payload as a hierarchy-class
   * instance — the caught analog of dynCheck, emitted for `e as C` casts
   * on catch bindings (the `(err as Error).message` idiom): an OBJ payload
   * inside C's preorder interval extracts (+1); every other payload THROWS
   * a catchable TypeError naming the class. Node's `as` is erasure — the
   * checked cast is the documented trust-but-verify stance for dynamic
   * values, extended to exception payloads. `type` is C's object type;
   * may-throw seeds like dynCheck. */
  | { kind: "caughtCheck"; value: IrExpr; className: string; type: IrType; loc: SrcLoc }
  /** A catch binding flowing into an `unknown` slot (`options.onError?.(e)`
   * — the caught snapshot converting to a dyn value, the typed→unknown
   * deep-copy stance extended to exception payloads, SEMANTICS.md 67).
   * Runtime dispatch on the snapshot's kind: string/number/boolean payloads
   * become the exact dyn scalars; an Error-family OBJ payload becomes the
   * dyn's error encoding — an object with the reserved "%error" marker key
   * plus "name"/"message" (and "code" when stamped), so `instanceof Error`
   * (dynTest "error"), the %Error dynCheck extraction, and String() answer
   * like Node; every other payload (records, arrays, closures, unions,
   * non-Error hierarchy objects — type-erased at runtime) becomes an EMPTY
   * dyn object: truthy, typeof "object", fields unreadable — the
   * "[object Object]" approximation, documented. `value` is a caught-typed
   * varRef (borrowed); `type` is dyn; the result is a fresh tree (+1),
   * never aliasing the payload. Never throws. */
  | { kind: "caughtToDyn"; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Union payload extraction: `value` is union-typed and `type` is
   * arms[tag]. The frontend emits this only where tsc's control-flow
   * narrowing has already narrowed the expression to that arm; backends
   * verify the tag once and trap on a mismatch (a compiler bug or a lying
   * type predicate or assertion function), so a wrong proof cannot read the
   * payload as another arm.
   * Refcounted payloads come out retained (+1). */
  | {
      kind: "unionNarrow";
      unionId: string;
      tag: number;
      value: IrExpr;
      type: IrType;
      loc: SrcLoc;
      /** Frontend-asserted tag/non-null fact under `checked-facts`: drops the
       * runtime tag check in release builds and traps with a checked-fact
       * violation in debug verify / sanitized builds. */
      uncheckedTag?: true;
    }
  /** Discriminant read `r.kind` on a union receiver: every arm is a
   * record/class possessing field `field` with the SAME primitive IR type
   * (f64|string|bool — `type`). Backends switch on the runtime tag and read
   * the field from the concretely-typed payload; string results come out
   * retained (+1). Composes with existing `strEq`/`bin`/`switch` nodes for
   * the narrowing tests themselves. */
  | { kind: "unionDisc"; unionId: string; field: string; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Keyed read `r.f` / `r[k]` on a union receiver whose arms answer
   * DIFFERENT (but joinable) types — the unionDisc generalization for
   * index-signature and optional-chain shapes (`env.PORTLESS_PORT` on
   * `ProcessEnv | Record<string, string>`, the tail read of
   * `loaded?.config.script`). `key` is a string-typed expression (a strLit
   * for dot access), evaluated ONCE before the tag switch. `type` is the
   * JOIN of the per-arm answers (each arm's declared answer is `type`
   * itself or one of its arms). Per arm, the backend answers: a record arm
   * with the key as a DECLARED field (literal keys only) reads the slot
   * and wraps into `type` when needed; a record arm with an index
   * signature goes through the per-(shape, type) keyed-read helper (the
   * recordKeyGet machinery — missing keys yield the undefined arm of
   * `type`, or trap when `type` has none, the same policy as the
   * single-record read); a UNIT arm (undefined/null — reachable only
   * through optional-chain tails, where JS answers undefined) yields the
   * interned undefined arm of `type`. The receiver and key are borrowed;
   * refcounted results are owned (+1). Never throws (a smuggled miss
   * traps in the helper). */
  | { kind: "unionKeyGet"; unionId: string; key: IrExpr; value: IrExpr; type: IrType; loc: SrcLoc }
  /** Union tag test: true iff `value`'s runtime tag equals `tag` (negated:
   * differs). The narrowing test for UNIT arms — the frontend lowers
   * `v === undefined` / `v !== null` on a union-typed v here (tsc's
   * control-flow narrowing then types the branches, and reads inside them
   * bridge via unionNarrow as usual). Composes like unionDisc: the result
   * is a plain bool for if/while/ternary/! to consume. The union operand is
   * an ordinary borrowed temp; no ownership changes. */
  | {
      kind: "unionIsTag";
      unionId: string;
      tag: number;
      negated: boolean;
      value: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** `===`/`!==` between two values of the SAME union: JS-exact strict
   * equality of the ARM values via a per-union interned helper — different
   * tags are never equal (distinct types, and null !== undefined), unit
   * arms of equal tag are equal, f64 arms compare with C `==` (NaN !== NaN,
   * +0 === -0), string arms compare bytes, bool arms compare values, and
   * ref arms (arrays, records, objects, functions, maps, sets, ...) compare
   * POINTER IDENTITY — exactly JS object equality. A union-vs-plain-arm
   * comparison (`u === "text"`) arrives here after the frontend wraps the
   * plain side (payload identity is preserved by the wrap, so ref-arm
   * semantics stay JS-exact). Operands are borrowed; result is a plain
   * bool. `negated` is the `!==` spelling. `sameValue` upgrades the f64
   * arm's compare from `===` to SameValue (NaN equals NaN, +0 differs
   * from -0) — the Object.is lowering; every other arm's compare is
   * shared between the two semantics. */
  | {
      kind: "unionEq";
      unionId: string;
      negated: boolean;
      sameValue: boolean;
      left: IrExpr;
      right: IrExpr;
      type: IrType;
      loc: SrcLoc;
    }
  /** Backend-special-cased operations. console.log: f64/string/bool args,
   * void. console.error (console.warn lowers here too — Node's warn IS
   * error): the same args and formatting, written to STDERR; stdout
   * flushes first so merged (2>&1) output keeps source order.
   * promise.race: every arg is a PROMISE (the array literal's
   * entries, lowered individually — the array never materializes), the
   * type is the checker's combined result promise; the backend emits a
   * fresh promise plus one scr_promise_race_join per entry with an
   * interned per-(entry-inner → result-inner) adapter (raceAdapterFor) —
   * same-type entries share the runtime's copy adapter, arm entries wrap
   * into the result union, sub-union entries re-tag arm-wise. First
   * settle wins; rejections copy raw and count handled on the entry.
   * promise.allSettled / promise.any: ONE arg, an array of promises
   * (Promise.all's countdown machinery). allSettled's type is a promise
   * of the PromiseSettledResult union array — the backend's per-entry
   * store adapter builds the fulfilled/rejected record arm; any's type is
   * the entries' own promise type (the first fulfillment copies through;
   * exhaustion rejects with an AggregateError of the dyn reasons).
   * promise.reject: one %Error-rooted arg (the reason — rejection
   * payloads share the thrown-Error representation), type is the
   * context-named result promise; the backend mints a fresh promise and
   * rejects it through the exception cell (scr_throw_obj +
   * scr_promise_reject_pending), so the result enters the unhandled
   * ledger until observed, exactly like a reject() call.
   * promise.resolve: zero args (Promise<void>) or one PLAIN value of the
   * result's inner type (promise arguments never reach here — the
   * frontend returns them as-is, the spec's native-promise identity;
   * thenables and promise-armed unions fence); the backend mints a fresh
   * promise and fulfills it immediately per the inner kind.
   * module.tdzCheck: two args, a BOOL initialization flag and the binding's
   * source name as a strLit; void. Throws the catchable ReferenceError
   * "Cannot access 'name' before initialization" while the flag is false
   * (a module binding of an import cycle read before its declaration). */
  | {
      kind: "intrinsic";
      name:
        | "console.log"
        | "console.error"
        /* console.trace: the stderr line "Trace[: args]" and then the
         * captured frames, through the same ScrLogArg protocol as
         * console.error. Formatting the frames refuses a program's own
         * Error.prepareStackTrace by name (the named Error SC2020 leaves
         * pending); a write failure is discarded. */
        | "console.trace"
        | "promise.race"
        | "promise.all"
        | "promise.allSettled"
        | "promise.any"
        | "promise.reject"
        | "promise.resolve"
        | "module.await"
        | "module.tdzCheck"
        /* @scriptc/threads publish(value): one argument, the result is the
         * same value (and type); its graph becomes immortal and immutable. */
        | "threads.publish"
        /* LifetimeRegion (@scriptc/experimental), in modules with
         * lifetimeRegions: region.create () → f64, a fresh region id;
         * region.enter (f64 id) → void makes it the thread's current
         * region until the matching region.leave () → void; region.release
         * (f64 id) → void condemns it. None of them throws. */
        | "region.create"
        | "region.enter"
        | "region.leave"
        | "region.release"
        /* InternTable (@scriptc/experimental; scr_itable.c):
         * itable.open (string name, f64 key kind) → f64 table handle;
         * itable.find (f64 table, K key) → f64 entry handle, 0 when the key
         * has no entry; itable.insert (f64 table, K key, V value) → f64 the
         * key's entry, storing the already published value when the key has
         * none; itable.value (f64 entry) → V, the entry's immortal value;
         * itable.size (f64 table) → f64. K is string, f64, or an array of
         * f64 or of strings (compared by elements); find and insert throw
         * a TypeError for array keys of more than 65536 elements or whose
         * encoding exceeds 2^31 - 1 bytes; nothing else throws. Handles
         * carry raw pointer bits and only reach toBool and these
         * intrinsics. */
        | "itable.open"
        | "itable.find"
        | "itable.insert"
        | "itable.value"
        | "itable.size"
        /* ThreadSlots (@scriptc/experimental; scr_slots.c). Every one takes
         * the family name (a string literal), the family's %ThreadSlots
         * value (read for its effects only) and the key, a class instance
         * whose hierarchy is in IrModule.threadSlotKeys:
         * slots.get → V | undefined, a nullable union, owned (+1);
         * slots.has → bool; slots.delete → bool, releasing the value;
         * slots.set (…, V value) → void, or the %ThreadSlots value when the
         * result is used. Nothing throws. */
        | "slots.get"
        | "slots.has"
        | "slots.set"
        | "slots.delete"
        /* Parallel loops (@scriptc/experimental; scr_parallel.c). The
         * callbacks are closures of the calling module that the runtime
         * calls once per chunk with the closure pointer as their
         * environment: (env, part, start, end), (env, start, end) and
         * (env, left, right), all of them doubles except `part`.
         * par.into (target bytes, stride f64, grainGiven f64, grain f64,
         * parallel f64, body func, …reads bytes) → void fills the target;
         * par.reduce (count, grainGiven, grain, initial, parallel, part,
         * combine) → f64 folds one value per chunk left to right in chunk
         * order; par.for (count, grainGiven, grain, parallel, body) → void
         * calls the body once per chunk. `grainGiven` is 1 when the source
         * passed `grain` (the runtime tells an absent option from 0), and
         * `parallel` is 0 when the compiler resolved the call to the
         * sequential loop. The chunk views `par.into` builds carry no
         * owner and are only ever passed to the body. Entry checks throw
         * the RangeError the Node.js implementation throws, before the
         * first chunk. */
        | "par.into"
        | "par.reduce"
        | "par.for";
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
    }
  /** Standard-library call (`process` members, node:fs functions). `fn` is a
   * closed union; arg/result types are fixed per member (validated against
   * libFnSignatures()). Property READS (`process.argv`, `process.platform`) are
   * zero-arg libCalls. Args are BORROWED by the operation (frame temps
   * release at statement end); refcounted results come back owned (+1) —
   * `process.argv` returns +1 on ONE interned array (JS identity:
   * `process.argv === process.argv` is true; mutations persist across
   * reads), everything else is fresh. fs.* members can throw (catchable
   * string payloads formatted like Node's messages) — backends must consult
   * the may-throw seed set (MAY_THROW_LIB_FNS) in their analysis and emit
   * pending checks; process.* members never throw. `process.exit` flushes
   * stdout and terminates the process without running exit handlers. */
  | {
      kind: "libCall";
      fn: IrLibFn;
      args: IrExpr[];
      type: IrType;
      loc: SrcLoc;
      prototypeIdentityOnly?: true;
      /** A timer call through an ESM named or namespace import of
       * node:timers. Node's mock.timers replaces the globals and the
       * module object's properties, which these bindings do not follow,
       * so the call keeps the loop's timer. */
      realTimer?: true;
      /** An assertion call made through a node:assert Assert instance: the
       * instance options the runtime applies to this call. Backends set
       * them right before the runtime call, after its arguments are
       * evaluated; the AssertionError constructor consumes them, and a
       * call that passes clears them. */
      assertOptions?: { diff?: "full"; skipPrototype?: true };
      /** An `emitter.on` or `emitter.onData` registration whose listener
       * can read `this`: each call of the listener binds the receiver as
       * `this`, as Node does. The checked-dynamic registrations
       * (`emitter.onDyn`, `emitter.onDataDyn`, `emitter.onFlex`,
       * `emitter.onAny`) always bind it. */
      bindsThis?: true;
      /** A `dyn.keySet` whose key names a string without being typed
       * `string` (lower-exprs.ts stringPropertyKey's missing-element form).
       * The class dispatch gives such a write a named helper, and a write
       * under a key typed `string` the computed helper it always took
       * (ClassDynamicDispatch). */
      namedKey?: true;
    }
  /** `JSON.stringify(v)` — type-DIRECTED serialization: `value`'s static IR
   * type must be JSON-safe (f64/string/bool/record/array/union of those,
   * recursively — validated), and backends emit one serializer per type used
   * in stringify position (interned, like the array-HOF desugars) instead of
   * walking any runtime tag. Output is identical to Node's with
   * ONE documented divergence: record fields serialize in canonical (sorted)
   * order, not insertion order (SEMANTICS.md). NaN/±Infinity stringify as
   * `null` and -0 as `0`, exactly like JS; a record field holding the
   * undefined arm of its union (an optional field) is DROPPED from the
   * output — Node's rule for undefined-valued properties. The value is
   * BORROWED; the result string is owned (+1). Never throws. `circular`
   * is util.format's %j (Node's tryStringify): a circular structure gives
   * the text "[Circular]" instead of the TypeError. */
  | {
      kind: "jsonStringify";
      value: IrExpr;
      indent?: string;
      circular?: true;
      type: IrType;
      loc: SrcLoc;
    }
  /** The dynamic-boundary check — a CHECKED cast `dynValue as T`: validate
   * the dyn value's JSON dyn against `type` (a non-dyn, JSON-representable
   * IR type) and BUILD the typed value (+1), or THROW a catchable
   * TypeError-flavored, path-annotated string ("TypeError: expected number
   * at $.items[2].price, got string") through the exception cell. Semantics:
   * numbers/strings/bools match strictly (no coercions); records are
   * WIDTH-TOLERANT (extra JSON keys are ignored — this is check-and-extract,
   * not shape equality; missing or wrong-typed fields throw, EXCEPT that a
   * missing key for an undefined-armed union field — an optional field —
   * builds the interned undefined arm instead); arrays check every element;
   * unions try arms in canonical order, except that record arms with more
   * required fields and then more fields go first, and the first FULL match
   * wins (no match → throw; an undefined arm matches no dyn value); JSON
   * null matches
   * exactly the nullT arm of a union target (bare null targets cannot
   * exist). MAY THROW:
   * backends' may-throw analyses must treat it like a `throw` statement.
   * The dyn operand is borrowed; the result is owned (+1). This is
   * scriptc-specific behavior — JS `as` never checks (SEMANTICS.md
   * documents it as the headline divergence: a lying cast throws instead of
   * corrupting memory). `preserveRefs` refuses structural copies of native
   * references, including references nested in newly materialized arrays or
   * tuples; collection seeds use it to preserve key identity. */
  /** `exact`: the value is known to be a capsule this program boxed from
   * exactly the class `type` names (a `dyn.typedRefKeyIs` test guards the
   * expression), so the check is one load of the capsule's instance. */
  /** `partialView`: `value` is `dynFrom{liveRef}` of a record whose fields
   * are a SUBSET of `type`'s, with equal types — a partial record literal
   * asserted to a wider record type (`{ truncated: true } as
   * TruncationResult`). The conversion answers a partial record view
   * (record-views.ts): a `type` value whose fields the source lacks are
   * absent, so presence tests answer false and reads of them throw the
   * catchable TypeError. */
  /** `adopt`: the declaration-typed boundary's cast (decl-projection.ts).
   * The conversion preserves identity: a source object or array that
   * something else still references (reference count above one) is
   * turned, after the whole check succeeded, into a live capsule of the
   * value built from it, so every holder sees the same native value; an
   * unshared source is simply consumed. Values must be plain data
   * (ordinary objects and arrays without accessors, prototypes, symbols
   * or frozen state), otherwise the cast throws the path TypeError. */
  /** `shared`: the conversion where a typed slot takes a dynamic value
   * without an assertion (sharedDynConversion). JavaScript keeps one
   * object there: after the whole check succeeded, a source object or
   * array that something else still references becomes a live capsule of
   * the value built from it (scr_dyn_adopt_whole). All of the value or
   * none of it: a source with a node that cannot be adopted (not plain
   * data, the same object in two places) keeps the copy as a whole, so
   * its other names read what they read before; nothing throws. A
   * consumer that rebuilds the node without the flag gets the plain
   * copy. */
  /** `origin`: the target type comes from an npm package's declaration;
   * an index into `IrModule.declOrigins`. A failing check's TypeError then
   * names the declaration and the type patch that would admit the value
   * (scr_type_origin.c). */
  | {
      kind: "dynCheck";
      value: IrExpr;
      preserveRefs?: true;
      adopt?: true;
      shared?: true;
      /** A collection key's conversion: the adoption must make the source
       * one object with the built key, and a value it cannot adopt is
       * refused (SC2020) instead of leaving a copy the collection and the
       * program's other name do not share. */
      keyIdentity?: true;
      exact?: true;
      partialView?: true;
      /** Shape inference's overlay: this conversion checks an
       * analysis-proven fact ("<package> <file>:<line>"); a failure is a
       * compiler analysis bug and reports itself as one. */
      inferredSite?: string;
      origin?: number;
      /** The element position of an array literal whose store checks this
       * value: a failure inside the check reports that position in its
       * path (`$[0]`), where a standalone check names only the root
       * (`$`). */
      pathIndex?: number;
      /** The member a dynamic read validated: a failure names that member
       * in its path (`$.projectId`), where a standalone check names only
       * the root (`$`). */
      pathKey?: string;
      /** A string target whose value a guarding `dynTest` string already
       * proved holds a string (the string arm of a dyn receiver's method
       * call): the conversion reads the string out of the value without
       * the check, which cannot fail. `value` is a read of a local nothing
       * rebinds between the test and the conversion. */
      kindProven?: true;
      type: IrType;
      loc: SrcLoc;
    };

/** True when a type is a union with an undefined arm — the optional-flavored
 * slot marker shared by the frontend (record literals may omit such fields)
 * and backends (JSON serializers DROP such fields when they hold undefined,
 * dynCheck builders produce the undefined arm for a MISSING key). Note the
 * question is about the TYPE, not a declaration's `?:` token: without
 * exactOptionalPropertyTypes, `{a?: string}` and `{a: string | undefined}`
 * are the same shape and behave identically — which is exactly Node's rule
 * (JSON.stringify drops ANY undefined-valued field, declared optional or
 * not). */
export function isUndefinedArmedUnion(
  t: IrType,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  if (t.kind !== "union") return false;
  const def = getUnion(t.unionId);
  return !!def && def.arms.some((a) => a.kind === "undefinedT");
}

/** True when a type is JSON-representable — the shared fence for
 * `jsonStringify` (what can be serialized) and `dynCheck` (what a dyn value
 * can be validated against): f64, string, bool, records, arrays, and unions
 * of those, recursively. Closures, class instances, dyn itself, and void are
 * not JSON. Registry lookups are parameters because the frontend holds
 * registries and the validator/backend hold maps. RECURSIVE shapes/unions
 * are handled COINDUCTIVELY (a revisited shape answers true — safety is
 * decided by the rest of the graph): a recursive TYPE is JSON-safe when
 * every reachable constituent is; a cyclic VALUE of such a type throws
 * Node's circular-structure TypeError at runtime instead. */
export function isJsonSafeType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return isJsonSafeAt(t, getRecord, getUnion, false, false, new Set());
}

/** The JSON.stringify-only domain additionally admits undefined arms in
 * array and tuple positions, where Node emits null. A bare undefined-armed
 * root remains outside the domain because JSON.stringify returns the
 * undefined value instead of a string. */
export function isJsonStringifySafeType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return isJsonSafeAt(t, getRecord, getUnion, true, false, new Set());
}

/** A JSON-shaped container with unknown payloads, or a class instance at
 * any position, needs the runtime JSON traversal. Its declared structure can
 * be boxed, but payloads may carry omitted values, toJSON methods, added
 * properties, or cycles. This predicate does not widen
 * the type-directed serializer, checked-value boundary, or root-undefined
 * contract; callers must select the checked runtime traversal explicitly. */
export function isJsonStringifyDynamicType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return (
    (t.kind === "record" || t.kind === "array" || t.kind === "union" || isDynTypedRefType(t)) &&
    isJsonSafeAt(t, getRecord, getUnion, true, false, new Set(), true) &&
    !isJsonStringifySafeType(t, getRecord, getUnion)
  );
}

/** A JSON-shaped type that the type-directed serializer refuses only for a
 * symbol or a bigint somewhere in it (a JSON value type spelled with every
 * primitive: `string | number | boolean | null | undefined | symbol | bigint
 * | Json[] | { [key: string]: Json }`). The runtime traversal answers those
 * as Node does: a symbol and undefined drop from an object, are null in an
 * array and make the root undefined, and a bigint is a TypeError. */
export function isJsonStringifyRuntimeScalarType(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  return (
    (t.kind === "record" || t.kind === "array" || t.kind === "union") &&
    !isJsonSafeAt(t, getRecord, getUnion, true, true, new Set(), true) &&
    isJsonSafeAt(t, getRecord, getUnion, true, true, new Set(), true, true)
  );
}

/** The recursion shared by checked JSON conversion and stringification.
 * Ordinary record fields always admit undefined by dropping the key. Array
 * and tuple slots admit it only for stringification, which writes null.
 * Direct loops avoid allocating captured callbacks at each recursive edge. */
function isJsonSafeAt(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  stringify: boolean,
  undefinedAllowed: boolean,
  visiting: Set<string>,
  nativeFields = false,
  /** Admit what only the runtime traversal serializes as Node does: a
   * bigint (a TypeError), a symbol (dropped, null in an array, undefined at
   * the root) and undefined at any position. */
  runtimeScalars = false,
  member = false,
): boolean {
  if (HANDLE_KINDS.has(t.kind)) return false;
  switch (t.kind) {
    case "dyn":
      return nativeFields;
    case "f64":
    case "string":
    case "bool":
      return true;
    // JSON.stringify writes a Date's toJSON(); JSON text never parses to one.
    case "date":
      return stringify;
    case "array":
      return isJsonSafeAt(
        t.elem,
        getRecord,
        getUnion,
        stringify,
        stringify,
        visiting,
        nativeFields,
        runtimeScalars,
        true,
      );
    case "record": {
      const shape = getRecord(t.shapeId);
      if (!shape) return false;
      if (recordTextCodecClass(shape) !== null) return false;
      // Accessor slots are not function-valued properties: Node's
      // JSON.stringify invokes the getter (see accessorSlotProp).
      if (shapeHasAccessorSlots(shape)) return false;
      // The recursive knot: answer true and let the rest of the graph
      // decide (any unsafe constituent ends the traversal immediately).
      if (visiting.has(t.shapeId)) return true;
      visiting.add(t.shapeId);
      for (const field of shape.fields) {
        // Stringification omits a function-valued property of an object.
        if (stringify && !shape.tuple && field.type.kind === "func") continue;
        if (
          !isJsonSafeAt(
            field.type,
            getRecord,
            getUnion,
            stringify,
            !shape.tuple || stringify,
            visiting,
            nativeFields,
            runtimeScalars,
            true,
          )
        )
          return false;
      }
      // Overflow values sit in record-key position too: dyn is JSON-safe
      // HERE (the checked-dynamic tree serializes itself; undefined-valued entries drop
      // like any undefined-valued key), everything else follows the
      // record-field rule.
      if (shape.indexValue && shape.indexValue.kind !== "dyn") {
        return isJsonSafeAt(
          shape.indexValue,
          getRecord,
          getUnion,
          stringify,
          true,
          visiting,
          nativeFields,
          runtimeScalars,
          true,
        );
      }
      return true;
    }
    case "union": {
      const def = getUnion(t.unionId);
      if (!def) return false;
      const key = `${t.unionId}:${stringify}:${undefinedAllowed}:${member}`;
      if (visiting.has(key)) return true; // the recursive knot, union-flavored
      visiting.add(key);
      for (const arm of def.arms) {
        if (
          !(arm.kind === "undefinedT"
            ? undefinedAllowed || runtimeScalars
            : isJsonSafeAt(
                arm,
                getRecord,
                getUnion,
                stringify,
                undefinedAllowed,
                visiting,
                nativeFields,
                runtimeScalars,
                member,
              ))
        )
          return false;
      }
      return true;
    }
    // A Map or a Set held by a record, an array or a tuple stringifies as
    // the empty object, whatever it holds: it has no own enumerable
    // property and no toJSON, so the type-directed serializer writes "{}"
    // without reading it. As the ROOT value it stays outside the domain
    // (`JSON.stringify(new Map())` is the same "{}" in Node: an
    // empty-object husk, refused instead), and so does one beside untyped
    // payloads, which the runtime traversal would have to read.
    case "set":
      if (stringify) return member && !nativeFields;
      return nativeFields && t.elem.kind === "dyn";
    case "map":
      return stringify && member && !nativeFields;
    // Node's stringify throws a TypeError for a bigint, which the runtime
    // traversal does too.
    case "bigint":
      return nativeFields && (!stringify || runtimeScalars);
    case "regex":
    case "url":
      return nativeFields && !stringify;
    case "bytes":
      return nativeFields;
    // Class instances stringify through the runtime JSON traversal, which
    // reads their own enumerable properties and calls toJSON.
    case "object":
      if (nativeFields && stringify && isDynTypedRefType(t)) return true;
      return false;
    case "func":
    // Class values stringify as "{}" husks in Node (own enumerable statics
    // aside — not representable type-directedly); rejected.
    case "classval":
    // URLSearchParams stringifies as the same "{}" husk — rejected; use
    // sp.toString() instead.
    case "searchParams":
    // Symbols are DROPPED by Node's stringify (undefined at the top level,
    // omitted as object values) — rejected instead of diverging without a
    // diagnostic.
    case "symbol":
      return runtimeScalars;
    case "caught":
    case "jsval":
    // Native 64-bit integers have no JSON text form of their own; the
    // format refuses them rather than silently rounding to a double.
    case "i64":
    case "u64":
    case "promise":
    case "generator":
    case "moduleNs":
    case "void":
      return false;
    // Record fields drop undefined. Stringification also represents it in
    // array and tuple slots as null; bare roots remain fenced.
    case "undefinedT":
      return undefinedAllowed || runtimeScalars;
    // JSON null ↔ the nullT arm: null-armed unions stringify (`null`) and
    // validate (a JSON null matches exactly the nullT arm).
    case "nullT":
      return true;
    default: {
      const _exhaustive: never = t as Exclude<typeof t, HandleType>;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/* ── the checked-dynamic FUNCTION boundary ──────────────────────────────
 * Closures cross the checked-value boundary as a
 * callable dyn kind carrying the closure + a compiled per-signature call
 * thunk. Two directions, two predicates, mutually recursive with the
 * conversion domains. A function type can sit in a record field or a union
 * arm and name that record or union again in its parameters or result, so
 * each domain marks the records and unions it is inside and answers a
 * back-edge coinductively:
 *
 * IN (canBoxFuncIntoDyn, the dynFrom domain's function arm): calling the
 * box happens with DYN arguments, so every declared param must be
 * dynCheckABLE (the thunk validates each argument into it) and the result
 * must convert BACK to dyn (dynFrom's domain, functions included — a
 * wrapper returning a wrapper boxes recursively).
 *
 * OUT (canAdaptDynFuncTo, the dynCheck domain's function arm): a dyn
 * function landing in a typed func slot either unwraps directly (the boxed
 * signature key equals the target's — same type, same ABI) or wraps in a
 * per-target ADAPTER closure that converts each typed argument INTO dyn
 * (so params must be dyn-convertible) and validates the dyn result into
 * the target's return type (so the return must be dynCheckable).
 *
 * Deliberately fenced OUT of both directions: generic signatures (no
 * concrete IR type exists), this-parameters, construct signatures (`new`
 * through a dyn value), properties ON function values, and params/results
 * outside the conversion domains (Maps, class instances, ...). Promises
 * CONVERT in (canConvertToDyn's promise arm — an async dyn-boxed closure's
 * return); checking OUT preserves the boxed Promise<unknown> payload ABI.
 */

/** The runtime HANDLE kinds that cross the checked-dynamic boundary as
 * the checked-dynamic tree's HANDLE kind (SCR_DYN_HANDLE): boxed by REFERENCE (identity —
 * stateful I/O objects never copy), unboxed by tag check, members
 * dispatched at runtime onto the same entry points the static lowerings
 * use. The set is deliberately the handles whose member surfaces have
 * complete static lowerings (the http/net receiver surface —
 * `server.on('request', mustCall((req, res) => ...))` is the canonical
 * crossing); other handle kinds keep the honest cannot-box fence. Each
 * entry carries the runtime tag spelling and the class display name
 * (dynCheck's "expected IncomingMessage ..." texts). */
export const DYN_HANDLE_KINDS: ReadonlyMap<string, { tag: string; cls: string }> = new Map([
  ["child", { tag: "SCR_DYNH_CHILD", cls: "ChildProcess" }],
  ["fileHandle", { tag: "SCR_DYNH_FILE_HANDLE", cls: "FileHandle" }],
  ["utf8Stream", { tag: "SCR_DYNH_UTF8_STREAM", cls: "Utf8Stream" }],
  ["httpReq", { tag: "SCR_DYNH_HTTP_REQ", cls: "IncomingMessage" }],
  ["httpRes", { tag: "SCR_DYNH_HTTP_RES", cls: "ServerResponse" }],
  ["netSocket", { tag: "SCR_DYNH_NET_SOCKET", cls: "Socket" }],
  ["netServer", { tag: "SCR_DYNH_NET_SERVER", cls: "Server" }],
  ["http2Session", { tag: "SCR_DYNH_H2_SESSION", cls: "Http2Session" }],
  ["http2Stream", { tag: "SCR_DYNH_H2_STREAM", cls: "Http2Stream" }],
  ["httpClientReq", { tag: "SCR_DYNH_HTTP_CLIENT", cls: "ClientRequest" }],
  ["dgramSocket", { tag: "SCR_DYNH_DGRAM_SOCKET", cls: "Socket" }],
  ["dir", { tag: "SCR_DYNH_DIR", cls: "Dir" }],
  ["spawnRes", { tag: "SCR_DYNH_SPAWN_RES", cls: "SpawnSyncReturns" }],
  ["cryptoHash", { tag: "SCR_DYNH_HASH", cls: "Hash" }],
  ["cryptoHmac", { tag: "SCR_DYNH_HMAC", cls: "Hmac" }],
  ["statWatcher", { tag: "SCR_DYNH_STAT_WATCHER", cls: "StatWatcher" }],
]);

/** How a Node island's own instance of a native platform class comes to sit in
 * a native slot of the class's kind.
 *
 * `at: "conversion"`: where a dynamic value enters the slot (the checked
 * conversion). The value stays the island's object everywhere else, and
 * converting the slot's value back to a dynamic one answers that object. The
 * runtime functions named here do the three conversions in a program with
 * Node islands; they link only into programs that have both islands and the
 * kind's unit.
 *
 * `at: "import"`: where the island's object enters native code. It is the
 * native object from then on, also in untyped code. */
export type IslandAdoption =
  | {
      at: "conversion";
      /** `ptr (ptr dyn, ptr path, ptr want)`: the slot's value (+1), or the conversion's TypeError. */
      unbox: string;
      /** `ptr (ptr value)`: the dynamic value (+1). */
      box: string;
      /** `i1 (ptr dyn)`: the value is one (a union's arm test). */
      is: string;
    }
  | { at: "import" };

/** The IR kinds whose instances made by a Node island a native slot of that
 * kind holds, and how. Every other kind in DYN_HANDLE_KINDS, and Date, RegExp,
 * URL and the other native objects with their own state, hold only native
 * instances: an island's is a handle where it is used through its members and
 * the conversion's TypeError (or a build-time refusal) in a native slot. */
export const ISLAND_ADOPTED_KINDS: ReadonlyMap<IrType["kind"], IslandAdoption> = new Map<
  IrType["kind"],
  IslandAdoption
>([
  [
    "child",
    {
      at: "conversion",
      unbox: "scr_ni_child_unbox",
      box: "scr_ni_child_box",
      is: "scr_ni_child_is",
    },
  ],
]);

/** A class value that crosses an `unknown` slot as a compiler-owned typed
 * reference. %Error keeps its dedicated error encoding; every other class
 * preserves the original object identity and exposes a materialized own-field
 * view only when a checked-dynamic operation actually needs one. */
export function isDynTypedRefType(t: IrType): t is Extract<IrType, { kind: "object" }> {
  return t.kind === "object" && !RUNTIME_ERROR_CLASSES.has(t.className);
}

/** Whether a conversion to the untyped value can be a live reference
 * (`dynFrom` with `liveRef`): the value is a record, an array, bytes or a
 * class instance, or a union with such an arm. A union of scalars only has
 * no object whose identity a reference could keep, so it converts by value;
 * the validator rejects a live conversion of one. */
export function isLiveDynRefType(
  t: IrType,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  seen = new Set<string>(),
): boolean {
  if (t.kind === "record" || t.kind === "array" || t.kind === "bytes" || isDynTypedRefType(t))
    return true;
  if (t.kind !== "union" || seen.has(t.unionId)) return false;
  seen.add(t.unionId);
  const def = getUnion(t.unionId);
  if (!def) return false;
  for (const arm of def.arms) if (isLiveDynRefType(arm, getUnion, seen)) return true;
  return false;
}

/** Whether a class layout field is an ECMAScript own enumerable property.
 * `#private` slots and `%`-prefixed compiler storage exist only in the native
 * layout; TypeScript `private`/`protected` fields keep ordinary names and are
 * observable properties at runtime. */
export function isClassOwnEnumerableFieldName(name: string): boolean {
  return !name.startsWith("#") && !name.startsWith("%");
}

/** Compiler-owned storage for properties added through untyped references. */
export const DYN_CLASS_PROPERTIES = "%dynProperties";

/** Compiler-owned integrity state of a class instance whose hierarchy is
 * passed to Object.freeze, Object.seal, Object.preventExtensions or
 * Object.defineProperty: an f64 holding CLASS_NOT_EXTENSIBLE, CLASS_SEALED
 * and CLASS_FROZEN bits. Other hierarchies have no such field. */
export const CLASS_ATTRIBUTES = "%attributes";
export const CLASS_NOT_EXTENSIBLE = 1;
export const CLASS_SEALED = 2;
export const CLASS_FROZEN = 4;

/** Compiler-owned attributes of one declared field that Object.defineProperty
 * changes: an f64 holding FIELD_NOT_WRITABLE, FIELD_NOT_ENUMERABLE and
 * FIELD_NOT_CONFIGURABLE bits (zero is an ordinary data property). */
export const CLASS_FIELD_ATTRIBUTES_PREFIX = "%attr:";
export const FIELD_NOT_WRITABLE = 1;
export const FIELD_NOT_ENUMERABLE = 2;
export const FIELD_NOT_CONFIGURABLE = 4;

export function classFieldAttributesName(field: string): string {
  return CLASS_FIELD_ATTRIBUTES_PREFIX + field;
}

/** A class capsule can always preserve its exact native identity. Its
 * optional property view additionally needs converters in both directions;
 * fields such as Maps may remain opaque without preventing the round trip. */
export function classDynViewSupported(
  fields: readonly { name: string; type: IrType }[],
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
): boolean {
  const checkable = (type: IrType): boolean => {
    if (isDynTypedRefType(type) || isUnitType(type)) return true;
    if (type.kind === "union") return getUnion(type.unionId)?.arms.every(checkable) ?? false;
    return canDynCheckTo(type, getRecord, getUnion);
  };
  return fields.every(
    (field) =>
      !isClassOwnEnumerableFieldName(field.name) ||
      // A jsval slot (ir/jsval-fields.ts) boxes and takes any dynamic value.
      field.type.kind === "jsval" ||
      (canConvertToDyn(field.type, getRecord, getUnion) && checkable(field.type)),
  );
}

/** A static type that CONVERTS into a dyn value — the dynFrom domain:
 * JSON-safe data, numeric typed arrays (retained views), identity-preserving class
 * references, undefined-armed unions of those arms, boxable function types,
 * and the runtime HANDLE kinds (boxed by reference — DYN_HANDLE_KINDS). */
export function canConvertToDyn(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  if (isJsonSafeType(t, getRecord, getUnion)) return true;
  if (textCodecRecordClass(t, getRecord) !== null) return true;
  // numeric typed arrays and boxable functions are dyn kinds the walker boxes
  // ANYWHERE (bytes and functions held by identity), including nested
  // in records/arrays/unions. isJsonSafeType rejects them, but dynFrom
  // needs only that the walker can build the dyn value, so this composite
  // fold extends the JSON-safe core.
  if (canBoxDynComposite(t, getRecord, getUnion, visiting)) return true;
  if (t.kind === "bytes") return true;
  // Built-in errors convert as the checked-dynamic tree's error encoding ({%error, name, message,
  // code?} — the caughtToDyn shape, scr_dyn_from_error): the dyn 'error'
  // listener boundary (a mustCall-wrapped handler receiving the payload).
  if (t.kind === "object" && RUNTIME_ERROR_CLASSES.has(t.className)) return true;
  if (isDynTypedRefType(t)) return true;
  if (t.kind === "generator") return true;
  if (t.kind === "classval") return true;
  if (t.kind === "func") return canBoxFuncIntoDyn(t, getRecord, getUnion, visiting);
  if (DYN_HANDLE_KINDS.has(t.kind)) return true;
  // Promises box by REFERENCE (SCR_DYN_PROMISE): promise<dyn> carries its
  // ScrPromise directly (the payload is already a dyn value), any other
  // convertible-or-void inner boxes an ADAPTER promise whose emitted
  // settle callback converts the payload (rejections copy raw — reasons
  // are dynamically tagged). The dc tracePromise boundary and dyn-boxed
  // async closures are the crossings.
  if (t.kind === "promise") {
    return (
      t.inner.kind === "dyn" ||
      t.inner.kind === "void" ||
      canConvertToDyn(t.inner, getRecord, getUnion, visiting)
    );
  }
  if (t.kind === "union") {
    const def = getUnion(t.unionId);
    if (!def) return false;
    // A function arm can return this union again (a step that answers the
    // next step). The back-edge answers coinductively, as in the composite
    // walk: the arms decide.
    const key = `converting:${t.unionId}`;
    if (visiting.has(key)) return true;
    visiting.add(key);
    // JSON-safe arms box as before; BOXABLE FUNCTION and PROMISE arms join them (the
    // invalid-input probes iterate `[1, null, () => {}, true]` — the
    // union's func arm crosses through the checked-dynamic function
    // boundary exactly like a bare func dynFrom).
    const result = def.arms.every(
      (a) =>
        a.kind === "undefinedT" ||
        isJsonSafeType(a, getRecord, getUnion) ||
        // Composite arms (records holding dyn, Map or Set members) box
        // through the walker beside the promise arm: a method answering
        // either its result or a promise of it.
        canBoxDynComposite(a, getRecord, getUnion, visiting) ||
        isDynTypedRefType(a) ||
        textCodecRecordClass(a, getRecord) !== null ||
        a.kind === "classval" ||
        DYN_HANDLE_KINDS.has(a.kind) ||
        (a.kind === "func" && canBoxFuncIntoDyn(a, getRecord, getUnion, visiting)) ||
        (a.kind === "promise" && canConvertToDyn(a, getRecord, getUnion, visiting)),
    );
    visiting.delete(key);
    return result;
  }
  return false;
}

/** The composite extension of the dynFrom domain: JSON-safe scalars plus
 * numeric typed arrays and boxable functions anywhere, recursing through records
 * (fields + index value), arrays, and unit-armed unions — exactly the
 * sc_td_* walker's capability. Map and Set payloads must also support
 * checked extraction back into native storage. Other unsupported nested
 * kinds retain their conversion fence. */
function canBoxDynComposite(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  const key = `boxed:${typeKey(t)}`;
  if (visiting.has(key)) return true;
  const result = canBoxDynCompositeAt(t, getRecord, getUnion, visiting);
  if (result) visiting.add(key);
  else clearDynConversionResults(visiting);
  return result;
}

function canBoxDynCompositeAt(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string>,
): boolean {
  switch (t.kind) {
    case "procStream":
    case "f64":
    case "bigint":
    case "symbol":
    case "string":
    case "bool":
    case "dyn":
    case "undefinedT":
    case "nullT":
    case "classval":
      return true;
    case "bytes":
    case "regex":
    case "url":
    case "searchParams":
    case "date":
      return true;
    case "generator":
      // An ASYNC generator boxes by identity wherever the walker meets it,
      // exactly as at the top level: a method whose result is a union with
      // one (a promise settled with it, a record field holding it) still has
      // a checked-dynamic form. A SYNCHRONOUS generator does not: the value
      // a program reads back is not the iterator (a native read answers
      // undefined for its typeof, DIFFERENT for its identity, and an empty
      // iteration), so it keeps the conversion fence instead of boxing into
      // an answer that differs from Node's.
      return t.async === true;
    case "func":
      return canBoxFuncIntoDyn(t, getRecord, getUnion, visiting);
    case "promise":
      // Promises box by REFERENCE wherever the walker meets them, nested in
      // records, arrays and unions exactly like a bare promise: promise<dyn>
      // carries its ScrPromise, a void payload is absent, and any other inner
      // converts through the adapter promise toDynHelper emits
      // (scr_dyn_new_promise_adapting).
      return (
        t.inner.kind === "dyn" ||
        t.inner.kind === "void" ||
        canConvertToDyn(t.inner, getRecord, getUnion, visiting)
      );
    case "set":
      return (
        canConvertToDyn(t.elem, getRecord, getUnion, visiting) &&
        canDynCheckTo(t.elem, getRecord, getUnion, visiting)
      );
    case "map":
      return (
        canConvertToDyn(t.key, getRecord, getUnion, visiting) &&
        canDynCheckTo(t.key, getRecord, getUnion, visiting) &&
        canConvertToDyn(t.value, getRecord, getUnion, visiting) &&
        canDynCheckTo(t.value, getRecord, getUnion, visiting)
      );
    case "object":
      return RUNTIME_ERROR_CLASSES.has(t.className) || isDynTypedRefType(t);
    case "array":
      // Process streams have scalar storage only in fields, closures and
      // unions. A direct procStream array has no native ScrArr layout.
      return (
        t.elem.kind !== "procStream" && canBoxDynComposite(t.elem, getRecord, getUnion, visiting)
      );
    case "record": {
      const shape = getRecord(t.shapeId);
      if (!shape) return false;
      // A codec boxes as its own handle wherever it sits (toDynHelper).
      if (recordTextCodecClass(shape) !== null) return true;
      // Recursive shapes answer coinductively, like isJsonSafeType.
      if (visiting.has(t.shapeId)) return true;
      visiting.add(t.shapeId);
      try {
        for (const field of shape.fields) {
          if (!canBoxDynComposite(field.type, getRecord, getUnion, visiting)) return false;
        }
        return (
          !shape.indexValue || canBoxDynComposite(shape.indexValue, getRecord, getUnion, visiting)
        );
      } finally {
        visiting.delete(t.shapeId);
      }
    }
    case "union": {
      const def = getUnion(t.unionId);
      if (!def) return false;
      if (visiting.has(t.unionId)) return true;
      visiting.add(t.unionId);
      try {
        for (const arm of def.arms) {
          if (!canBoxDynComposite(arm, getRecord, getUnion, visiting)) return false;
        }
        return true;
      } finally {
        visiting.delete(t.unionId);
      }
    }
    default:
      // Runtime handles (a socket in a diagnostics message) box by
      // reference wherever the walker meets them, as at the top level.
      return DYN_HANDLE_KINDS.has(t.kind);
  }
}

/** A type a dyn value can be VALIDATED into — the dynCheck domain:
 * JSON-safe data, numeric typed arrays (retained views), the %Error extraction,
 * undefined-armed unions of JSON-safe arms, adaptable function types,
 * and the runtime HANDLE kinds (a tag-checked reference unwrap —
 * DYN_HANDLE_KINDS). */
export function canDynCheckTo(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  const key = `checked:${typeKey(t)}`;
  if (visiting.has(key)) return true;
  const result = canDynCheckToAt(t, getRecord, getUnion, visiting);
  if (result) visiting.add(key);
  else clearDynConversionResults(visiting);
  return result;
}

/** The in-progress key of a checked composite. Marking it for the duration of
 * the frame answers a recursion back-edge coinductively. It is not the
 * `checked:` success memo: a failed branch elsewhere clears every memo, and
 * a frame that lost its mark that way would be entered again without end. */
function checkedVisitKey(t: IrType): string {
  return `checking:${typeKey(t)}`;
}

/** Reuse completed subgraphs within one conversion query. A failed branch
 * invalidates successes that may depend on a coinductive back-edge to it;
 * active recursion keys (`checking:`, `converting:`, and the composite
 * walk's bare shape and union ids) remain until their owning calls unwind. */
function clearDynConversionResults(visiting: Set<string>): void {
  for (const key of visiting) {
    if (key.startsWith("boxed:") || key.startsWith("checked:")) visiting.delete(key);
  }
}

function canDynCheckToAt(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string>,
): boolean {
  if (t.kind === "procStream") return true;
  // Unknown fields keep an owned dyn subtree; checking the surrounding
  // record/array still validates its layout. Backends retain dyn fields and fill missing
  // unknown record fields with the undefined value.
  if (isJsonSafeAt(t, getRecord, getUnion, false, false, new Set(), true)) return true;
  if (t.kind === "bigint" || t.kind === "symbol" || t.kind === "date" || t.kind === "searchParams")
    return true;
  if (t.kind === "map" || t.kind === "set")
    return canBoxDynComposite(t, getRecord, getUnion, visiting);
  if (t.kind === "bytes") return true;
  if (t.kind === "classval") return true;
  if (t.kind === "generator") return true;
  if (t.kind === "promise")
    return (
      t.inner.kind === "dyn" ||
      t.inner.kind === "void" ||
      canDynCheckToAt(t.inner, getRecord, getUnion, visiting)
    );
  if (t.kind === "object" && t.className === "%Error") return true;
  // Native class capsules already support checked extraction at ordinary
  // boundaries. Callable adapters use the same identity/brand check.
  if (isDynTypedRefType(t)) return true;
  if (t.kind === "array") {
    if (t.elem.kind === "procStream") return false;
    const key = checkedVisitKey(t);
    if (visiting.has(key)) return true;
    visiting.add(key);
    const result = canDynCheckTo(t.elem, getRecord, getUnion, visiting);
    visiting.delete(key);
    return result;
  }
  // A codec handle unboxes to the record it holds.
  if (textCodecRecordClass(t, getRecord) !== null) return true;
  if (t.kind === "record") {
    // Recursive shapes answer COINDUCTIVELY, like the composite dynFrom
    // walk: assume the back-edge checks and verify every reachable field at
    // its first visit. A recursion through a checked slot is ordinary in a
    // callback-options graph — a method's options object takes a context
    // whose methods take the same options — and refusing the back-edge
    // would fence types whose every leaf is checkable.
    const key = checkedVisitKey(t);
    if (visiting.has(key)) return true;
    const shape = getRecord(t.shapeId);
    if (!shape || shapeHasAccessorSlots(shape)) return false;
    visiting.add(key);
    const result =
      shape.fields.every((field) => canDynCheckTo(field.type, getRecord, getUnion, visiting)) &&
      (!shape.indexValue || canDynCheckTo(shape.indexValue, getRecord, getUnion, visiting));
    visiting.delete(key);
    return result;
  }
  if (t.kind === "func") return canAdaptDynFuncTo(t, getRecord, getUnion, visiting);
  if (DYN_HANDLE_KINDS.has(t.kind)) return true;
  if (t.kind === "union") {
    const def = getUnion(t.unionId);
    if (!def) return false;
    // A function arm can return this union again; the back-edge answers
    // coinductively, like a recursive record.
    const key = checkedVisitKey(t);
    if (visiting.has(key)) return true;
    visiting.add(key);
    // Optional native callbacks and handles retain the same checked
    // conversion as their bare value. The union matcher selects the arm
    // before its adapter/extractor runs.
    const result = def.arms.every(
      (a) =>
        isUnitType(a) || (a.kind !== "union" && canDynCheckTo(a, getRecord, getUnion, visiting)),
    );
    visiting.delete(key);
    return result;
  }
  return false;
}

/** How many hidden trailing native parameters a function VALUE's lifted
 * signature carries after the ones `params` spells: the checked-dynamic
 * rest array, or the actual-argument array an `argumentsAll` value
 * receives (one slot serves both when the type is checked-dynamic
 * variadic), or the actual-argument array that follows a typed rest
 * array. */
export function funcHiddenParamCount(t: IrType & { kind: "func" }): number {
  return t.argumentsAll === true || (t.rest === true && t.restAbi === undefined) ? 1 : 0;
}

/** A closure type that can BOX into the checked-dynamic tree's function kind (dynFrom):
 * every param dyn or dynCheckable (the thunk validates dyn arguments into
 * them), return void, dyn, or dyn-convertible (the thunk converts it
 * back). */
export function canBoxFuncIntoDyn(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  return (
    t.kind === "func" &&
    // Typed rest occupies the final native array parameter; its thunk
    // checks a fresh array containing all remaining call arguments.

    (t.rest !== true ||
      t.restAbi === undefined ||
      (t.restAbi === "typed" && t.params.at(-1)?.kind === "array")) &&
    // The thunk checks each argument against the declared native type.
    t.params.every((p) => p.kind === "dyn" || canDynCheckTo(p, getRecord, getUnion, visiting)) &&
    // The result must be representable as a checked native value.
    (t.ret.kind === "void" ||
      t.ret.kind === "dyn" ||
      canConvertToDyn(t.ret, getRecord, getUnion, visiting))
  );
}

/** A closure type a dyn function value can ADAPT to (dynCheck): every
 * param dyn or dyn-convertible (the adapter converts typed arguments into
 * dyn), return void, dyn, or dynCheckable (the adapter validates the dyn
 * result). */
export function canAdaptDynFuncTo(
  t: IrType,
  getRecord: (shapeId: string) => IrRecordShape | undefined,
  getUnion: (unionId: string) => IrUnionDef | undefined,
  visiting: Set<string> = new Set(),
): boolean {
  return (
    t.kind === "func" &&
    // Checked rest and arguments packs retain all actual arguments; typed
    // rest is one trailing native array in `params`, which the adapter
    // spreads into the dyn call's argument vector element by element.
    (t.rest !== true ||
      t.restAbi === undefined ||
      (t.restAbi === "typed" && t.params.at(-1)?.kind === "array")) &&
    t.params.every((p) => p.kind === "dyn" || canConvertToDyn(p, getRecord, getUnion, visiting)) &&
    (t.ret.kind === "void" ||
      t.ret.kind === "dyn" ||
      canDynCheckTo(t.ret, getRecord, getUnion, visiting))
  );
}
