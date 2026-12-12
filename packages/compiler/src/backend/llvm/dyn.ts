import { emitPerKeyOrder } from "./key-orders.js";
import { typedRefConstructor } from "./shapes.js";
import { bindLiveArrayOps } from "./expr-stream-bridges.js";
import {
  llvmCommentText,
  BYTES_ELEM_NUM,
  CLOSURE_KIND,
  SCR_ARR_FIELD,
  SCR_ARR_STATES,
  f64Lit,
  sizeToDouble,
} from "./common.js";
import { emitUnionPeek, emitUnionTag } from "./union-repr.js";
import {
  INLINE_UNION_FIELD,
  loadInlineUnion,
  stackUnionBox,
  storeInlineUnion,
  unionBoxBits,
} from "./inline-unions.js";
import { InternalCompilerError } from "../../errors.js";
/* ScrDyn helpers for the LLVM backend: per-type match predicates
 * (dynMatchHelper), checked builders (dynCheckHelper), static→dyn
 * converters (toDynHelper), the type-independent singletons (String
 * (unknown), caught→dyn, the keyed read, the destructuring
 * RequireObjectCoercible, GetIterator+N), and the checked-dynamic
 * function boundary's thunk/box/adapter triple. Helpers use the runtime ABI,
 * explicit reference ownership, and path-annotated failure messages.
 *
 * dyn layout facts this file compiles against (scr_runtime.h):
 *   ScrDyn   { size_t rc; ScrDynKind kind; bool buffer; union v; }
 *            v is naturally 8-byte aligned; size-bearing offsets below
 *            are selected from the target C ABI.
 *            v.num double | v.b i8 | v.str/v.bytes ptr at +16;
 *            v.arr { len +16, cap +24, items +32 };
 *            v.obj { len +16 } (own properties; read them through
 *            scr_dyn_member_*, which know both object modes);
 *            v.fn  { clo +16, thunk +24, sig +32, name +40, arity +48 }.
 *   ScrDynKind: NULL=0 BOOL=1 NUM=2 STR=3 ARR=4 OBJ=5 UNDEF=6 BYTES=7
 *               FUNC=8 HANDLE=9.
 *   ScrBytes { rc +0; len +8; elem +16; data +24 }.
 *   ScrDynPath { parent, key, index } — the %ScrDynPath type. */
import type { IrExpr, IrRecordShape, IrType, IrUnionDef } from "../../ir/ir.js";
import {
  accessorSlotProp,
  adoptsAtTypedSlot,
  DYN,
  DYN_HANDLE_KINDS,
  ISLAND_ADOPTED_KINDS,
  isDirentShape,
  isPerfEntryShape,
  isPerfNodeTimingShape,
  boxesAsLiveCapsule,
  KEY_ORDER_FIELD,
  shapeKeyOrders,
  isDynTypedRefType,
  isRefCounted,
  isUnitType,
  recordHandleCodecClass,
  textCodecRecordClass,
  typeKey,
} from "../../ir/ir.js";
import { dynDesc, streamTypedRefEligible } from "../../ir/analysis.js";
import { classValueSlot, classValueSlotBits } from "../../ir/class-key-index.js";
import { mangleClassHeldTest, mangleRecordNew, mangleRecordStruct } from "../mangle.js";
import { BlockBuilder } from "./blocks.js";
import {
  collectionKeyAccess,
  decodeBorrowedKeyIn,
  encodeCollectionKeyIn,
  releaseKeyTemporary,
} from "./string-union-keys.js";
import { JS_BITS } from "./jsval-encoding.js";
import {
  arrNewCall,
  elemAccess,
  llFieldType,
  loadStructField,
  mapFlagsOffset,
  mapKeyParamType,
  releaseSym,
  traceAdapter,
  traceArg,
  vAdapters,
} from "./shapes.js";
import { LlvmUnsupportedError } from "./unsupported.js";
import { recordMayKeepSource, recordSourceFieldOrder } from "./record-sources.js";
import { emitLinkedRecordBranches, type WalkerHost } from "./walkers.js";
import type { LlStreamTypedRefAdapter } from "./expr-context.js";

/** typeKey with `?` after every `(T | undefined)[]` (optionalElements),
 * at any depth of arrays, Maps, Sets and promises: checked conversions to
 * `number[][]` and `(number | undefined)[][]` need separate helpers, though
 * the two types share a typeKey. */
function checkedConversionKey(t: IrType): string {
  switch (t.kind) {
    case "array":
      return `array<${checkedConversionKey(t.elem)}>${t.optionalElements ? "?" : ""}`;
    case "map":
      return `map<${checkedConversionKey(t.key)},${checkedConversionKey(t.value)}>`;
    case "set":
      return `set<${checkedConversionKey(t.elem)}>`;
    case "promise":
      return `promise<${checkedConversionKey(t.inner)}>`;
    default:
      return typeKey(t);
  }
}

/** Whether to-dyn of a record shape keeps the record itself: an empty shape
 * and an event-listener record (a `handleEvent` function field) box their
 * identity. Every other shape, tuples included, copies its fields into a
 * fresh checked-dynamic value. */
export function recordDynKeepsIdentity(shape: IrRecordShape): boolean {
  if (shape.tuple) return false;
  return (
    (shape.fields.length === 0 && !shape.indexValue) ||
    shape.fields.some((f) => f.name === "handleEvent" && f.type.kind === "func")
  );
}

/** Whether a promise's fulfillment payload crosses to a checked-dynamic
 * value as a LIVE capsule of the same record or array (the `dynFrom
 * liveRef` spelling, lowerer.ts's `liveReference`), so `(await p) ===
 * shared` holds as it does in Node. Arrays always do; records do when
 * they declare fields or an index signature (an empty record keeps its
 * identity through `recordDynKeepsIdentity`'s source access instead). */
function promisePayloadIsLive(host: DynHost, t: IrType): boolean {
  if (t.kind === "array") return true;
  if (t.kind === "record") {
    const shape = host.recordsById.get(t.shapeId);
    return shape !== undefined && (shape.fields.length > 0 || shape.indexValue !== undefined);
  }
  if (t.kind === "union")
    return (host.unionsById.get(t.unionId)?.arms ?? []).some((arm) =>
      promisePayloadIsLive(host, arm),
    );
  return false;
}

/** ScrDynKind values (scr_runtime.h). */
/** ScrDynHandleTag values (scr_dyn.h's explicit values; dyn-handle-tags.test.ts checks them). */
export const DYN_HANDLE_TAG_NUM: Record<string, number> = {
  httpReq: 0,
  httpRes: 1,
  netSocket: 2,
  netServer: 3,
  http2Session: 4,
  http2Stream: 5,
  httpClientReq: 6,
  child: 16,
  fileHandle: 17,
  dir: 44,
  spawnRes: 99,
  dgramSocket: 62,
  cryptoHash: 52,
  cryptoHmac: 53,
  statWatcher: 103,
};

/** SCR_DYNH_NODE_ISLAND (scr_dyn.h): the handle a value an island made
 * crosses as. Its members live in V8, so a checked conversion reads them
 * there instead of inspecting a native layout. */
export const ISLAND_HANDLE_TAG = 84;

/** The handle tags of TextEncoder and TextDecoder records boxed as dyn
 * (scr_dyn.h; scr_text_codec_dyn.c boxes and unboxes them). */
export const TEXT_CODEC_TAG_NUM: Record<"TextEncoder" | "TextDecoder" | "StringDecoder", number> = {
  TextDecoder: 76,
  TextEncoder: 77,
  StringDecoder: 78,
};

/** The decoder record fields scr_text_decoder_to_dyn reads, in its
 * parameter order. */
const TEXT_DECODER_FIELDS = ["%TextDecoder", "%fatal", "%ignoreBOM", "%state"] as const;
const STRING_DECODER_FIELDS = ["%enc", "%pending"] as const;

/** Handle kinds whose runtime unit boxes them through its own function,
 * which installs the tag's ops on first use (scr_crypto.h). Programs that
 * never box one of these values do not link its dynamic members. */
const DYN_HANDLE_BOX_FN: Record<string, string> = {
  cryptoHash: "scr_crypto_hash_to_dyn",
  cryptoHmac: "scr_crypto_hash_to_dyn",
  dgramSocket: "scr_dgram_to_dyn",
  spawnRes: "scr_spawn_res_to_dyn",
};

/** Handle kinds whose box holds a unit-owned wrapper rather than the
 * handle itself (a dgram socket's box carries its untyped listeners):
 * the unit's own function unwraps it, with the tag check and TypeError
 * of scr_dyn_handle_unbox. */
const DYN_HANDLE_UNBOX_FN: Record<string, string> = {
  dgramSocket: "scr_dgram_from_dyn",
};

/** ScrMessageKind (scr_dyn.h): the node kinds message readers test. */
export const MESSAGE_KIND = {
  UNDEFINED: 0,
  NULL: 1,
  BOOL: 2,
  NUMBER: 3,
  STRING: 4,
} as const;

export const DYN_KIND = {
  NULL: 0,
  BOOL: 1,
  NUM: 2,
  STR: 3,
  ARR: 4,
  OBJ: 5,
  UNDEF: 6,
  BYTES: 7,
  FUNC: 8,
  HANDLE: 9,
  PROMISE: 10,
  TYPED_REF: 12 /* SCR_DYN_TYPED_REF — static Web-stream transit capsule */,
  PROXY: 13,
  BIGINT: 14,
  SYMBOL: 15,
} as const;

/** The fields of a Map/Set header in order (scr_map.h ScrMap; the %ScrMapIx
 * type of emit-module.ts). A null type is the target's size type. */
const MAP_HEADER_FIELDS: readonly { name: string; type: string | null }[] = [
  { name: "rc", type: null },
  { name: "key_kind", type: "i8" },
  { name: "val_kind", type: "i8" },
  { name: "traced", type: "i8" },
  { name: "flags", type: "i8" },
  { name: "nentries", type: "i32" },
  { name: "nlive", type: "i32" },
  { name: "nbuckets", type: "i32" },
  { name: "entries", type: "ptr" },
  { name: "buckets", type: "ptr" },
  { name: "filter", type: "i64" },
  { name: "dense", type: "ptr" },
  { name: "ndense", type: "i32" },
  { name: "ecap", type: "i32" },
  { name: "ops", type: "ptr" },
  { name: "dyn_ops", type: "ptr" },
  { name: "iter_depth", type: "i32" },
  { name: "head", type: "i32" },
];
const MAP_HEADER = {
  rc: 0,
  keyKind: 1,
  valKind: 2,
  traced: 3,
  iterDepth: 16,
  dynOps: 15,
  nentries: 5,
  nlive: 6,
} as const;
/** The header fields that describe a storage's layout and hold its entries:
 * everything but the reference count, `traced`, the flags and the iteration
 * depth, which belong to the collection object. */
const MAP_HEADER_LAYOUT: readonly number[] = [1, 2, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17];

/** Union arm kinds whose matchers reject every plain dyn object
 * (trustedArmByLiteral). */
const NON_OBJECT_ARM_KINDS: ReadonlySet<IrType["kind"]> = new Set<IrType["kind"]>([
  "f64",
  "string",
  "bool",
  "nullT",
  "undefinedT",
  "bigint",
  "symbol",
]);

/** What the dyn helpers need beyond the walker host: interned immortal
 * unit instances (undefined-armed dynCheck targets build them). */
export interface DynHost extends WalkerHost {
  unitInstanceRef(unionId: string, tag: number): string;
  /** See LlEmitter.retypeGuardRef. */
  retypeGuardRef(unionId: string): string;
  /** See ClassHost.virtualEntry. */
  virtualEntry?(implFn: string): string;
  /** See ClassHost.programLifetime. */
  readonly programLifetime?: ReadonlySet<string>;
  /** The immortal ABSENT field-slot state of an undefined-armed union. */
  absentInstanceRef(unionId: string): string;
  /** The emitted code can queue work for the event loop: the program runs
   * it before it ends (LlEmitter.usesTimers). */
  keepLoopLive(): void;
  /** The optional checked-dynamic field slot's ABSENT marker. */
  dynAbsentRef(): string;
  /** The shared adapter record: live array capsules read its `arrayOps`, so a
   * narrower return type would hand the native compiler a copy without it. */
  liveDynRefAdapter(t: IrType): LlStreamTypedRefAdapter;
  /** See moduleUsesDynBuiltinStream. */
  usesDynBuiltinStream?(): boolean;
  /** The JavaScript object model build is on: an array it holds may keep
   * elements past its dense prefix, so the keyed read answers `length`
   * from the array's own length rather than the prefix field. */
  jsObjectModel?(): boolean;
  /** The call that constructs empty storage of a typed Map or Set type
   * (expr-containers.ts checkedCollectionNewCall), or null for a type no
   * untyped collection converts to. */
  checkedCollectionNew?(t: IrType & { kind: "map" | "set" }): string | null;
  liveDynUnionRefAdapter(t: IrType & { kind: "union" }): string;
  /** The module has declaration-typed boundary casts (IrModule.declBoundary). */
  declBoundary?(): boolean;
  /** The program links the adoption unit (RuntimeFeatures declAdopt): a
   * typed slot's checked conversion keeps one identity with the dynamic
   * value it was converted from (dynCheckAdoptingHelper). */
  declAdopt?(): boolean;
  /** The program links Node islands (IrModule.nodeIsland): a value an
   * island made is a handle whose members live in Node, and a checked
   * conversion reads them there; a kind in ISLAND_ADOPTED_KINDS converts
   * through its island-aware functions. */
  nodeIslands?(): boolean;
  dynPromiseAdapter(t: IrType): string;
  isErrorClass(className: string): boolean;
  classSubtypes(className: string): readonly string[];
  /** The classes outside `classSubtypes(className)` that an instance of
   * `className` can be statically typed as: its ancestors (emitter.ts
   * classHolders), nearest first. */
  classHolders(className: string): readonly string[];
  /** The i1 test, appended to `B`, that the borrowed instance `object`,
   * statically a `staticClassName`, is a `className`: the test an
   * `instanceOf` expression emits (narrow-guards.ts emitClassMembership). */
  classMembership(
    B: BlockBuilder,
    object: string,
    staticClassName: string,
    className: string,
  ): string;
  /** The strict subclasses whose class-value constructor takes the same
   * arguments as `className`'s (classValueAbiEquals): the class values a
   * checked `classval` slot accepts besides its own class. */
  classValueSubtypes(className: string): readonly string[];
  /** emitter.ts's pendingTestLines: the inline pending-exception test. */
  pendingTestLines(dest: string): string[];
  /** The closures with a jsval body (IrFunction.jsEntry) on targets with
   * jsval words, which the box builders give a jsval entry. */
  jsEntryClosures?(): readonly JsEntryClosure[];
  /** The view bodies whose closures box as the function they forward to
   * (IrFunction.boxesSource). */
  boxedViews?(): readonly BoxedView[];
  /** The entry point and JavaScript name of each named function the module
   * makes closures of (LlEmitter.closureNames). */
  closureNames?(): readonly { entry: string; name: string }[];
  /** The entry point and printed source text of each function the module
   * boxes into a checked value that keeps its text
   * (LlEmitter.closureSources). */
  closureSources?(): readonly { entry: string; text: string }[];
  /** The module's mutable globals are per thread (a Worker program or a
   * thread-instanced library), so the state a helper keeps is too. */
  threadLocalState?: boolean;
  /** emitter.ts's pendingBailReleaseLines: what a bail releases of the
   * call its pending test follows. */
  pendingBailReleaseLines(type: IrType, value: string): string[];
}

/** A closure with a jsval body (IrFunction.jsEntry), for the box builders. */
export interface JsEntryClosure {
  /** The closure's entry symbol (ScrClosure.fn) and signature. */
  closure: string;
  params: readonly IrType[];
  ret: IrType;
  /** The jsval body's entry symbol and signature. */
  body: string;
  bodyParams: readonly IrType[];
  bodyRet: IrType;
}

/** A view body whose closures box as the function they forward to
 * (IrFunction.boxesSource), for the box builders. */
export interface BoxedView {
  /** The view's entry symbol (ScrClosure.fn) and signature. */
  closure: string;
  params: readonly IrType[];
  ret: IrType;
  /** The type of the function in the view's first capture. */
  source: IrType & { kind: "func" };
}

const FN_ATTRS = "#0";

/** scr_dyn_builtin_stream_check's kind for a runtime stream class (the
 * numbering of scr_dyn_builtin_class.c), or null. */
function builtinStreamKind(className: string): number | null {
  const kinds: Record<string, number> = {
    "%Readable": 2,
    "%Writable": 3,
    "%Duplex": 4,
    "%Transform": 5,
    "%PassThrough": 6,
  };
  return kinds[className] ?? null;
}

/** Unions whose discriminant has fewer string literals keep one literal test
 * per arm (dispatchValues): one runtime lookup costs about what a few
 * literal tests do. */
const DISCRIMINANT_DISPATCH_VALUES = 4;

export class LlDyn {
  private readonly dynMatchers = new Map<string, string>();
  private readonly dynBuilders = new Map<string, string>();
  /** The adopting variants of checked conversions (dynCheckAdoptingHelper),
   * apart from dynBuilders: its size numbers the plain helpers, and a
   * program that adopts keeps every one of their names. */
  private readonly dynAdopters = new Set<string>();
  private readonly toDynFns = new Map<string, string>();
  private readonly dynFuncThunks = new Map<string, string>();
  private readonly dynFuncBoxes = new Map<string, string>();
  private readonly jsEntryThunks = new Map<string, string>();
  private readonly dynCheckBoundFuncs = new Map<string, string>();
  private readonly dynFuncAdapters = new Map<string, string>();
  private readonly messageListeners = new Map<string, string | null>();
  private readonly messageReaders = new Map<string, string>();
  private readonly promiseDynAdapters = new Map<string, string>();
  private readonly mapDynOps = new Map<string, string>();
  private dynToStrFn: string | null = null;
  private caughtToDynFn: string | null = null;
  private readonly helperMemo = new Map<string, string>();
  private readonly recursiveShapes = new Map<string, boolean>();
  private readonly holdsRecursiveShapes = new Map<string, boolean>();
  /** Emitted function definitions, in interning order. */
  readonly defs: string[] = [];

  private readonly recordViewTables = new Map<string, string>();

  constructor(private readonly host: DynHost) {}

  /** Journal replay (emit-journal.ts): builds or finds the helper a chunk
   * emitter recorded, and answers its name. */
  replayHelper(op: string, args: readonly unknown[]): string {
    switch (op) {
      case "dyn.collectionDynOps":
        return this.collectionDynOps(args[0] as IrType & { kind: "map" | "set" });
      case "dyn.dynMatchHelper":
        return this.dynMatchHelper(args[0] as IrType, args[1] as boolean);
      case "dyn.jsonSchema":
        return this.jsonSchema(args[0] as IrType);
      case "dyn.recordNameTable": {
        const shapeId = args[0] as string;
        return this.recordNameTable(shapeId, this.host.recordsById.get(shapeId)!).names;
      }
      case "dyn.jsonParseHelper":
        return this.jsonParseHelper(args[0] as IrType)!;
      case "dyn.dynCheckHelper":
        return this.dynCheckHelper(args[0] as IrType, args[1] as boolean, args[2] === true);
      case "dyn.dynCheckAdoptingHelper":
        return this.dynCheckAdoptingHelper(
          args[0] as IrType,
          args[1] as boolean,
          args[2] as boolean,
          args[3] === true,
        );
      case "dyn.toDynHelper":
        return this.toDynHelper(args[0] as IrType);
      case "dyn.promiseDynAdapterHelper":
        return this.promiseDynAdapterHelper(args[0] as IrType);
      case "dyn.dynFuncThunkHelper":
        return this.dynFuncThunkHelper(args[0] as IrType & { kind: "func" });
      case "dyn.dynFuncBoxHelper":
        return this.dynFuncBoxHelper(args[0] as IrType & { kind: "func" });
      case "dyn.jsEntryThunk":
        return this.jsEntryThunk(args[0] as string, args[1] as IrType[], args[2] as IrType);
      case "dyn.unnamedFuncBoxHelper":
        return this.unnamedFuncBoxHelper(args[0] as IrType & { kind: "func" }) ?? "";
      case "dyn.dynFuncAdapterHelper":
        return this.dynFuncAdapterHelper(args[0] as IrType & { kind: "func" }, args[1] === true);
      case "dyn.dynCheckBoundFuncHelper":
        return this.dynCheckBoundFuncHelper(args[0] as IrType & { kind: "func" });
      case "dyn.dynToStrHelper":
        return this.dynToStrHelper();
      case "dyn.dynIterNHelper":
        return this.dynIterNHelper();
      case "dyn.dynDestrCheckHelper":
        return this.dynDestrCheckHelper();
      case "dyn.dynKeyGetHelper":
        return this.dynKeyGetHelper();
      case "dyn.dynComputedKeyGetHelper":
        return this.dynComputedKeyGetHelper();
      case "dyn.caughtToDynHelper":
        return this.caughtToDynHelper();
      case "dyn.messageListenerHelper":
        return this.messageListenerHelper(args[0] as IrType & { kind: "func" }) ?? "";
      case "dyn.messageReaderHelper":
        return this.messageReaderHelper(args[0] as IrType);
      default:
        throw new InternalCompilerError(`llvm emitter bug: no dyn helper replay ${op}`);
    }
  }

  /** The types a dyn matcher or builder for `t` checks structurally: record
   * fields and index values, array elements and union arms. */
  private structuralChildren(t: IrType): readonly IrType[] {
    switch (t.kind) {
      case "record": {
        const shape = this.host.recordsById.get(t.shapeId);
        if (!shape) return [];
        const fields = shape.fields.map((f) => f.type);
        return shape.indexValue ? [...fields, shape.indexValue] : fields;
      }
      case "array":
        return [t.elem];
      case "union":
        return this.host.unionsById.get(t.unionId)?.arms ?? [];
      default:
        return [];
    }
  }

  /** A record or array type that reaches itself through its fields,
   * elements or union arms. Only these can describe a cyclic dyn value, so
   * only their matchers and builders track visited values. */
  private isRecursiveShape(t: IrType): boolean {
    if (t.kind !== "record" && t.kind !== "array") return false;
    const key = typeKey(t);
    const known = this.recursiveShapes.get(key);
    if (known !== undefined) return known;
    const seen = new Set<string>();
    const pending = [...this.structuralChildren(t)];
    let recursive = false;
    while (pending.length > 0 && !recursive) {
      const next = pending.pop()!;
      const nextKey = typeKey(next);
      if (nextKey === key) recursive = true;
      else if (!seen.has(nextKey)) {
        seen.add(nextKey);
        pending.push(...this.structuralChildren(next));
      }
    }
    this.recursiveShapes.set(key, recursive);
    return recursive;
  }

  /** A type with a recursive shape among the types it reaches. Its matcher
   * and builder keep one visit session open for all of its members, so a
   * dyn value reached through two of them converts once. */
  private holdsRecursiveShape(t: IrType): boolean {
    const key = typeKey(t);
    const known = this.holdsRecursiveShapes.get(key);
    if (known !== undefined) return known;
    const seen = new Set<string>([key]);
    const pending = [...this.structuralChildren(t)];
    let holds = false;
    while (pending.length > 0 && !holds) {
      const next = pending.pop()!;
      const nextKey = typeKey(next);
      if (seen.has(nextKey)) continue;
      seen.add(nextKey);
      if (this.isRecursiveShape(next)) holds = true;
      else pending.push(...this.structuralChildren(next));
    }
    this.holdsRecursiveShapes.set(key, holds);
    return holds;
  }

  /** `name` around the structural body `${name}_body`, inside one visit
   * session of the runtime. A recursive shape's matcher ("match") answers
   * true for a (value, matcher) pair it is already checking further up the
   * stack. A recursive shape's builder ("build") answers the value it
   * already built for the same dyn value in the session, so cycles and
   * shared values keep their identity. Matchers ("visit") and builders
   * ("memo") of types holding recursive shapes only keep the session open
   * across their members. */
  private emitVisitWrapper(
    name: string,
    t: IrType,
    mode: "match" | "visit" | "build" | "memo",
  ): void {
    const host = this.host;
    const what = mode === "match" || mode === "build" ? "visits tracked" : "one visit session";
    if (mode === "match" || mode === "visit") {
      host.declare(`declare zeroext i1 @scr_dyn_match_visit(ptr, ptr, ptr)`);
      this.defs.push(
        `define internal zeroext i1 @${name}(ptr %d) ${FN_ATTRS} { ; matches ${llvmCommentText(typeKey(t))}, ${llvmCommentText(what)}`,
        `entry:`,
        `  %ok = call zeroext i1 @scr_dyn_match_visit(ptr %d, ptr ${mode === "match" ? `@${name}` : "null"}, ptr @${name}_body)`,
        `  ret i1 %ok`,
        `}`,
        ``,
      );
      return;
    }
    const retain = mode === "build" ? vAdapters(host, t).retain : "null";
    host.declare(`declare ptr @scr_dyn_build_visit(ptr, ptr, ptr, ptr, ptr)`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %path) ${FN_ATTRS} { ; check ${llvmCommentText(typeKey(t))}, ${llvmCommentText(what)}`,
      `entry:`,
      `  %r = call ptr @scr_dyn_build_visit(ptr %d, ptr %path, ptr ${mode === "build" ? `@${name}` : "null"}, ptr @${name}_body, ptr ${retain})`,
      `  ret ptr %r`,
      `}`,
      ``,
    );
  }

  /** The runtime call that gives a matcher or builder body a capsule's
   * dyn view: inside a visit session (`wrapped`), a capsule keeps the view
   * it was first given, so an outer visit can keep reading it. */
  private viewFn(wrapped: boolean): string {
    const fn = wrapped ? "scr_dyn_visit_view" : "scr_dyn_typed_ref_peek";
    this.host.declare(`declare ptr @${fn}(ptr)`);
    return fn;
  }

  /** In a recursive shape's builder body: record `value`, just allocated
   * for %d, before its members are built. */
  private recordBuilt(B: BlockBuilder, name: string, value: string): void {
    this.host.declare(`declare void @scr_dyn_build_add(ptr, ptr, ptr)`);
    B.line(`call void @scr_dyn_build_add(ptr %d, ptr @${name}, ptr ${value})`);
  }

  /** Whether a builder of `def` may pick a plain object's arm by its literal
   * discriminator alone inside a trusted build (scr_dyn_trust_enter): the
   * arms' literals are disjoint, and every arm without a literal has a kind
   * no plain object matches. The value then matched exactly one arm with a
   * literal, the arm whose literal it carries. */
  private trustedArmByLiteral(def: IrUnionDef): boolean {
    const discriminant = def.discriminant;
    if (!discriminant) return false;
    const seen = new Set<string>();
    for (const { values } of discriminant.cases) {
      for (const value of values) {
        const key = `${typeof value}:${String(value)}`;
        if (seen.has(key)) return false;
        seen.add(key);
      }
    }
    return def.arms.every(
      (arm, tag) =>
        discriminant.cases.some((candidate) => candidate.tag === tag) ||
        NON_OBJECT_ARM_KINDS.has(arm.kind),
    );
  }

  /** Per arm of `def`, the dyn kind of the values a builder may convert into
   * that arm without matching its structure inside a trusted build, or null.
   * A value there already matched one of the union's arms, so the arm is
   * known when it is the only arm that takes values of its kind: the arm
   * whose literal a plain object carries (trustedArmByLiteral), or the one
   * arm a plain object or an array can match at all. */
  private trustedArmKinds(def: IrUnionDef): (number | null)[] {
    const byLiteral = this.trustedArmByLiteral(def);
    const objectArms = def.arms.flatMap((arm, tag) =>
      NON_OBJECT_ARM_KINDS.has(arm.kind) ? [] : [tag],
    );
    return def.arms.map((arm, tag) => {
      if (def.discriminant?.cases.some((candidate) => candidate.tag === tag))
        return byLiteral ? DYN_KIND.OBJ : null;
      if (objectArms.length !== 1 || objectArms[0] !== tag) return null;
      if (arm.kind === "array") return DYN_KIND.ARR;
      if (arm.kind === "record" && this.host.recordsById.get(arm.shapeId)?.tuple !== true)
        return DYN_KIND.OBJ;
      return null;
    });
  }

  /** The arms of `def`, in the match order `order`, that a typed capsule of
   * the arm's own type takes before any arm is tested (capsuleArmFirst):
   * those whose values box as capsules. Empty when that test would repeat
   * the first arm's own: the union's only such arm is tested first and has
   * no literal guard to read before it (`R | undefined`). */
  private capsuleArms(def: IrUnionDef, order: readonly number[]): number[] {
    const arms = order.filter((tag) => {
      const arm = def.arms[tag]!;
      return arm.kind === "record" || arm.kind === "array" || isDynTypedRefType(arm);
    });
    const first = order[0];
    const guarded = def.discriminant?.cases.some((candidate) => candidate.tag === first) === true;
    return arms.length === 1 && arms[0] === first && !guarded ? [] : arms;
  }

  /** A typed capsule whose type is one of `arms` is that arm: branch to
   * `hits[tag]` for the first arm whose own capsule test `%d` passes
   * (typedRefMatches, the test the arm's matcher and builder start with),
   * and then for the first class arm an ancestor's capsule holds an
   * instance of (heldInstanceBranch),
   * before any arm reads a member through a view. The capsule holds a
   * native value of the arm's type, and the arm's builder unboxes it: one
   * object, no copy. An arm with a literal guard is taken only when the
   * record holds one of the arm's literals (capsuleLiteralGuard): record
   * types that differ only in their literals share one layout and one type
   * key, so the type alone does not say which literal the record carries.
   * Without this, each literal guard tested first copied the record into
   * its dyn view to read one member, and a wider record arm tried first
   * accepted a copy of it. Every other value, a capsule of no arm's type,
   * and a capsule of an arm's type that holds another literal continue
   * after the test, where the arms' own tests decide. */
  private capsuleArmFirst(
    B: BlockBuilder,
    def: IrUnionDef,
    arms: readonly number[],
    hits: readonly string[],
  ): void {
    if (arms.length === 0) return;
    const capsule = B.tmp();
    B.line(`${capsule} = icmp eq i32 ${this.kindOf(B, "%d")}, ${DYN_KIND.TYPED_REF}`);
    const own = B.newLabel("du.own");
    const other = B.newLabel("du.other");
    B.condBr(capsule, own, other);
    B.startBlock(own);
    for (const tag of arms) {
      const arm = def.arms[tag]!;
      const next = B.newLabel("du.own.n");
      const guard = def.discriminant?.cases.find((candidate) => candidate.tag === tag);
      if (guard && def.discriminant && arm.kind === "record") {
        const typed = B.newLabel("du.own.g");
        B.condBr(this.typedRefMatches(B, arm), typed, next);
        B.startBlock(typed);
        // A capsule has one type: when its record holds another literal,
        // no later arm's capsule test passes either.
        this.capsuleLiteralGuard(
          B,
          arm.shapeId,
          def.discriminant.field,
          guard.values,
          hits[tag]!,
          other,
        );
      } else B.condBr(this.typedRefMatches(B, arm), hits[tag]!, next);
      B.startBlock(next);
    }
    // No arm's own capsule: a capsule of an ancestor of a class arm is that
    // arm when the instance it holds is of the arm's class.
    for (const tag of arms) {
      const arm = def.arms[tag]!;
      const holders = this.capsuleHolders(arm);
      if (arm.kind !== "object" || holders.length === 0) continue;
      const next = B.newLabel("du.held.n");
      this.heldInstanceBranch(B, arm.className, holders, hits[tag]!, next);
      B.startBlock(next);
    }
    B.br(other);
    B.startBlock(other);
  }

  /** In a block where `%d` is a capsule of the record type `shapeId`:
   * branch to `yes` when the record's member `field` holds one of
   * `values`, the literals of a union arm of that type, and to `no`
   * otherwise. The member is an ordinary string, number or boolean slot
   * (discriminantField) and is read from the record itself, as typed code
   * reads it: nothing is copied and no view is built. */
  private capsuleLiteralGuard(
    B: BlockBuilder,
    shapeId: string,
    field: string,
    values: readonly (string | number | boolean)[],
    yes: string,
    no: string,
  ): void {
    const host = this.host;
    const shape = host.recordsById.get(shapeId);
    const index = shape?.fields.findIndex((entry) => entry.name === field) ?? -1;
    const type = index < 0 ? undefined : shape!.fields[index]!.type;
    const literals = values.filter((value) =>
      type?.kind === "string"
        ? typeof value === "string"
        : type?.kind === "f64"
          ? typeof value === "number"
          : type?.kind === "bool" && typeof value === "boolean",
    );
    // A slot no literal comparison reads (none of the arm's literals has
    // the slot's type): the arms' own tests decide.
    if (type === undefined || literals.length === 0) {
      B.br(no);
      return;
    }
    const record = this.payloadOf(B, "%d", "ptr");
    const slot = B.tmp();
    B.line(
      `${slot} = getelementptr inbounds %${mangleRecordStruct(shapeId)}, ptr ${record}, i64 0, i32 ${index + host.nullableUnions.fieldBase(shapeId)} ; .${llvmCommentText(field)}`,
    );
    const held = loadStructField(B, host.sizeType, slot, type, false);
    if (type.kind === "string") {
      host.declare(`declare zeroext i1 @scr_str_eq(ptr, ptr)`);
      const present = B.tmp();
      const compare = B.newLabel("du.own.s");
      B.line(`${present} = icmp ne ptr ${held}, null`);
      B.condBr(present, compare, no);
      B.startBlock(compare);
    }
    literals.forEach((value, k) => {
      const matches = B.tmp();
      if (typeof value === "string")
        B.line(
          `${matches} = call zeroext i1 @sc_str_eq(ptr ${held}, ptr ${host.internLiteral(value)})`,
        );
      else if (typeof value === "number")
        B.line(`${matches} = fcmp oeq double ${held}, ${f64Lit(value)}`);
      else B.line(`${matches} = icmp eq i1 ${held}, ${String(value)}`);
      const next = k === literals.length - 1 ? no : B.newLabel("du.own.l");
      B.condBr(matches, yes, next);
      if (next !== no) B.startBlock(next);
    });
  }

  /** The order a dyn value tries a union's arms in: the canonical order,
   * except that among the record arms, those with more required fields go
   * first, then those with more fields. Records are width-tolerant, so an
   * arm with fewer fields (`{}`, or one whose fields are all optional,
   * matches every object) would otherwise take an object that a wider arm
   * also matches and drop the fields only the wider arm has. */
  private unionArmOrder(def: IrUnionDef): number[] {
    const width = (i: number): [number, number] | null => {
      const arm = def.arms[i]!;
      if (arm.kind !== "record") return null;
      const shape = this.host.recordsById.get(arm.shapeId);
      if (!shape || shape.tuple) return null;
      const required = shape.fields.filter(
        (field) =>
          field.type.kind !== "union" ||
          !this.host.unionsById.get(field.type.unionId)?.arms.some((x) => x.kind === "undefinedT"),
      ).length;
      return [required, shape.fields.length];
    };
    const order = def.arms.map((_, i) => i);
    const records = order.filter((i) => width(i) !== null);
    const widest = [...records].sort((x, y) => {
      const [rx, fx] = width(x)!;
      const [ry, fy] = width(y)!;
      return ry - rx || fy - fx || x - y;
    });
    records.forEach((slot, k) => (order[slot] = widest[k]!));
    return order;
  }

  /** The string literals of `def`'s discriminant when its arms are chosen
   * by reading the discriminant once (unionArmsByDiscriminant), or null
   * when the union keeps one literal test per arm: some literal is not a
   * string, or there are fewer than DISCRIMINANT_DISPATCH_VALUES. */
  private dispatchValues(def: IrUnionDef): string[] | null {
    const values: string[] = [];
    for (const guard of def.discriminant?.cases ?? []) {
      if (guard.values.length === 0) return null;
      for (const value of guard.values) {
        if (typeof value !== "string") return null;
        if (!values.includes(value)) values.push(value);
      }
    }
    return values.length < DISCRIMINANT_DISPATCH_VALUES ? null : values;
  }

  /** Branches to `hits[tag]` for the first arm in `order` that `%d` matches
   * (unionArmMatch), or to `none` when no arm does, for
   * a union whose discriminant literals are `values` (dispatchValues). The
   * discriminant is read once (scr_dyn_discriminant_case, against the
   * constant `table`), and only the arms whose literal it holds and the arms
   * without a literal are tested, in `order`: every other arm's literal test
   * fails. An arm's failed check can run a getter that changes the
   * discriminant, so it is read again after each one; when its case
   * changed, the tests continue arm by arm after the failed arm, as they
   * would have run from the first arm. A value the runtime cannot classify
   * that way (an accessor, an inherited discriminant) takes the tests arm by
   * arm. */
  private unionArmsByDiscriminant(
    B: BlockBuilder,
    def: IrUnionDef,
    values: readonly string[],
    order: readonly number[],
    hits: readonly string[],
    none: string,
    preserveRefs: boolean,
    table: string,
    trustedKinds: readonly (number | null)[] = def.arms.map(() => null),
  ): void {
    const discriminant = def.discriminant!;
    const literalsOf = (tag: number): readonly (string | number | boolean)[] | null =>
      discriminant.cases.find((candidate) => candidate.tag === tag)?.values ?? null;
    const host = this.host;
    this.defs.push(
      `${table} = private unnamed_addr constant [${values.length} x ptr] [${values.map((value) => `ptr ${host.internLiteral(value)}`).join(", ")}]`,
      ``,
    );
    host.declare(`declare i32 @scr_dyn_discriminant_case(ptr, ptr, ptr, ${host.sizeType})`);
    const classify = (): string => {
      const index = B.tmp();
      B.line(
        `${index} = call i32 @scr_dyn_discriminant_case(ptr %d, ptr ${host.internLiteral(discriminant.field)}, ptr ${table}, ${host.sizeType} ${values.length})`,
      );
      return index;
    };
    // The arm-by-arm tests, entered at any arm (`from[i]` tests order[i]
    // and the arms after it).
    const tests = B.newLabel("du.tests");
    const from = order.map((_, i) => (i === 0 ? tests : B.newLabel("du.t")));
    const after = (position: number): string =>
      position + 1 < order.length ? from[position + 1]! : none;
    // Tests the arms a value in case `k` (-1: no literal) can match.
    const tryCase = (k: number): void => {
      const value = k < 0 ? null : values[k]!;
      const positions = order
        .map((_, position) => position)
        .filter((position) => {
          const literals = literalsOf(order[position]!);
          return literals === null || (value !== null && literals.includes(value));
        });
      if (positions.length === 0) {
        B.br(none);
        return;
      }
      positions.forEach((position, index) => {
        const tag = order[position]!;
        const failed = B.newLabel("du.c.f");
        this.unionArmStructure(B, def, tag, hits[tag]!, failed, preserveRefs, trustedKinds[tag]!);
        B.startBlock(failed);
        const next = index === positions.length - 1 ? none : B.newLabel("du.c.n");
        const same = B.tmp();
        B.line(`${same} = icmp eq i32 ${classify()}, ${k}`);
        B.condBr(same, next, after(position));
        if (next !== none) B.startBlock(next);
      });
    };
    const index = classify();
    const unmatched = B.newLabel("du.none");
    const cases = values.map(() => B.newLabel("du.case"));
    B.terminate(
      `switch i32 ${index}, label %${tests} [ i32 -1, label %${unmatched} ${cases.map((label, k) => `i32 ${k}, label %${label}`).join(" ")} ]`,
    );
    values.forEach((_, k) => {
      B.startBlock(cases[k]!);
      tryCase(k);
    });
    B.startBlock(unmatched);
    tryCase(-1);
    order.forEach((tag, position) => {
      B.startBlock(from[position]!);
      this.unionArmMatch(
        B,
        def,
        tag,
        hits[tag]!,
        after(position),
        preserveRefs,
        trustedKinds[tag]!,
      );
    });
  }

  /** Branch to a variant only after its literal discriminator and complete
   * structure match. Use the same path for predicates and builders. With a
   * `trustedKind` (builders, trustedArmKinds), a value of that dyn kind
   * inside a trusted build skips the structure match once its literal
   * matched. */
  private unionArmMatch(
    B: BlockBuilder,
    def: IrUnionDef,
    tag: number,
    yes: string,
    no: string,
    preserveRefs = false,
    trustedKind: number | null = null,
  ): void {
    const guard = def.discriminant?.cases.find((candidate) => candidate.tag === tag);
    if (guard && def.discriminant) {
      const structure = B.newLabel("du.shape");
      const field = this.host.internLiteral(def.discriminant.field);
      guard.values.forEach((value, index) => {
        const suffix =
          typeof value === "string" ? "str" : typeof value === "boolean" ? "bool" : "num";
        const ty = typeof value === "string" ? "ptr" : typeof value === "boolean" ? "i1" : "double";
        const operand =
          typeof value === "string"
            ? this.host.internLiteral(value)
            : typeof value === "boolean"
              ? String(value)
              : f64Lit(value);
        this.host.declare(
          `declare zeroext i1 @scr_dyn_field_eq_${suffix}(ptr, ptr, ${ty}${ty === "i1" ? " zeroext" : ""})`,
        );
        const matches = B.tmp();
        B.line(
          `${matches} = call zeroext i1 @scr_dyn_field_eq_${suffix}(ptr %d, ptr ${field}, ${ty} ${operand})`,
        );
        const next = index === guard.values.length - 1 ? no : B.newLabel("du.literal");
        B.condBr(matches, structure, next);
        if (index !== guard.values.length - 1) B.startBlock(next);
      });
      B.startBlock(structure);
    }
    this.unionArmStructure(B, def, tag, yes, no, preserveRefs, trustedKind);
  }

  /** The part of unionArmMatch past the arm's literal test. With a
   * `trustedKind`, a value of that dyn kind inside a trusted build skips the
   * structure match. */
  private unionArmStructure(
    B: BlockBuilder,
    def: IrUnionDef,
    tag: number,
    yes: string,
    no: string,
    preserveRefs: boolean,
    trustedKind: number | null = null,
  ): void {
    if (trustedKind !== null) {
      this.host.declare(`declare zeroext i1 @scr_dyn_trusted_build()`);
      const kind = this.kindOf(B, "%d");
      const sameKind = B.tmp();
      const trusted = B.tmp();
      const skip = B.tmp();
      B.line(`${sameKind} = icmp eq i32 ${kind}, ${trustedKind}`);
      B.line(`${trusted} = call zeroext i1 @scr_dyn_trusted_build()`);
      B.line(`${skip} = and i1 ${sameKind}, ${trusted}`);
      const full = B.newLabel("du.full");
      B.condBr(skip, yes, full);
      B.startBlock(full);
    }
    const matches = B.tmp();
    B.line(
      `${matches} = call zeroext i1 @${this.dynMatchHelper(def.arms[tag]!, preserveRefs)}(ptr %d)`,
    );
    B.condBr(matches, yes, no);
  }

  private get S(): "i32" | "i64" {
    return this.host.sizeType;
  }
  private abiOffset(native64: number, wasm32: number): number {
    return this.S === "i32" ? wasm32 : native64;
  }
  private get indexMaxDiv10(): string {
    return this.S === "i32" ? "429496728" : "1844674407370955160";
  }

  /** The value LLVM type of a dynCheck result / toDyn operand for `t`. */
  private valTy(t: IrType): string {
    return t.kind === "f64" || t.kind === "procStream"
      ? "double"
      : t.kind === "bool"
        ? "i1"
        : "ptr";
  }

  private collectionDynOps(t: IrType & { kind: "map" | "set" }): string {
    const key = typeKey(t);
    const prior = this.mapDynOps.get(key);
    if (prior) return prior;
    const name = this.host.contentSymbol("sc_map_dyn_", key);
    this.mapDynOps.set(key, name);
    this.host.journalAllocated?.(name, "dyn.collectionDynOps", [t]);
    const keyType = t.kind === "map" ? t.key : t.elem;
    const valueType: IrType = t.kind === "map" ? t.value : { kind: "f64" };
    const emitSlot = (type: IrType, role: string): void => {
      const ty = this.valTy(type);
      const unpack =
        ty === "double"
          ? "bitcast i64 %slot to double"
          : ty === "i1"
            ? "trunc i64 %slot to i1"
            : "inttoptr i64 %slot to ptr";
      const pack =
        ty === "double"
          ? "bitcast double %value to i64"
          : ty === "i1"
            ? "zext i1 %value to i64"
            : "ptrtoint ptr %value to i64";
      // Collection reads expose the original mutable element, including
      // records/arrays inside unions, rather than a detached dyn snapshot.
      const B = new BlockBuilder();
      B.line(`%value = ${unpack}`);
      // A string-key union's collection stores key strings for its unit
      // arms (string-union-keys.ts): the slot is decoded before it is boxed
      // and encoded after it is unboxed.
      const storesKeyStrings = role === "key" && this.host.nullableUnions.stringKey(type) !== null;
      if (storesKeyStrings) {
        const decoded = decodeBorrowedKeyIn(B, this.host, type, "%value");
        B.line(`%result = call ptr @${this.toDynHelper(type)}(${ty} ${decoded.value})`);
        // The string of an escaped key is a temporary: the box holds its own.
        if (decoded.temporary !== null) releaseKeyTemporary(B, this.host, decoded.temporary);
      } else if (
        type.kind === "union" &&
        this.host.unionsById.get(type.unionId)?.arms.some(streamTypedRefEligible)
      ) {
        B.line(`%result = call ptr @${this.host.liveDynUnionRefAdapter(type)}(ptr %value)`);
      } else if (type.kind === "record" || type.kind === "array") {
        const adapter = this.host.liveDynRefAdapter(type);
        const rc = vAdapters(this.host, type);
        const typeId = typeKey(type);
        B.line(
          `%result = call ptr ${typedRefConstructor(this.host, type)}(ptr %value, ptr ${rc.retain}, ptr ${rc.release}, ptr ${this.host.cstr(typeId)}, ${this.S} ${Buffer.byteLength(typeId, "utf8")}, ptr @${adapter.snapshot}, ptr ${adapter.commit})`,
        );
        for (const line of bindLiveArrayOps(this.host, adapter, "%result")) B.line(line);
      } else {
        B.line(`%result = call ptr @${this.toDynHelper(type)}(${ty} %value)`);
      }
      B.terminate("ret ptr %result");
      const unbox = this.dynCheckHelper(type);
      this.defs.push(
        `define internal ptr @${name}_${role}_box(i64 %slot) ${FN_ATTRS} {`,
        B.render(),
        `}`,
        "",
      );
      if (storesKeyStrings) {
        const U = new BlockBuilder();
        U.line(`%value = call ptr @${unbox}(ptr %d, ptr null)`);
        // The slot is owned: an escaped key (+1) takes the place of the
        // unboxed string (+1), which is released.
        const key = encodeCollectionKeyIn(U, this.host, type, "%value");
        if (key.temporary !== null) {
          this.host.declare(`declare void @scr_str_release(ptr)`);
          const swapped = U.tmp();
          U.line(`${swapped} = icmp ne ptr ${key.temporary}, null`);
          const drop = U.newLabel("ukey.swap"),
            done = U.newLabel("ukey.slot");
          U.condBr(swapped, drop, done);
          U.startBlock(drop);
          U.line(`call void @scr_str_release(ptr %value)`);
          U.br(done);
          U.startBlock(done);
        }
        U.line(`%result = ptrtoint ptr ${key.stored} to i64`);
        U.terminate("ret i64 %result");
        this.defs.push(
          `define internal i64 @${name}_${role}_unbox(ptr %d) ${FN_ATTRS} {`,
          U.render(),
          `}`,
          "",
        );
        return;
      }
      this.defs.push(
        `define internal i64 @${name}_${role}_unbox(ptr %d) ${FN_ATTRS} {`,
        `  %value = call ${ty === "i1" ? "zeroext i1" : ty} @${unbox}(ptr %d, ptr null)`,
        `  %result = ${pack}`,
        `  ret i64 %result`,
        `}`,
        "",
      );
    };
    emitSlot(keyType, "key");
    emitSlot(valueType, "value");
    this.defs.push(
      `@${name} = internal constant { ptr, ptr, ptr, ptr, ptr, ptr } { ptr ${this.host.cstr(key)}, ptr @${name}_key_box, ptr @${name}_key_unbox, ptr @${this.dynMatchHelper(keyType)}, ptr @${name}_value_box, ptr @${name}_value_unbox }`,
      "",
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── dyn node plumbing ─────────────────────────────────────────────── */

  /** A `dynCheck` whose guarding test already proved the kind of its
   * value (dynCheck.kindProven): the conversion is a read of the payload,
   * with no check that could fail. Null for any other check. */
  provenCheck(e: IrExpr): (IrExpr & { kind: "dynCheck" }) | null {
    return e.kind === "dynCheck" && e.kindProven === true && e.type.kind === "string" ? e : null;
  }

  /** The string a dyn node `d` of kind string holds, borrowed from `d`
   * (the payload slot at +16); a proven check's read. */
  provenStringPayload(B: BlockBuilder, d: string): string {
    return this.payloadOf(B, d, "ptr");
  }

  /** Loads a dyn node's kind tag (after the size_t rc word). */
  /** i1: the checked-dynamic value `d` is undefined. */
  isUndefined(B: BlockBuilder, d: string): string {
    const is = B.tmp();
    B.line(`${is} = icmp eq i32 ${this.kindOf(B, d)}, ${DYN_KIND.UNDEF}`);
    return is;
  }

  private kindOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const k = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 ${this.abiOffset(8, 4)} ; ->kind`);
    B.line(`${k} = load i32, ptr ${p}`);
    return k;
  }

  /** Loads the 8-byte payload slot at +16 as the given LLVM type. */
  private payloadOf(B: BlockBuilder, d: string, ty: "double" | "ptr" | "i64"): string {
    const p = B.tmp();
    const v = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->v`);
    B.line(`${v} = load ${ty}, ptr ${p}`);
    return v;
  }

  /** Loads v.b (i8 at +16) as i1. */
  private boolOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const raw = B.tmp();
    const b = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->v.b`);
    B.line(`${raw} = load i8, ptr ${p}`);
    B.line(`${b} = trunc i8 ${raw} to i1`);
    return b;
  }

  /** Loads v.arr/v.obj length (size_t at +16). */
  private lenOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const n = B.tmp();
    B.line(`${p} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->v.arr.len`);
    B.line(`${n} = load ${this.S}, ptr ${p}`);
    return n;
  }

  /** The object model build's v.arr.length, one field past region (see the
   * arr payload's comment): the dense prefix unless a far write or a length
   * assignment moved it. Its offset follows the payload's: 64-bit pointers
   * put region at +64 and the length at +72, wasm32's 4-byte ones at +48 and
   * +56 of the payload, +44 absolute. */
  private arrLengthOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const n = B.tmp();
    B.line(
      `${p} = getelementptr inbounds i8, ptr ${d}, i64 ${this.abiOffset(72, 44)} ; ->v.arr.length`,
    );
    B.line(`${n} = load ${this.S}, ptr ${p}`);
    return n;
  }

  /** Loads v.arr.items / v.obj.entries after two size_t fields. */
  private itemsOf(B: BlockBuilder, d: string): string {
    const p = B.tmp();
    const it = B.tmp();
    B.line(
      `${p} = getelementptr inbounds i8, ptr ${d}, i64 ${this.abiOffset(32, 24)} ; ->v.arr.items`,
    );
    B.line(`${it} = load ptr, ptr ${p}`);
    return it;
  }

  /** Loads items[i] (borrowed ScrDyn *). */
  private itemAt(B: BlockBuilder, items: string, i: string): string {
    const p = B.tmp();
    const e = B.tmp();
    B.line(`${p} = getelementptr inbounds ptr, ptr ${items}, ${this.S} ${i}`);
    B.line(`${e} = load ptr, ptr ${p}`);
    return e;
  }

  /** Own property i of object `d` (borrowed key bytes, key length and
   * value), read through the runtime's accessors: the object may be in
   * layout or dictionary mode (scr_dyn.h). */
  private entryAt(
    B: BlockBuilder,
    d: string,
    i: string,
  ): { key: string; keyLen: string; value: string } {
    this.host.declare(`declare ptr @scr_dyn_member_key(ptr, ${this.S})`);
    this.host.declare(`declare ${this.S} @scr_dyn_member_key_len(ptr, ${this.S})`);
    this.host.declare(`declare ptr @scr_dyn_member_value(ptr, ${this.S})`);
    const key = B.tmp();
    const keyLen = B.tmp();
    const value = B.tmp();
    B.line(`${key} = call ptr @scr_dyn_member_key(ptr ${d}, ${this.S} ${i})`);
    B.line(`${keyLen} = call ${this.S} @scr_dyn_member_key_len(ptr ${d}, ${this.S} ${i})`);
    B.line(`${value} = call ptr @scr_dyn_member_value(ptr ${d}, ${this.S} ${i})`);
    return { key, keyLen, value };
  }

  /** An ScrStr's (len, data) pair — len via the %ScrStr header, data the
   * flexible tail at +24. */
  private strParts(B: BlockBuilder, s: string): { len: string; data: string } {
    const lp = B.tmp();
    const len = B.tmp();
    const data = B.tmp();
    B.line(`${lp} = getelementptr inbounds %ScrStr, ptr ${s}, i64 0, i32 1`);
    B.line(`${len} = load ${this.S}, ptr ${lp}`);
    B.line(`${data} = getelementptr inbounds i8, ptr ${s}, i64 ${this.abiOffset(24, 12)} ; ->data`);
    return { len, data };
  }

  /** `call ptr @scr_dyn_retain_v(x)` (+1; immortals skip). */
  private retainDyn(B: BlockBuilder, x: string): string {
    this.host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    const t = B.tmp();
    B.line(`${t} = call ptr @scr_dyn_retain_v(ptr ${x})`);
    return t;
  }

  /** THE immortal undefined dyn value (borrowed — retain to own). */
  private undef(B: BlockBuilder): string {
    this.host.declare(`declare ptr @scr_dyn_undefined()`);
    const t = B.tmp();
    B.line(`${t} = call ptr @scr_dyn_undefined()`);
    return t;
  }

  /** scr_dyn_obj_get with a compile-time key: borrowed member or null. */
  private objGetLit(B: BlockBuilder, d: string, key: string): string {
    this.host.declare(`declare ptr @scr_dyn_obj_get(ptr, ptr, ${this.S})`);
    const t = B.tmp();
    const len = Buffer.byteLength(key, "utf8");
    B.line(
      `${t} = call ptr @scr_dyn_obj_get(ptr ${d}, ptr ${this.host.cstr(key)}, ${this.S} ${len}) ; .${llvmCommentText(key)}`,
    );
    return t;
  }

  /** Branches past the caller's next emission when an undefined-armed
   * field value is the ABSENT state. Returns the label the caller must branch
   * to and start after its emission, or null when the type has no
   * undefined arm. */
  private skipIfAbsent(
    B: BlockBuilder,
    value: string,
    t: IrType & { kind: "union" },
  ): string | null {
    const def = this.host.unionsById.get(t.unionId);
    const utag = def ? def.arms.findIndex((arm) => arm.kind === "undefinedT") : -1;
    if (utag < 0) return null;
    const absent = this.host.fieldAbsentTestIn(B, value, t.unionId);
    const lSkip = B.newLabel("tdr.absent");
    const lSet = B.newLabel("tdr.set");
    B.condBr(absent, lSkip, lSet);
    B.startBlock(lSet);
    return lSkip;
  }

  /** Branches past the caller's next emission when an optional
   * checked-dynamic field value is the ABSENT marker. Returns the label
   * the caller must branch to and start after its emission, or null when
   * the field is not an absentable dyn slot. */
  private skipIfDynAbsent(
    B: BlockBuilder,
    value: string,
    optional: boolean | undefined,
    t: IrType,
  ): string | null {
    if (optional !== true || t.kind !== "dyn") return null;
    const absent = B.tmp();
    B.line(`${absent} = icmp eq ptr ${value}, ${this.host.dynAbsentRef()}`);
    const lSkip = B.newLabel("tdr.absent");
    const lSet = B.newLabel("tdr.set");
    B.condBr(absent, lSkip, lSet);
    B.startBlock(lSet);
    return lSkip;
  }

  /** A checked dyn field value, or the field's ABSENT marker when the
   * source object has no own property of that name (a missing JSON key
   * stays missing; an explicit undefined stays present). Proxy sources
   * answer through their reads, so they count as present. The checked value
   * arrives +1: the missing branch hands it back (the immortal marker takes
   * its slot), the present branch leaves it to the field write. */
  private dynPresenceOf(B: BlockBuilder, d: string, key: string, value: string): string {
    // Only an undefined value can stand for a missing key: every other
    // value is present, and probing for it would read as absent for an
    // own accessor property (a getter has no data entry).
    const isUndef = B.tmp();
    B.line(`${isUndef} = icmp eq i32 ${this.kindOf(B, value)}, ${DYN_KIND.UNDEF}`);
    const kind = this.kindOf(B, d);
    const isObj = B.tmp();
    B.line(`${isObj} = icmp eq i32 ${kind}, ${DYN_KIND.OBJ}`);
    const probe = B.tmp();
    B.line(`${probe} = and i1 ${isUndef}, ${isObj}`);
    const slot = B.slot();
    B.entryAllocas.push(`${slot} = alloca ptr`);
    B.line(`store ptr ${value}, ptr ${slot}`);
    const lProbe = B.newLabel("dcr.dhas");
    const lJoin = B.newLabel("dcr.dhasj");
    B.condBr(probe, lProbe, lJoin);
    B.startBlock(lProbe);
    const own = this.objGetLit(B, d, key);
    const missing = B.tmp();
    B.line(`${missing} = icmp eq ptr ${own}, null`);
    const lMissing = B.newLabel("dcr.dmiss");
    B.condBr(missing, lMissing, lJoin);
    B.startBlock(lMissing);
    this.host.declare(`declare void @scr_dyn_release(ptr)`);
    B.line(`call void @scr_dyn_release(ptr ${value})`);
    B.line(`store ptr ${this.host.dynAbsentRef()}, ptr ${slot}`);
    B.br(lJoin);
    B.startBlock(lJoin);
    const out = B.tmp();
    B.line(`${out} = load ptr, ptr ${slot}`);
    return out;
  }

  /** A checked undefined-armed field value, or the field's ABSENT state
   * when the value is undefined because the source object has no own
   * property of that name (a missing JSON key stays missing; an explicit
   * undefined stays present). Proxy sources answer through their reads, so
   * they count as present. The checked value is a +1 union; replacing it
   * with the immortal absent instance releases nothing (unit instances are
   * immortal too). */
  private presenceOf(
    B: BlockBuilder,
    d: string,
    key: string,
    t: IrType & { kind: "union" },
    value: string,
  ): string {
    const def = this.host.unionsById.get(t.unionId);
    const utag = def ? def.arms.findIndex((arm) => arm.kind === "undefinedT") : -1;
    if (utag < 0) return value;
    const tag = emitUnionTag(B, this.host.nullableUnions.get(t.unionId), value);
    const isUndef = B.tmp();
    B.line(`${isUndef} = icmp eq i32 ${tag}, ${utag}`);
    const kind = this.kindOf(B, d);
    const isObj = B.tmp();
    B.line(`${isObj} = icmp eq i32 ${kind}, ${DYN_KIND.OBJ}`);
    const probe = B.tmp();
    B.line(`${probe} = and i1 ${isUndef}, ${isObj}`);
    const slot = B.slot();
    B.entryAllocas.push(`${slot} = alloca ptr`);
    B.line(`store ptr ${value}, ptr ${slot}`);
    const lProbe = B.newLabel("dcr.has");
    const lJoin = B.newLabel("dcr.hasj");
    B.condBr(probe, lProbe, lJoin);
    B.startBlock(lProbe);
    const own = this.objGetLit(B, d, key);
    const missing = B.tmp();
    const chosen = B.tmp();
    B.line(`${missing} = icmp eq ptr ${own}, null`);
    B.line(
      `${chosen} = select i1 ${missing}, ptr ${this.host.absentInstanceRef(t.unionId)}, ptr ${value}`,
    );
    B.line(`store ptr ${chosen}, ptr ${slot}`);
    B.br(lJoin);
    B.startBlock(lJoin);
    const out = B.tmp();
    B.line(`${out} = load ptr, ptr ${slot}`);
    return out;
  }

  /** Ordinary property lookup, including inherited data and accessors (+1). */
  private objReadLit(B: BlockBuilder, d: string, key: string, held = false): string {
    const read = held ? "scr_dyn_obj_read_held" : "scr_dyn_obj_read";
    this.host.declare(`declare ptr @${read}(ptr, ptr, ${this.S})`);
    const value = B.tmp();
    B.line(
      `${value} = call ptr @${read}(ptr ${d}, ptr ${this.host.cstr(key)}, ${this.S} ${Buffer.byteLength(key, "utf8")})`,
    );
    return value;
  }

  /** A member read for a matcher or builder of `t`: values that can reach a
   * recursive shape go through the runtime's held read, so its visit
   * tracking does not count the read's reference. Returns the value and
   * the matching release. */
  private memberRead(
    B: BlockBuilder,
    key: string,
    t: IrType,
    d = "%d",
  ): { value: string; release: string } {
    // An accessor slot reads the getter or setter of the accessor property
    // the checked-dynamic copy holds for it (see accessorSlotProp).
    const slot = accessorSlotProp(key);
    if (slot !== null) {
      this.host.declare(`declare ptr @scr_dyn_obj_accessor_fn(ptr, ptr, ${this.S}, i1 zeroext)`);
      this.host.declare(`declare void @scr_dyn_release(ptr)`);
      const fn = B.tmp();
      B.line(
        `${fn} = call ptr @scr_dyn_obj_accessor_fn(ptr ${d}, ptr ${this.host.cstr(slot.prop)}, ${this.S} ${Buffer.byteLength(slot.prop, "utf8")}, i1 ${slot.kind === "set" ? "true" : "false"})`,
      );
      return { value: fn, release: "scr_dyn_release" };
    }
    const held = this.isRecursiveShape(t) || this.holdsRecursiveShape(t);
    const release = held ? "scr_dyn_release_held" : "scr_dyn_release";
    this.host.declare(`declare void @${release}(ptr)`);
    return { value: this.objReadLit(B, d, key, held), release };
  }

  /** Checks a record field value from `m`, binding `%d` as the receiver when
   * converting a callable member off a native handle (`DYN_KIND.HANDLE`). */
  private checkRecordFieldValue(
    B: BlockBuilder,
    isHandle: string | null,
    m: string,
    fieldType: IrType,
    pathSlot: string,
    preserveRefs: boolean,
    sole: boolean,
  ): string {
    const host = this.host;
    if (isHandle !== null && fieldType.kind === "func") {
      const boundFn = this.dynCheckBoundFuncHelper(fieldType);
      const plainFn = this.dynCheckHelper(fieldType, preserveRefs, sole);
      const lBound = B.newLabel("dcr.hb");
      const lPlain = B.newLabel("dcr.hp");
      const lDone = B.newLabel("dcr.hd");
      B.condBr(isHandle, lBound, lPlain);
      B.startBlock(lBound);
      const boundVal = B.tmp();
      B.line(`${boundVal} = call ptr @${boundFn}(ptr ${m}, ptr %d, ptr ${pathSlot})`);
      B.br(lDone);
      B.startBlock(lPlain);
      const plainVal = B.tmp();
      B.line(`${plainVal} = call ptr @${plainFn}(ptr ${m}, ptr ${pathSlot})`);
      B.br(lDone);
      B.startBlock(lDone);
      const merged = B.tmp();
      B.line(`${merged} = phi ptr [ ${boundVal}, %${lBound} ], [ ${plainVal}, %${lPlain} ]`);
      return merged;
    }
    if (isHandle !== null && fieldType.kind === "union") {
      const def = host.unionsById.get(fieldType.unionId);
      const funcIndices = def
        ? def.arms.flatMap((arm, idx) => (arm.kind === "func" ? [idx] : []))
        : [];
      if (def !== undefined && funcIndices.length === 1) {
        const funcIdx = funcIndices[0]!;
        const funcArm = def.arms[funcIdx]! as IrType & { kind: "func" };
        host.declare(`declare zeroext i1 @scr_dyn_is_callable(ptr)`);
        const boundFn = this.dynCheckBoundFuncHelper(funcArm);
        const plainFn = this.dynCheckHelper(fieldType, preserveRefs, sole);
        const lCheck = B.newLabel("dcr.hc");
        const lBound = B.newLabel("dcr.hb");
        const lPlain = B.newLabel("dcr.hp");
        const lDone = B.newLabel("dcr.hd");
        B.condBr(isHandle, lCheck, lPlain);
        B.startBlock(lCheck);
        const callable = B.tmp();
        B.line(`${callable} = call zeroext i1 @scr_dyn_is_callable(ptr ${m})`);
        B.condBr(callable, lBound, lPlain);
        B.startBlock(lBound);
        const clo = B.tmp();
        B.line(`${clo} = call ptr @${boundFn}(ptr ${m}, ptr %d, ptr ${pathSlot})`);
        let boundVal = clo;
        if (!host.nullableUnions.has(fieldType.unionId)) {
          const rc = vAdapters(host, funcArm);
          host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
          boundVal = B.tmp();
          B.line(
            `${boundVal} = call ptr @scr_union_new_ref(i32 ${funcIdx}, ptr ${clo}, ptr ${rc.retain}, ptr ${rc.release}, ptr ${traceArg(host, funcArm)})`,
          );
        }
        B.br(lDone);
        B.startBlock(lPlain);
        const plainVal = B.tmp();
        B.line(`${plainVal} = call ptr @${plainFn}(ptr ${m}, ptr ${pathSlot})`);
        B.br(lDone);
        B.startBlock(lDone);
        const merged = B.tmp();
        B.line(`${merged} = phi ptr [ ${boundVal}, %${lBound} ], [ ${plainVal}, %${lPlain} ]`);
        return merged;
      }
    }
    const value = B.tmp();
    B.line(
      `${value} = call ${this.valTy(fieldType)} @${this.dynCheckHelper(fieldType, preserveRefs, sole)}(ptr ${m}, ptr ${pathSlot})`,
    );
    return value;
  }

  /** Checks a dynamic callable and wraps it in an inert checked adapter that
   * pushes `%recv` as ambient `this` on each call without inspecting `.length`
   * or `.name`. */
  dynCheckBoundFuncHelper(t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = this.dynCheckBoundFuncs.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dcbf_", key);
    this.dynCheckBoundFuncs.set(key, name);
    this.host.journalAllocated?.(name, "dyn.dynCheckBoundFuncHelper", [t]);
    const host = this.host;
    const adapter = this.dynFuncAdapterHelper(t, true);
    const want = host.cstr(dynDesc(t, host.recordsById, host.unionsById));
    const B = new BlockBuilder();
    host.declare(`declare zeroext i1 @scr_dyn_is_callable(ptr)`);
    host.declare(`declare void @scr_dyn_check_fail(ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_closure_new(ptr, ${host.sizeType})`);
    host.declare(`declare ptr @scr_box_new_obj(ptr, ptr, ptr)`);
    host.declare(`declare void @scr_box_set_ref(ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    host.declare(`declare void @scr_dyn_trace_v(ptr, ptr, ptr)`);
    host.declare(`declare void @scr_dyn_release_v(ptr)`);
    host.declare(`declare i32 @scr_dyn_function_kind(ptr)`);
    host.declare(`declare void @scr_dyn_adopt_identity(ptr, ptr)`);
    const callable = B.tmp();
    const valid = B.newLabel("dcbf.k");
    const invalid = B.newLabel("dcbf.f");
    B.line(`${callable} = call zeroext i1 @scr_dyn_is_callable(ptr %d)`);
    B.condBr(callable, valid, invalid);
    B.startBlock(invalid);
    B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
    B.terminate(`ret ptr null`);
    B.startBlock(valid);
    const a = B.tmp();
    B.line(`${a} = call ptr @scr_closure_new(ptr @${adapter}, ${host.sizeType} 2)`);
    const functionKind = B.tmp();
    const targetKind = B.tmp();
    const adapterKind = B.tmp();
    B.line(`${functionKind} = call i32 @scr_dyn_function_kind(ptr %d)`);
    B.line(`${targetKind} = getelementptr inbounds %ScrClosure, ptr ${a}, i64 0, i32 4`);
    B.line(`${adapterKind} = or i32 ${functionKind}, ${CLOSURE_KIND.CHECKED_ADAPTER}`);
    B.line(`store i32 ${adapterKind}, ptr ${targetKind}`);
    const box0 = B.tmp();
    B.line(
      `${box0} = call ptr @scr_box_new_obj(ptr @scr_dyn_retain_v, ptr @scr_dyn_release_v, ptr @scr_dyn_trace_v)`,
    );
    const capp0 = B.tmp();
    B.line(`${capp0} = getelementptr inbounds %ScrClosure, ptr ${a}, i64 1`);
    B.line(`store ptr ${box0}, ptr ${capp0}`);
    const rd = this.retainDyn(B, "%d");
    B.line(`call void @scr_box_set_ref(ptr ${box0}, ptr ${rd})`);
    const box1 = B.tmp();
    B.line(
      `${box1} = call ptr @scr_box_new_obj(ptr @scr_dyn_retain_v, ptr @scr_dyn_release_v, ptr @scr_dyn_trace_v)`,
    );
    const capp1 = B.tmp();
    B.line(`${capp1} = getelementptr inbounds ptr, ptr ${capp0}, i64 1`);
    B.line(`store ptr ${box1}, ptr ${capp1}`);
    const rr = this.retainDyn(B, "%recv");
    B.line(`call void @scr_box_set_ref(ptr ${box1}, ptr ${rr})`);
    B.line(`call void @scr_dyn_adopt_identity(ptr ${a}, ptr %d)`);
    B.terminate(`ret ptr ${a}`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %recv, ptr %path) noinline ${FN_ATTRS} {`,
      B.render(),
      `}`,
      ``,
    );
    host.journalBuilt?.();
    return name;
  }

  /** Appends a borrowed string, preserving its full byte length. */
  private putScrStr(B: BlockBuilder, buf: string, s: string): void {
    this.host.declare(`declare void @scr_jb_put_str(ptr, ptr)`);
    B.line(`call void @scr_jb_put_str(ptr ${buf}, ptr ${s})`);
  }

  /** Fixed text and JSON tokens hold no lone surrogate, so they append
   * without the builder's surrogate-pair seam check. */
  private puts(B: BlockBuilder, buf: string, text: string): void {
    this.host.declare(`declare void @scr_jb_write_utf8(ptr, ptr, ${this.S})`);
    B.line(
      `call void @scr_jb_write_utf8(ptr ${buf}, ptr ${this.host.cstr(text)}, ${this.S} ${Buffer.byteLength(text, "utf8")}) ; ${llvmCommentText(JSON.stringify(text))}`,
    );
  }

  /** A size_t counting loop: emits header/body, calls `body(i)`, closes.
   * The body must not terminate its final block. */
  private i64Loop(
    B: BlockBuilder,
    hint: string,
    limit: string,
    body: (i: string, brNext: () => void, next: string) => void,
  ): void {
    const iSlot = B.slot();
    B.entryAllocas.push(`${iSlot} = alloca ${this.S}`);
    B.line(`store ${this.S} 0, ptr ${iSlot}`);
    const lc = B.newLabel(`${hint}.c`);
    const lb = B.newLabel(`${hint}.b`);
    const ln = B.newLabel(`${hint}.n`);
    const le = B.newLabel(`${hint}.e`);
    B.br(lc);
    B.startBlock(lc);
    const i = B.tmp();
    const cont = B.tmp();
    B.line(`${i} = load ${this.S}, ptr ${iSlot}`);
    B.line(`${cont} = icmp ult ${this.S} ${i}, ${limit}`);
    B.condBr(cont, lb, le);
    B.startBlock(lb);
    body(i, () => B.br(ln), ln);
    B.br(ln);
    B.startBlock(ln);
    const i2 = B.tmp();
    B.line(`${i2} = add ${this.S} ${i}, 1`);
    B.line(`store ${this.S} ${i2}, ptr ${iSlot}`);
    B.br(lc);
    B.startBlock(le);
  }

  /* ── untyped collections into typed collection slots ──────────────────
   * A typed Map or Set that reaches untyped code keeps one storage: untyped
   * code works on it through the storage's dyn ops (scr_map_dyn_*). The
   * other direction keeps one storage too. A checked conversion of a Map or
   * Set whose storage has the untyped layout checks every entry against the
   * target's key and value types, builds the typed layout from the checked
   * entries and gives the SAME collection that layout and the target's dyn
   * ops: identity holds, a write through either side is seen by both, and
   * typed code only ever holds storage of its own layout. */

  /** A pointer to field `index` of a Map/Set header (scr_map.h ScrMap, the
   * %ScrMapIx fields of emit-module.ts). */
  private mapHeaderField(B: BlockBuilder, map: string, index: number): string {
    const p = B.tmp();
    B.line(
      `${p} = getelementptr inbounds { ${this.S}, i8, i8, i8, i8, i32, i32, i32, ptr, ptr, i64, ptr, i32, i32, ptr, ptr, i32, i32 }, ptr ${map}, i32 0, i32 ${index} ; ${llvmCommentText(MAP_HEADER_FIELDS[index]!.name)}`,
    );
    return p;
  }

  private loadMapHeaderField(B: BlockBuilder, map: string, index: number): string {
    const v = B.tmp();
    B.line(
      `${v} = load ${MAP_HEADER_FIELDS[index]!.type ?? this.S}, ptr ${this.mapHeaderField(B, map, index)}`,
    );
    return v;
  }

  /** i1: the storage `map` (a native Map when `isMap`, else a Set) has the
   * untyped layout and can take a typed one in place: no dyn ops (a typed
   * storage that reached untyped code has them), checked-value keys (and
   * values), not published, a collector header (every untyped collection
   * has one, and the typed layout keeps it), and no running iteration that
   * would have to step over removed entries (the typed layout is built
   * from the live entries, so only then do entry positions stay). */
  private untypedCollectionLayout(B: BlockBuilder, map: string, isMap: boolean): string {
    const tests: string[] = [];
    const test = (text: string): void => {
      const t = B.tmp();
      B.line(`${t} = ${text}`);
      tests.push(t);
    };
    test(`icmp ne ${this.S} ${this.loadMapHeaderField(B, map, MAP_HEADER.rc)}, -1`);
    test(`icmp eq i8 ${this.loadMapHeaderField(B, map, MAP_HEADER.keyKind)}, 4 ; SCR_MAP_KEY_DYN`);
    if (isMap)
      test(
        `icmp eq i8 ${this.loadMapHeaderField(B, map, MAP_HEADER.valKind)}, 2 ; SCR_MAP_VAL_REF`,
      );
    test(`icmp ne i8 ${this.loadMapHeaderField(B, map, MAP_HEADER.traced)}, 0`);
    test(`icmp eq ptr ${this.loadMapHeaderField(B, map, MAP_HEADER.dynOps)}, null`);
    const idle = B.tmp();
    const dense = B.tmp();
    const steady = B.tmp();
    B.line(`${idle} = icmp eq i32 ${this.loadMapHeaderField(B, map, MAP_HEADER.iterDepth)}, 0`);
    B.line(
      `${dense} = icmp eq i32 ${this.loadMapHeaderField(B, map, MAP_HEADER.nentries)}, ${this.loadMapHeaderField(B, map, MAP_HEADER.nlive)}`,
    );
    B.line(`${steady} = or i1 ${idle}, ${dense}`);
    return tests.reduce((all, next) => {
      const both = B.tmp();
      B.line(`${both} = and i1 ${all}, ${next}`);
      return both;
    }, steady);
  }

  /** Whether an entry of this type converts with `preserveRefs`: a native
   * reference of another layout is refused instead of copied, since the
   * collection would then hold another object than the program's. A type
   * of values alone has nothing to preserve and keeps the plain helper,
   * whose failure names the type. */
  private entryKeepsReferences(type: IrType): boolean {
    const value = (t: IrType): boolean =>
      t.kind === "f64" ||
      t.kind === "bool" ||
      t.kind === "string" ||
      t.kind === "bigint" ||
      t.kind === "symbol" ||
      t.kind === "nullT" ||
      t.kind === "undefinedT" ||
      t.kind === "dyn";
    if (type.kind !== "union") return !value(type);
    const arms = this.host.unionsById.get(type.unionId)?.arms;
    return arms === undefined || !arms.every(value);
  }

  /** A collection that takes its typed layout in place holds the typed
   * values its entries convert to. A plain untyped object or array converts
   * by copy, at every depth of an entry, so one that anything else still
   * references would leave the program with two objects where it had one:
   * the named failure. `node` is the value about to convert to `type`,
   * `own` the references the conversion itself accounts for (the holder's,
   * and the read's when the read took one), `owner` names the collection
   * in the message. */
  private soleOwnerGuard(
    B: BlockBuilder,
    type: IrType,
    node: string,
    own: string,
    path: string,
    owner: string,
    cleanup: () => void,
  ): void {
    if (!this.entryKeepsReferences(type)) return;
    const host = this.host;
    const kind = this.kindOf(B, node);
    const isArr = B.tmp();
    const isObj = B.tmp();
    const plain = B.tmp();
    const rc = B.tmp();
    const held = B.tmp();
    const shared = B.tmp();
    B.line(`${isArr} = icmp eq i32 ${kind}, ${DYN_KIND.ARR}`);
    B.line(`${isObj} = icmp eq i32 ${kind}, ${DYN_KIND.OBJ}`);
    B.line(`${plain} = or i1 ${isArr}, ${isObj}`);
    B.line(`${rc} = load ${this.S}, ptr ${node}`);
    B.line(`${held} = icmp ugt ${this.S} ${rc}, ${own}`);
    B.line(`${shared} = and i1 ${plain}, ${held}`);
    const lShared = B.newLabel("dc.shared");
    const lSole = B.newLabel("dc.sole");
    B.condBr(shared, lShared, lSole);
    B.startBlock(lShared);
    const wanted = host.cstr(
      `${dynDesc(type, host.recordsById, host.unionsById)} that nothing else references (a typed ${owner} takes its entries without copying them)`,
    );
    host.declare(`declare void @scr_dyn_check_fail(ptr, ptr, ptr)`);
    B.line(`call void @scr_dyn_check_fail(ptr ${path}, ptr ${wanted}, ptr ${node})`);
    cleanup();
    B.terminate(`ret ptr null`);
    B.startBlock(lSole);
  }

  /** The references soleOwnerGuard accounts for in `value`, the member
   * `key` of `%d` as a member read answered it (+1): two when the object's
   * own data slot holds that value, one when a getter, a prototype or a
   * proxy answered it (whatever else holds such a value shares it). */
  private memberOwners(B: BlockBuilder, key: string, value: string): string {
    const isObj = B.tmp();
    B.line(`${isObj} = icmp eq i32 ${this.kindOf(B, "%d")}, ${DYN_KIND.OBJ}`);
    const slot = B.slot();
    B.entryAllocas.push(`${slot} = alloca ${this.S}`);
    B.line(`store ${this.S} 1, ptr ${slot}`);
    const lOwn = B.newLabel("dc.ownslot");
    const lJoin = B.newLabel("dc.owners");
    B.condBr(isObj, lOwn, lJoin);
    B.startBlock(lOwn);
    const stored = this.objGetLit(B, "%d", key);
    const same = B.tmp();
    const count = B.tmp();
    B.line(`${same} = icmp eq ptr ${stored}, ${value}`);
    B.line(`${count} = select i1 ${same}, ${this.S} 2, ${this.S} 1`);
    B.line(`store ${this.S} ${count}, ptr ${slot}`);
    B.br(lJoin);
    B.startBlock(lJoin);
    const owners = B.tmp();
    B.line(`${owners} = load ${this.S}, ptr ${slot}`);
    return owners;
  }

  /** The entry count of `map`, removed entries included, as a size. */
  private mapEntryCount(B: BlockBuilder, map: string): string {
    const count = this.loadMapHeaderField(B, map, MAP_HEADER.nentries);
    if (this.S === "i32") return count;
    const wide = B.tmp();
    B.line(`${wide} = zext i32 ${count} to ${this.S}`);
    return wide;
  }

  /** dynMatchHelper's body for a typed Map or Set type an untyped
   * collection converts to: its own storage type, or the untyped layout
   * with entries that all match. */
  private matchTypedCollection(B: BlockBuilder, t: IrType & { kind: "map" | "set" }): void {
    const host = this.host;
    const isMap = t.kind === "map";
    const keyType = isMap ? t.key : t.elem;
    host.declare(`declare zeroext i1 @scr_dyn_native_collection_is(ptr, i32, ptr)`);
    host.declare(`declare ptr @scr_dyn_native_collection_check(ptr, i32, ptr, ptr)`);
    host.declare(`declare void @scr_map_release(ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    host.declare(`declare zeroext i1 @scr_map_iter_live(ptr, double)`);
    host.declare(`declare ptr @scr_map_dyn_key(ptr, double)`);
    const exact = B.tmp();
    B.line(
      `${exact} = call zeroext i1 @scr_dyn_native_collection_is(ptr %d, i32 ${isMap ? 1 : 0}, ptr ${host.cstr(typeKey(t))})`,
    );
    const lYes = B.newLabel("dmc.yes");
    const lOther = B.newLabel("dmc.other");
    const lNative = B.newLabel("dmc.native");
    const lEntries = B.newLabel("dmc.entries");
    const lDrop = B.newLabel("dmc.drop");
    const lNo = B.newLabel("dmc.no");
    B.condBr(exact, lYes, lOther);
    B.startBlock(lOther);
    const native = B.tmp();
    B.line(
      `${native} = call zeroext i1 @scr_dyn_native_collection_is(ptr %d, i32 ${isMap ? 1 : 0}, ptr null)`,
    );
    B.condBr(native, lNative, lNo);
    B.startBlock(lNative);
    const s = B.tmp();
    B.line(
      `${s} = call ptr @scr_dyn_native_collection_check(ptr %d, i32 ${isMap ? 1 : 0}, ptr null, ptr null)`,
    );
    B.condBr(this.untypedCollectionLayout(B, s, isMap), lEntries, lDrop);
    B.startBlock(lEntries);
    const keyMatch = this.dynMatchHelper(keyType, this.entryKeepsReferences(keyType));
    const valueMatch = isMap
      ? this.dynMatchHelper(t.value, this.entryKeepsReferences(t.value))
      : null;
    this.i64Loop(B, "dmc", this.mapEntryCount(B, s), (i, brNext) => {
      const at = B.tmp();
      const live = B.tmp();
      B.line(`${at} = ${sizeToDouble(this.S)} ${this.S} ${i} to double`);
      B.line(`${live} = call zeroext i1 @scr_map_iter_live(ptr ${s}, double ${at})`);
      const lLive = B.newLabel("dmc.live");
      const lDead = B.newLabel("dmc.dead");
      B.condBr(live, lLive, lDead);
      B.startBlock(lDead);
      brNext();
      B.startBlock(lLive);
      // Both sides are read before either is matched: a match can run the
      // program's code (a getter), which may remove this entry.
      const kd = B.tmp();
      const vd = B.tmp();
      B.line(`${kd} = call ptr @scr_map_dyn_key(ptr ${s}, double ${at})`);
      if (valueMatch !== null) {
        host.declare(`declare ptr @scr_map_dyn_value(ptr, double)`);
        B.line(`${vd} = call ptr @scr_map_dyn_value(ptr ${s}, double ${at})`);
      }
      const keyOk = B.tmp();
      B.line(`${keyOk} = call zeroext i1 @${keyMatch}(ptr ${kd})`);
      B.line(`call void @scr_dyn_release(ptr ${kd})`);
      let ok = keyOk;
      if (valueMatch !== null) {
        // A value is matched only behind a matching key, as before.
        const lValue = B.newLabel("dmc.value");
        const lJoin = B.newLabel("dmc.sides");
        const slot = B.slot();
        B.entryAllocas.push(`${slot} = alloca i1`);
        B.line(`store i1 false, ptr ${slot}`);
        B.condBr(keyOk, lValue, lJoin);
        B.startBlock(lValue);
        const valueOk = B.tmp();
        B.line(`${valueOk} = call zeroext i1 @${valueMatch}(ptr ${vd})`);
        B.line(`store i1 ${valueOk}, ptr ${slot}`);
        B.br(lJoin);
        B.startBlock(lJoin);
        B.line(`call void @scr_dyn_release(ptr ${vd})`);
        ok = B.tmp();
        B.line(`${ok} = load i1, ptr ${slot}`);
      }
      const lOk = B.newLabel("dmc.ok");
      B.condBr(ok, lOk, lDrop);
      B.startBlock(lOk);
    });
    B.line(`call void @scr_map_release(ptr ${s})`);
    B.br(lYes);
    B.startBlock(lDrop);
    B.line(`call void @scr_map_release(ptr ${s})`);
    B.br(lNo);
    B.startBlock(lNo);
    B.terminate(`ret i1 false`);
    B.startBlock(lYes);
    B.terminate(`ret i1 true`);
  }

  /** dynCheckHelper's body for a typed Map or Set type an untyped
   * collection converts to. `construct` builds the type's empty storage. */
  private checkTypedCollection(
    B: BlockBuilder,
    t: IrType & { kind: "map" | "set" },
    construct: string,
  ): void {
    const host = this.host;
    const isMap = t.kind === "map";
    const keyType = isMap ? t.key : t.elem;
    const valueType: IrType | null = isMap ? t.value : null;
    const typeArg = host.cstr(typeKey(t));
    const kind = isMap ? 1 : 0;
    host.declare(`declare zeroext i1 @scr_dyn_native_collection_is(ptr, i32, ptr)`);
    host.declare(`declare ptr @scr_dyn_native_collection_check(ptr, i32, ptr, ptr)`);
    host.declare(`declare void @scr_map_release(ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    host.declare(`declare zeroext i1 @scr_map_iter_live(ptr, double)`);
    host.declare(`declare ptr @scr_map_dyn_key(ptr, double)`);
    host.declare(`declare void @scr_map_dyn_attach(ptr, ptr)`);
    const exact = B.tmp();
    B.line(
      `${exact} = call zeroext i1 @scr_dyn_native_collection_is(ptr %d, i32 ${kind}, ptr ${typeArg})`,
    );
    const lFail = B.newLabel("dcc.runtime");
    const lOther = B.newLabel("dcc.other");
    const lNative = B.newLabel("dcc.native");
    const lBuild = B.newLabel("dcc.build");
    const lKeep = B.newLabel("dcc.keep");
    // The storage's own type, and every value that is not a collection of
    // this kind: the runtime answers the storage (+1) or throws by name.
    B.condBr(exact, lFail, lOther);
    B.startBlock(lFail);
    const checked = B.tmp();
    B.line(
      `${checked} = call ptr @scr_dyn_native_collection_check(ptr %d, i32 ${kind}, ptr ${typeArg}, ptr %path)`,
    );
    B.terminate(`ret ptr ${checked}`);
    B.startBlock(lOther);
    const native = B.tmp();
    B.line(
      `${native} = call zeroext i1 @scr_dyn_native_collection_is(ptr %d, i32 ${kind}, ptr null)`,
    );
    B.condBr(native, lNative, lFail);
    B.startBlock(lNative);
    const s = B.tmp();
    B.line(
      `${s} = call ptr @scr_dyn_native_collection_check(ptr %d, i32 ${kind}, ptr null, ptr %path)`,
    );
    B.condBr(this.untypedCollectionLayout(B, s, isMap), lBuild, lKeep);
    // A storage of another typed layout (typed slots hold it), or one that
    // cannot change now: the named failure.
    B.startBlock(lKeep);
    B.line(`call void @scr_map_release(ptr ${s})`);
    B.br(lFail);
    B.startBlock(lBuild);
    const built = B.tmp();
    B.line(`${built} = ${construct}`);
    const count = this.mapEntryCount(B, s);
    // An entry converts for a sole owner: nothing at any depth of it is a
    // copy of an object the program still reaches another way.
    const keyKeeps = this.entryKeepsReferences(keyType);
    const keyCheck = this.dynCheckHelper(keyType, keyKeeps, keyKeeps);
    const valueKeeps = valueType !== null && this.entryKeepsReferences(valueType);
    const valueCheck =
      valueType === null ? null : this.dynCheckHelper(valueType, valueKeeps, valueKeeps);
    const kAcc = collectionKeyAccess(host, keyType);
    const vAcc = valueType === null ? "f64" : elemAccess(valueType);
    const kTy = mapKeyParamType(kAcc);
    const vTy = vAcc === "f64" ? "double" : vAcc === "bool" ? "i1" : "ptr";
    host.declare(
      `declare void @scr_map_set_${kAcc}_${vAcc}(ptr, ${kTy}, ${vTy === "i1" ? "i1 zeroext" : vTy})`,
    );
    // The path of an entry: its position in iteration order, then 0 for the
    // key and 1 for the value (`[...map][2][1]`); a Set's member has the
    // position alone.
    const entryPath = "%dccp";
    const sidePath = "%dccs";
    const ordinalSlot = "%dcco";
    B.entryAllocas.push(`${entryPath} = alloca %ScrDynPath`);
    if (isMap) B.entryAllocas.push(`${sidePath} = alloca %ScrDynPath`);
    B.entryAllocas.push(`${ordinalSlot} = alloca ${this.S}`);
    B.line(`store ${this.S} 0, ptr ${ordinalSlot}`);
    const storePath = (slot: string, parent: string, index: string): void => {
      const pp = B.tmp();
      const kp = B.tmp();
      const ip = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${slot}, i64 0, i32 0`);
      B.line(`store ptr ${parent}, ptr ${pp}`);
      B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${slot}, i64 0, i32 1`);
      B.line(`store ptr null, ptr ${kp}`);
      B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${slot}, i64 0, i32 2`);
      B.line(`store ${host.sizeType} ${index}, ptr ${ip}`);
    };
    const drop = (type: IrType, value: string): void => {
      if (isRefCounted(type)) B.line(`call void ${releaseSym(host, type)}(ptr ${value})`);
    };
    // The untyped values of the entries as they are checked, in order (a
    // key, and a value for a Map): held until the collection takes its
    // layout, so the look after the checks finds each one by identity.
    host.declare(`declare ptr @scr_dyn_new_arr()`);
    host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
    const checkedValues = B.tmp();
    B.line(`${checkedValues} = call ptr @scr_dyn_new_arr()`);
    const dropStorages = (): void => {
      B.line(`call void @scr_dyn_release(ptr ${checkedValues})`);
      B.line(`call void @scr_map_release(ptr ${built})`);
      B.line(`call void @scr_map_release(ptr ${s})`);
    };
    const owner = isMap ? "Map" : "Set";
    this.i64Loop(B, "dcc", count, (i, brNext) => {
      const at = B.tmp();
      const live = B.tmp();
      B.line(`${at} = ${sizeToDouble(this.S)} ${this.S} ${i} to double`);
      B.line(`${live} = call zeroext i1 @scr_map_iter_live(ptr ${s}, double ${at})`);
      const lLive = B.newLabel("dcc.live");
      const lDead = B.newLabel("dcc.dead");
      B.condBr(live, lLive, lDead);
      B.startBlock(lDead);
      brNext();
      B.startBlock(lLive);
      const ordinal = B.tmp();
      const following = B.tmp();
      B.line(`${ordinal} = load ${this.S}, ptr ${ordinalSlot}`);
      B.line(`${following} = add ${this.S} ${ordinal}, 1`);
      B.line(`store ${this.S} ${following}, ptr ${ordinalSlot}`);
      storePath(entryPath, "%path", ordinal);
      const keyPath = isMap ? sidePath : entryPath;
      if (isMap) storePath(sidePath, entryPath, "0");
      // Both sides are read before either is checked: a check can run the
      // program's code (a getter), which may remove this entry. The handles
      // move into the held list, which also counts as the walk's reference
      // in soleOwnerGuard (the storage holds the other).
      const kd = B.tmp();
      B.line(`${kd} = call ptr @scr_map_dyn_key(ptr ${s}, double ${at})`);
      B.line(`call void @scr_dyn_arr_push(ptr ${checkedValues}, ptr ${kd})`);
      const vd = B.tmp();
      if (valueType !== null) {
        host.declare(`declare ptr @scr_map_dyn_value(ptr, double)`);
        B.line(`${vd} = call ptr @scr_map_dyn_value(ptr ${s}, double ${at})`);
        B.line(`call void @scr_dyn_arr_push(ptr ${checkedValues}, ptr ${vd})`);
      }
      const k = B.tmp();
      B.line(`${k} = call ${this.valTy(keyType)} @${keyCheck}(ptr ${kd}, ptr ${keyPath})`);
      this.pendingBail(B, "dcc.key", dropStorages, "ptr null", keyType, k);
      const dropKey = (): void => {
        drop(keyType, k);
        dropStorages();
      };
      this.soleOwnerGuard(B, keyType, kd, "2", keyPath, owner, dropKey);
      let v = f64Lit(0);
      if (valueType !== null && valueCheck !== null) {
        storePath(sidePath, entryPath, "1");
        v = B.tmp();
        B.line(`${v} = call ${this.valTy(valueType)} @${valueCheck}(ptr ${vd}, ptr ${sidePath})`);
        this.pendingBail(B, "dcc.value", dropKey, "ptr null", valueType, v);
        const made = v;
        this.soleOwnerGuard(B, valueType, vd, "2", sidePath, owner, () => {
          drop(valueType, made);
          dropKey();
        });
      }
      // The key is borrowed (the storage retains what it keeps); the value
      // moves in.
      const storedKey = encodeCollectionKeyIn(B, host, keyType, k);
      B.line(
        `call void @scr_map_set_${kAcc}_${vAcc}(ptr ${built}, ${kTy} ${storedKey.stored}, ${vTy} ${v})`,
      );
      if (storedKey.temporary !== null) releaseKeyTemporary(B, host, storedKey.temporary);
      drop(keyType, k);
    });
    // The collection must still be, entry for entry, what was checked: a
    // check can run the program's code (a getter), which may have written,
    // removed or added entries meanwhile, and the typed layout holds what
    // the checks saw. Every live entry is compared by identity with the
    // held values; nothing runs between this look and the exchange below.
    // Two entries that became one key fail here too. The named failure.
    const lTake = B.newLabel("dcc.take");
    const lChanged = B.newLabel("dcc.changed");
    const checkedItems = this.itemsOf(B, checkedValues);
    const checkedLength = this.lenOf(B, checkedValues);
    B.line(`store ${this.S} 0, ptr ${ordinalSlot}`);
    this.i64Loop(B, "dcs", this.mapEntryCount(B, s), (i, brNext) => {
      const at = B.tmp();
      const live = B.tmp();
      B.line(`${at} = ${sizeToDouble(this.S)} ${this.S} ${i} to double`);
      B.line(`${live} = call zeroext i1 @scr_map_iter_live(ptr ${s}, double ${at})`);
      const lLive = B.newLabel("dcs.live");
      const lDead = B.newLabel("dcs.dead");
      B.condBr(live, lLive, lDead);
      B.startBlock(lDead);
      brNext();
      B.startBlock(lLive);
      const position = B.tmp();
      const known = B.tmp();
      B.line(`${position} = load ${this.S}, ptr ${ordinalSlot}`);
      B.line(`${known} = icmp ult ${this.S} ${position}, ${checkedLength}`);
      const lKnown = B.newLabel("dcs.known");
      B.condBr(known, lKnown, lChanged);
      B.startBlock(lKnown);
      const side = (accessor: "key" | "value", offset: number): void => {
        const index = B.tmp();
        const now = B.tmp();
        const same = B.tmp();
        B.line(`${index} = add ${this.S} ${position}, ${offset}`);
        B.line(`${now} = call ptr @scr_map_dyn_${accessor}(ptr ${s}, double ${at})`);
        B.line(`${same} = icmp eq ptr ${now}, ${this.itemAt(B, checkedItems, index)}`);
        B.line(`call void @scr_dyn_release(ptr ${now})`);
        const lSame = B.newLabel("dcs.same");
        B.condBr(same, lSame, lChanged);
        B.startBlock(lSame);
      };
      side("key", 0);
      if (isMap) side("value", 1);
      const following = B.tmp();
      B.line(`${following} = add ${this.S} ${position}, ${isMap ? 2 : 1}`);
      B.line(`store ${this.S} ${following}, ptr ${ordinalSlot}`);
    });
    const compared = B.tmp();
    const complete = B.tmp();
    const sameLive = B.tmp();
    const steady = B.tmp();
    B.line(`${compared} = load ${this.S}, ptr ${ordinalSlot}`);
    B.line(`${complete} = icmp eq ${this.S} ${compared}, ${checkedLength}`);
    B.line(
      `${sameLive} = icmp eq i32 ${this.loadMapHeaderField(B, built, MAP_HEADER.nlive)}, ${this.loadMapHeaderField(B, s, MAP_HEADER.nlive)}`,
    );
    B.line(`${steady} = and i1 ${complete}, ${sameLive}`);
    B.condBr(steady, lTake, lChanged);
    B.startBlock(lChanged);
    dropStorages();
    B.line(
      `call void @scr_dyn_check_fail(ptr %path, ptr ${host.cstr(`${dynDesc(t, host.recordsById, host.unionsById)} whose entries stay as they are while they are checked`)}, ptr %d)`,
    );
    B.terminate(`ret ptr null`);
    B.startBlock(lTake);
    B.line(`call void @scr_dyn_release(ptr ${checkedValues})`);
    // The collection takes the typed layout: the two headers exchange
    // their kinds, adapters, counts and tables. The collection keeps its
    // own reference count, flags and iteration depth, and its collector
    // header: `traced` names the sides the typed layout traces, or 4 (a
    // header that traces neither side) when it traces none.
    for (const index of MAP_HEADER_LAYOUT) {
      const type = MAP_HEADER_FIELDS[index]!.type ?? this.S;
      const mine = this.mapHeaderField(B, s, index);
      const theirs = this.mapHeaderField(B, built, index);
      const a = B.tmp();
      const b = B.tmp();
      B.line(`${a} = load ${type}, ptr ${mine}`);
      B.line(`${b} = load ${type}, ptr ${theirs}`);
      B.line(`store ${type} ${b}, ptr ${mine}`);
      B.line(`store ${type} ${a}, ptr ${theirs}`);
    }
    const tracedSides = this.loadMapHeaderField(B, built, MAP_HEADER.traced);
    const noSide = B.tmp();
    const traced = B.tmp();
    B.line(`${noSide} = icmp eq i8 ${tracedSides}, 0`);
    B.line(`${traced} = select i1 ${noSide}, i8 4, i8 ${tracedSides}`);
    B.line(`store i8 ${traced}, ptr ${this.mapHeaderField(B, s, MAP_HEADER.traced)}`);
    B.line(`call void @scr_map_dyn_attach(ptr ${s}, ptr @${this.collectionDynOps(t)})`);
    // The built storage now holds the untyped entries: released with it.
    B.line(`call void @scr_map_release(ptr ${built})`);
    B.terminate(`ret ptr ${s}`);
  }

  /** Emit the standard in-helper pending check: on a pending exception
   * run `cleanup` and return `dummy`. */
  /** The failure block of a union dynCheck whose value matched no arm. A
   * value of the one container kind exactly one arm can take (an object
   * for the union's only record arm, an array for its only array arm,
   * beside unit and scalar arms) runs that arm's builder, which throws the
   * deepest failing path and the reason there (`expected string at
   * $.order.owner.id, got undefined`) instead of the union's own outer
   * path. Other values, and an arm builder that unexpectedly succeeds,
   * fall through to the union's message. Only the failure path changes. */
  private unionArmFailure(B: BlockBuilder, def: IrUnionDef, kind: string): void {
    const scalar = (arm: IrType): boolean =>
      isUnitType(arm) ||
      arm.kind === "f64" ||
      arm.kind === "bool" ||
      arm.kind === "string" ||
      arm.kind === "bigint";
    const containers = def.arms.filter((arm) => !scalar(arm));
    const arm = containers.length === 1 ? containers[0]! : null;
    const container =
      arm?.kind === "array"
        ? DYN_KIND.ARR
        : arm?.kind === "record" && !this.host.recordsById.get(arm.shapeId)?.tuple
          ? DYN_KIND.OBJ
          : null;
    if (!arm || container === null) return;
    const host = this.host;
    const deep = B.newLabel("dcu.deep");
    const outer = B.newLabel("dcu.outer");
    const same = B.tmp();
    B.line(`${same} = icmp eq i32 ${kind}, ${container}`);
    B.condBr(same, deep, outer);
    B.startBlock(deep);
    const built = B.tmp();
    B.line(`${built} = call ptr @${this.dynCheckHelper(arm)}(ptr %d, ptr %path)`);
    this.pendingBail(B, "dcu.deep", () => {}, "ptr null", arm, built);
    const rc = vAdapters(host, arm);
    B.line(`call void ${rc.release}(ptr ${built})`);
    B.br(outer);
    B.startBlock(outer);
  }

  /** Tests the pending flag after a call and, when it is set, runs `cleanup`
   * and returns `dummy`. `made`, of type `madeType`, is the value the call
   * returned, when nothing else owns it yet: the bail releases it where the
   * flag can be set although the call succeeded (pendingBailReleaseLines).
   * `held` marks a wrapper's own value instead, one it acquired by
   * converting an argument or by calling through and still owns here: the
   * bail always releases it, because a context that is stopping sets the
   * flag without failing that acquisition (a worker terminating, a shared
   * island shutting down, a host stopping a library context), and the
   * release of the null a real throw leaves behind is harmless. */
  private pendingBail(
    B: BlockBuilder,
    hint: string,
    cleanup: () => void,
    dummy: string,
    madeType?: IrType,
    made?: string,
    held = false,
  ): void {
    const p = B.tmp();
    for (const line of this.host.pendingTestLines(p)) B.line(line.trimStart());
    const lu = B.newLabel(`${hint}.u`);
    const lk = B.newLabel(`${hint}.k`);
    B.condBr(p, lu, lk);
    B.startBlock(lu);
    if (madeType !== undefined && made !== undefined) {
      if (held) {
        if (madeType.kind !== "void" && isRefCounted(madeType))
          B.line(`call void ${releaseSym(this.host, madeType)}(ptr ${made})`);
      } else
        for (const line of this.host.pendingBailReleaseLines(madeType, made))
          B.line(line.trimStart());
    }
    cleanup();
    B.terminate(`ret ${dummy}`);
    B.startBlock(lk);
  }

  /** A capsule boxed from this class by this program carries the class's
   * key constant itself: return its instance (+1) without comparing names
   * or calling the capsule's retain adapter. Other values continue. */
  private exactClassCapsule(B: BlockBuilder, t: IrType & { kind: "object" }): void {
    const key = typeKey(t);
    const present = B.tmp();
    const inspect = B.newLabel("dc.exact.inspect");
    const capsule = B.newLabel("dc.exact.capsule");
    const hit = B.newLabel("dc.exact.hit");
    const miss = B.newLabel("dc.exact.miss");
    B.line(`${present} = icmp ne ptr %d, null`);
    B.condBr(present, inspect, miss);
    B.startBlock(inspect);
    const typed = B.tmp();
    B.line(`${typed} = icmp eq i32 ${this.kindOf(B, "%d")}, ${DYN_KIND.TYPED_REF}`);
    B.condBr(typed, capsule, miss);
    B.startBlock(capsule);
    const keySlot = B.tmp(),
      keyPtr = B.tmp(),
      same = B.tmp();
    B.line(
      `${keySlot} = getelementptr inbounds i8, ptr %d, i64 ${this.abiOffset(40, 28)} ; ->v.typed_ref.type_key`,
    );
    B.line(`${keyPtr} = load ptr, ptr ${keySlot}`);
    B.line(`${same} = icmp eq ptr ${keyPtr}, ${this.host.cstr(key)}`);
    B.condBr(same, hit, miss);
    B.startBlock(hit);
    const object = this.payloadOf(B, "%d", "ptr");
    const retained = B.tmp();
    B.line(`${retained} = call ptr ${vAdapters(this.host, t).retain}(ptr ${object})`);
    B.terminate(`ret ptr ${retained}`);
    B.startBlock(miss);
  }

  /* ── dynMatchHelper (walkers.ts, ported) ──────────────────────── */

  /** Native subclass capsules also satisfy a checked base-class slot.
   * Class layouts share their base prefix, so unboxing retains the same
   * pointer and virtual dispatch still uses the object's original vtable.
   *
   * A capsule carries the class its value was statically typed as where it
   * became a dynamic value, which can be an ancestor of the instance's own
   * class: a `Sub` returned through the `Root` arm of a union is boxed as a
   * `Root`. Such a capsule satisfies a slot of `Sub` exactly when the
   * instance it holds is a `Sub`, the answer `instanceof` gives: where this
   * test refuses a capsule, a class slot goes on to heldInstanceBranch. */
  private typedRefMatches(B: BlockBuilder, t: IrType): string {
    return this.typedRefMatchesAny(
      B,
      isDynTypedRefType(t)
        ? this.host.classSubtypes(t.className).map((className) => ({ kind: "object", className }))
        : [t],
    );
  }

  /** The ancestors of the class `t` (classHolders): the classes whose
   * capsule can hold an instance of `t` although typedRefMatches refuses
   * it. Empty for any other type and for a class without ancestors. */
  private capsuleHolders(t: IrType): readonly string[] {
    return isDynTypedRefType(t) ? this.host.classHolders(t.className) : [];
  }

  /** In a block where `%d` is a capsule typedRefMatches refused for the
   * class `className`: branch to `yes` when it is a capsule of one of
   * `holders` (capsuleHolders, not empty) whose instance is a
   * `className`, else to `no`. The matcher, the builder and a union's
   * capsule-first selection of an arm all continue here, so they give one
   * answer. Only a capsule that no key test accepted comes here, a value
   * that until now was refused: a value that converted by its key, and one
   * that is no capsule, run none of this, and the test is a call so that
   * their paths keep their code. */
  private heldInstanceBranch(
    B: BlockBuilder,
    className: string,
    holders: readonly string[],
    yes: string,
    no: string,
  ): void {
    const held = B.tmp();
    B.line(`${held} = call zeroext i1 @${this.heldInstanceTest(className, holders)}(ptr %d)`);
    B.condBr(held, yes, no);
  }

  private readonly heldInstanceTests = new Map<string, string>();

  /** `sc_dh_<class>(ptr d) -> i1`: the capsule `d` is one of `holders`
   * (ancestors of `className`) and holds an instance of `className`.
   *
   * The instance's class is read from the instance, with the test
   * `instanceof` makes, and only once the capsule's key names a class whose
   * layout holds it. A capsule has one key: an ancestor's capsule that
   * holds another class is no other ancestor's.
   *
   * Named after the class and built only inside the definition that first
   * asks for it, the test needs no entry in the emit journal. */
  private heldInstanceTest(className: string, holders: readonly string[]): string {
    const existing = this.heldInstanceTests.get(className);
    if (existing !== undefined) return existing;
    const name = mangleClassHeldTest(className);
    this.heldInstanceTests.set(className, name);
    const host = this.host;
    host.declare(`declare zeroext i1 @scr_dyn_typed_ref_is(ptr, ptr, ${this.S})`);
    const B = new BlockBuilder();
    for (const holder of holders) {
      const key = typeKey({ kind: "object", className: holder });
      const keyed = B.tmp();
      B.line(
        `${keyed} = call zeroext i1 @scr_dyn_typed_ref_is(ptr %d, ptr ${host.cstr(key)}, ${this.S} ${Buffer.byteLength(key, "utf8")})`,
      );
      const held = B.newLabel("dh.is");
      const next = B.newLabel("dh.key");
      B.condBr(keyed, held, next);
      B.startBlock(held);
      const instance = this.payloadOf(B, "%d", "ptr");
      B.terminate(`ret i1 ${host.classMembership(B, instance, holder, className)}`);
      B.startBlock(next);
    }
    B.terminate(`ret i1 false`);
    this.defs.push(
      `define internal zeroext i1 @${name}(ptr %d) noinline cold ${FN_ATTRS} { ; holds ${llvmCommentText(typeKey({ kind: "object", className }))}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /** `scr_dyn_record_view(d, sources, n, key, key_len, new)` for
   * view target `targetId`: the view (+1) of the record a capsule `%d`
   * holds when its type is one of the target's sources, else NULL. The
   * sources table lists each source's type key and the byte offsets of
   * the target's fields in it. */
  private recordViewCall(B: BlockBuilder, targetId: string): string {
    const host = this.host;
    let table = this.recordViewTables.get(targetId);
    const sources = host.recordViews!.sources(targetId);
    const target = host.recordsById.get(targetId)!;
    if (table === undefined) {
      table = `@sc_rv_${this.recordViewTables.size}`;
      this.recordViewTables.set(targetId, table);
      const S = this.S;
      const entries = sources.map((sourceId, k) => {
        const source = host.recordsById.get(sourceId)!;
        const struct = mangleRecordStruct(sourceId);
        const base = host.nullableUnions.fieldBase(sourceId);
        const offsets = target.fields.map((field) => {
          const index = source.fields.findIndex((f) => f.name === field.name);
          // A partial view's target field the source does not declare has
          // no slot: all ones (SIZE_MAX) marks it absent (record-views.ts).
          if (index < 0) return `${S} -1`;
          return `${S} ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 0, i32 ${index + base}) to ${S})`;
        });
        const offsetTable = `${table}_${k}`;
        this.defs.push(
          `${offsetTable} = internal constant [${offsets.length} x ${S}] [${offsets.join(", ")}]`,
        );
        const key = typeKey({ kind: "record", shapeId: sourceId });
        // The source's declared names describe the record a partial view's
        // writes add properties to (scr_record_view_extra).
        const names = this.recordNameTable(sourceId, source);
        return `{ ptr, ${S}, ptr, ptr, ptr, ${S}, ${S}, ${S} } { ptr ${host.cstr(key)}, ${S} ${Buffer.byteLength(key, "utf8")}, ptr ${offsetTable}, ptr ${names.names}, ptr ${names.lens}, ${S} ${S === "i64" ? 8 : 4}, ${S} ${S === "i64" ? 8 : 4}, ${S} ${source.fields.length} }`;
      });
      this.defs.push(
        `${table} = internal constant [${entries.length} x { ptr, ${S}, ptr, ptr, ptr, ${S}, ${S}, ${S} }] [${entries.join(", ")}]`,
        ``,
      );
    }
    const key = typeKey({ kind: "record", shapeId: targetId });
    // A type whose values may be frozen answers the view a capsule already
    // has also once its record is frozen (scr_record_view_frozen.c).
    const fn = host.recordViews!.marked.has(targetId)
      ? "scr_dyn_record_view_kept"
      : "scr_dyn_record_view";
    host.declare(`declare ptr @${fn}(ptr, ptr, ${this.S}, ptr, ${this.S}, ptr)`);
    const view = B.tmp();
    B.line(
      `${view} = call ptr @${fn}(ptr %d, ptr ${table}, ${this.S} ${sources.length}, ptr ${host.cstr(key)}, ${this.S} ${Buffer.byteLength(key, "utf8")}, ptr @${mangleRecordNew(targetId)})`,
    );
    return view;
  }

  private typedRefMatchesAny(B: BlockBuilder, types: readonly IrType[]): string {
    this.host.declare(`declare zeroext i1 @scr_dyn_typed_ref_is(ptr, ptr, ${this.S})`);
    let matched = "false";
    for (const type of types) {
      const key = typeKey(type);
      const next = B.tmp();
      B.line(
        `${next} = call zeroext i1 @scr_dyn_typed_ref_is(ptr %d, ptr ${this.host.cstr(key)}, ${this.S} ${Buffer.byteLength(key, "utf8")})`,
      );
      if (matched === "false") matched = next;
      else {
        const either = B.tmp();
        B.line(`${either} = or i1 ${matched}, ${next}`);
        matched = either;
      }
    }
    return matched;
  }

  /** `sc_dm_<n>(ptr d) -> i1` — does this dyn fit T? Never throws. */
  dynMatchHelper(t: IrType, preserveRefs = false): string {
    const key = checkedConversionKey(t);
    const matcherKey = preserveRefs ? `identity:${key}` : key;
    const existing = this.dynMatchers.get(matcherKey);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dm_", matcherKey);
    this.dynMatchers.set(matcherKey, name);
    this.host.journalAllocated?.(name, "dyn.dynMatchHelper", [t, preserveRefs]);
    const codec = textCodecRecordClass(t, (id) => this.host.recordsById.get(id));
    if (codec !== null) {
      // A codec matches only its own handle box.
      const B = new BlockBuilder();
      const matched = this.handleTagMatches(B, TEXT_CODEC_TAG_NUM[codec]);
      B.terminate(`ret i1 ${matched}`);
      this.defs.push(
        `define internal zeroext i1 @${name}(ptr %d) ${FN_ATTRS} { ; matches ${llvmCommentText(key)}`,
        B.render(),
        `}`,
        ``,
      );
      this.host.journalBuilt?.();
      return name;
    }
    const recursive = this.isRecursiveShape(t);
    const wrapped = recursive || this.holdsRecursiveShape(t);
    const B = new BlockBuilder();
    if (isRefCounted(t) && t.kind !== "dyn") {
      const matched = this.typedRefMatches(B, t);
      const lRef = B.newLabel("dm.tr");
      const lNext = B.newLabel("dm.nt");
      B.condBr(matched, lRef, lNext);
      B.startBlock(lRef);
      B.terminate(`ret i1 true`);
      B.startBlock(lNext);
    }
    // A union matches a capsule of another type through its arms below: a
    // class capsule in a `C | undefined` field matches the `C` arm.
    if (t.kind !== "dyn" && t.kind !== "union") {
      const view = this.viewFn(wrapped);
      this.host.declare(`declare void @scr_dyn_release_v(ptr)`);
      const kind = this.kindOf(B, "%d");
      const capsule = B.tmp();
      B.line(`${capsule} = icmp eq i32 ${kind}, ${DYN_KIND.TYPED_REF}`);
      const lCapsule = B.newLabel("dm.tr.mat");
      const lPlain = B.newLabel("dm.tr.plain");
      B.condBr(capsule, lCapsule, lPlain);
      B.startBlock(lCapsule);
      // A class target matches only capsules of that class (tested above)
      // and capsules of an ancestor that hold an instance of it:
      // a materialized view is a plain object, which never carries a class
      // brand, so materializing one cannot change the answer.
      if (preserveRefs || (t.kind === "object" && t.className !== "%Error")) {
        const holders = this.capsuleHolders(t);
        if (t.kind === "object" && holders.length > 0) {
          const lHeld = B.newLabel("dm.tr.held");
          const lOther = B.newLabel("dm.tr.other");
          this.heldInstanceBranch(B, t.className, holders, lHeld, lOther);
          B.startBlock(lHeld);
          B.terminate(`ret i1 true`);
          B.startBlock(lOther);
        }
        B.terminate(`ret i1 false`);
      } else {
        const materialized = B.tmp();
        const matched = B.tmp();
        B.line(`${materialized} = call ptr @${view}(ptr %d)`);
        B.line(`${matched} = call zeroext i1 @${name}(ptr ${materialized})`);
        B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
        B.terminate(`ret i1 ${matched}`);
      }
      B.startBlock(lPlain);
    }
    const kindIs = (k: number): void => {
      const kd = this.kindOf(B, "%d");
      const r = B.tmp();
      B.line(`${r} = icmp eq i32 ${kd}, ${k}`);
      B.terminate(`ret i1 ${r}`);
    };
    switch (t.kind) {
      case "date": {
        this.host.declare(`declare zeroext i1 @scr_dyn_native_date_is(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_native_date_is(ptr %d)`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "url":
      case "searchParams": {
        const native = t.kind === "url" ? "url" : "search_params";
        this.host.declare(`declare zeroext i1 @scr_dyn_native_${native}_is(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_native_${native}_is(ptr %d)`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "regex": {
        this.host.declare(`declare zeroext i1 @scr_dyn_native_regex_is(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call zeroext i1 @scr_dyn_native_regex_is(ptr %d)`);
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "map":
      case "set": {
        const typed =
          t.kind === "map" ? t.key.kind !== "dyn" || t.value.kind !== "dyn" : t.elem.kind !== "dyn";
        if (typed && (this.host.checkedCollectionNew?.(t) ?? null) !== null) {
          this.matchTypedCollection(B, t);
          break;
        }
        this.host.declare(`declare zeroext i1 @scr_dyn_native_collection_is(ptr, i32, ptr)`);
        const r = B.tmp();
        B.line(
          `${r} = call zeroext i1 @scr_dyn_native_collection_is(ptr %d, i32 ${t.kind === "map" ? 1 : 0}, ptr ${typed ? this.host.cstr(typeKey(t)) : "null"})`,
        );
        B.terminate(`ret i1 ${r}`);
        break;
      }
      case "bigint":
        kindIs(DYN_KIND.BIGINT);
        break;
      case "promise":
        kindIs(DYN_KIND.PROMISE);
        break;
      case "procStream": {
        this.host.declare(`declare zeroext i1 @scr_dyn_process_stdio_is(ptr)`);
        const matched = B.tmp();
        B.line(`${matched} = call zeroext i1 @scr_dyn_process_stdio_is(ptr %d)`);
        B.terminate(`ret i1 ${matched}`);
        break;
      }
      case "symbol":
        kindIs(DYN_KIND.SYMBOL);
        break;
      case "f64":
        kindIs(DYN_KIND.NUM);
        break;
      case "string":
        kindIs(DYN_KIND.STR);
        break;
      case "bool":
        kindIs(DYN_KIND.BOOL);
        break;
      case "nullT":
        kindIs(DYN_KIND.NULL);
        break;
      case "undefinedT":
        kindIs(DYN_KIND.UNDEF);
        break;
      case "dyn":
        // An `unknown` target: every dyn value fits, undefined included.
        B.terminate(`ret i1 true`);
        break;
      case "bytes": {
        this.host.declare(`declare zeroext i1 @scr_dyn_bytes_is(ptr, i32)`);
        const matched = B.tmp();
        B.line(
          `${matched} = call zeroext i1 @scr_dyn_bytes_is(ptr %d, i32 ${BYTES_ELEM_NUM[t.elem]})`,
        );
        B.terminate(`ret i1 ${matched}`);
        break;
      }
      case "func":
        this.host.declare(`declare zeroext i1 @scr_dyn_is_callable(ptr)`);
        {
          const matched = B.tmp();
          B.line(`${matched} = call zeroext i1 @scr_dyn_is_callable(ptr %d)`);
          B.terminate(`ret i1 ${matched}`);
        }
        break;
      case "classval": {
        this.host.declare(`declare zeroext i1 @scr_dyn_class_is(ptr, ptr)`);
        const matched = B.tmp();
        B.line(
          `${matched} = call zeroext i1 @scr_dyn_class_is(ptr %d, ptr ${this.host.cstr(key)})`,
        );
        B.terminate(`ret i1 ${matched}`);
        break;
      }
      case "generator":
        // Only an exact native capsule carries these channel types.
        B.terminate(`ret i1 false`);
        break;
      case "object": {
        if (t.className !== "%Error") {
          // Exact class capsules returned true before materialization.
          // Plain dyn objects carry no class brand.
          B.terminate(`ret i1 false`);
          break;
        }
        const kd = this.kindOf(B, "%d");
        const isObj = B.tmp();
        B.line(`${isObj} = icmp eq i32 ${kd}, ${DYN_KIND.OBJ}`);
        const lObj = B.newLabel("dm.err.obj");
        const lFail = B.newLabel("dm.err.fail");
        B.condBr(isObj, lObj, lFail);
        B.startBlock(lObj);
        const marker = this.objGetLit(B, "%d", "%error");
        const present = B.tmp();
        B.line(`${present} = icmp ne ptr ${marker}, null`);
        B.terminate(`ret i1 ${present}`);
        B.startBlock(lFail);
        B.terminate(`ret i1 false`);
        break;
      }
      case "record": {
        const shape = this.host.recordsById.get(t.shapeId);
        if (!shape)
          throw new InternalCompilerError(
            `llvm emitter bug: dynCheck of unknown shape ${t.shapeId}`,
          );
        const fail = B.newLabel("dm.f");
        // A tuple matches a JSON ARRAY of EXACTLY its arity, positionally.
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const { source, owned } = this.arraySource(B, () => B.terminate(`ret i1 false`));
          const isArr = B.tmp();
          B.line(`${isArr} = icmp eq i32 ${this.kindOf(B, source)}, ${DYN_KIND.ARR}`);
          const l1 = B.newLabel("dm.a");
          B.condBr(isArr, l1, fail);
          B.startBlock(l1);
          const len = this.lenOf(B, source);
          const lenOk = B.tmp();
          B.line(`${lenOk} = icmp eq ${this.S} ${len}, ${byIndex.length}`);
          const l2 = B.newLabel("dm.l");
          B.condBr(lenOk, l2, fail);
          B.startBlock(l2);
          const items = this.itemsOf(B, source);
          for (const [i, f] of byIndex.entries()) {
            const e = this.itemAt(B, items, `${i}`);
            const m = B.tmp();
            B.line(
              `${m} = call zeroext i1 @${this.dynMatchHelper(f.type, preserveRefs)}(ptr ${e})`,
            );
            const ln = B.newLabel("dm.i");
            B.condBr(m, ln, fail);
            B.startBlock(ln);
          }
          this.releaseIslandSource(B, source, owned);
          B.terminate(`ret i1 true`);
          B.startBlock(fail);
          this.releaseIslandSource(B, source, owned);
          B.terminate(`ret i1 false`);
          break;
        }
        // An index-signature shape walks every own key, so it reads the
        // whole object first; the other records read each field. The
        // snapshot is the index's own-key view only: a declared field is an
        // ordinary property read, which also answers a member the object
        // inherits or defines as non-enumerable.
        let src = "%d";
        let srcOwned: string | null = null;
        if (shape.indexValue) {
          const picked = this.objectSource(
            B,
            () => B.terminate(`ret i1 false`),
            this.declaredFieldTable(t.shapeId, shape),
          );
          src = picked.source;
          srcOwned = picked.owned;
        }
        const kind = this.kindOf(B, src);
        const isObj = B.tmp();
        B.line(`${isObj} = icmp eq i32 ${kind}, ${DYN_KIND.OBJ}`);
        const l0 = B.newLabel("dm.o");
        let readable = isObj;
        if (!shape.indexValue) {
          const proxy = B.tmp();
          readable = B.tmp();
          B.line(`${proxy} = icmp eq i32 ${kind}, ${DYN_KIND.PROXY}`);
          B.line(`${readable} = or i1 ${isObj}, ${proxy}`);
          // A native handle (a URL, a MIMEType, a Set) is a JavaScript
          // object: Node answers its members through the handle's getters,
          // so a record shape matches it like a plain object.
          const handle = B.tmp();
          const withHandle = B.tmp();
          B.line(`${handle} = icmp eq i32 ${kind}, ${DYN_KIND.HANDLE}`);
          B.line(`${withHandle} = or i1 ${readable}, ${handle}`);
          readable = withHandle;
          if (this.islandReads()) {
            const island = this.isIslandValue(B);
            const objectOrProxy = readable;
            readable = B.tmp();
            B.line(`${readable} = or i1 ${objectOrProxy}, ${island}`);
          }
        }
        B.condBr(readable, l0, fail);
        B.startBlock(l0);
        // dyn ('unknown') fields match ANY value, present or missing. The
        // order index is no key.
        for (const f of shape.fields) {
          if (f.type.kind === "dyn" || f.name === KEY_ORDER_FIELD) continue;
          const { value: m, release } = this.memberRead(B, f.name, f.type);
          const lNext = B.newLabel("dm.n");
          this.pendingBail(
            B,
            "dm.read",
            () => {
              B.line(`call void @${release}(ptr ${m})`);
              this.releaseIslandSource(B, src, srcOwned);
            },
            "i1 false",
          );
          const ok = B.tmp();
          B.line(`${ok} = call zeroext i1 @${this.dynMatchHelper(f.type, preserveRefs)}(ptr ${m})`);
          B.line(`call void @${release}(ptr ${m})`);
          B.condBr(ok, lNext, fail);
          B.startBlock(lNext);
        }
        // Index-signature shapes: UNDECLARED keys must fit the overflow
        // value type. A dyn value type accepts anything.
        if (shape.indexValue && shape.indexValue.kind !== "dyn") {
          this.host.declare(`declare i32 @memcmp(ptr, ptr, ${this.S})`);
          const n = this.lenOf(B, src);
          this.i64Loop(B, "dm.ov", n, (i, brNext) => {
            const ent = this.entryAt(B, src, i);
            // Skip declared keys.
            for (const f of shape.fields) {
              const klen = Buffer.byteLength(f.name, "utf8");
              const lenEq = B.tmp();
              B.line(`${lenEq} = icmp eq ${this.S} ${ent.keyLen}, ${klen}`);
              const lCmp = B.newLabel("dm.kc");
              const lNo = B.newLabel("dm.kn");
              B.condBr(lenEq, lCmp, lNo);
              B.startBlock(lCmp);
              const c = B.tmp();
              const same = B.tmp();
              B.line(
                `${c} = call i32 @memcmp(ptr ${ent.key}, ptr ${this.host.cstr(f.name)}, ${this.S} ${klen}) ; ${llvmCommentText(f.name)}`,
              );
              B.line(`${same} = icmp eq i32 ${c}, 0`);
              const lNo2 = B.newLabel("dm.kn");
              const skip = B.newLabel("dm.ks");
              B.condBr(same, skip, lNo2);
              B.startBlock(skip);
              brNext();
              B.startBlock(lNo2);
              B.br(lNo);
              B.startBlock(lNo);
            }
            const ok = B.tmp();
            B.line(
              `${ok} = call zeroext i1 @${this.dynMatchHelper(shape.indexValue!, preserveRefs)}(ptr ${ent.value})`,
            );
            const lOk = B.newLabel("dm.vo");
            B.condBr(ok, lOk, fail);
            B.startBlock(lOk);
          });
        }
        this.releaseIslandSource(B, src, srcOwned);
        B.terminate(`ret i1 true`);
        B.startBlock(fail);
        this.releaseIslandSource(B, src, srcOwned);
        B.terminate(`ret i1 false`);
        break;
      }
      case "array": {
        const m = this.dynMatchHelper(t.elem, preserveRefs);
        const fail = B.newLabel("dm.f");
        const { source, owned } = this.arraySource(B, () => B.terminate(`ret i1 false`));
        const isArr = B.tmp();
        B.line(`${isArr} = icmp eq i32 ${this.kindOf(B, source)}, ${DYN_KIND.ARR}`);
        const l0 = B.newLabel("dm.a");
        B.condBr(isArr, l0, fail);
        B.startBlock(l0);
        const n = this.lenOf(B, source);
        const items = this.itemsOf(B, source);
        this.i64Loop(B, "dm.el", n, (i, brNext, next) => {
          this.host.declare(`declare zeroext i1 @scr_dyn_arr_has_index(ptr, ${this.S})`);
          const present = B.tmp();
          B.line(
            `${present} = call zeroext i1 @scr_dyn_arr_has_index(ptr ${source}, ${this.S} ${i})`,
          );
          const valueLabel = B.newLabel("dm.present");
          const holeLabel = B.newLabel("dm.hole");
          B.condBr(present, valueLabel, holeLabel);
          B.startBlock(holeLabel);
          brNext();
          B.startBlock(valueLabel);
          const e = this.itemAt(B, items, i);
          if (t.optionalElements) {
            // A `(T | undefined)[]` stored as T elements takes undefined
            // elements as well.
            const undef = B.tmp();
            const checkLabel = B.newLabel("dm.check");
            B.line(`${undef} = icmp eq i32 ${this.kindOf(B, e)}, ${DYN_KIND.UNDEF}`);
            B.condBr(undef, next, checkLabel);
            B.startBlock(checkLabel);
          }
          const ok = B.tmp();
          B.line(`${ok} = call zeroext i1 @${m}(ptr ${e})`);
          const lOk = B.newLabel("dm.eo");
          B.condBr(ok, lOk, fail);
          B.startBlock(lOk);
        });
        this.releaseIslandSource(B, source, owned);
        B.terminate(`ret i1 true`);
        B.startBlock(fail);
        this.releaseIslandSource(B, source, owned);
        B.terminate(`ret i1 false`);
        break;
      }
      case "union": {
        const def = this.host.unionsById.get(t.unionId);
        if (!def)
          throw new InternalCompilerError(
            `llvm emitter bug: dynCheck of unknown union ${t.unionId}`,
          );
        // Arms in canonical order; any full match answers true.
        const yes = B.newLabel("dm.y");
        const canonical = def.arms.map((_, tag) => tag);
        this.capsuleArmFirst(
          B,
          def,
          this.capsuleArms(def, canonical),
          def.arms.map(() => yes),
        );
        const values = this.dispatchValues(def);
        if (values !== null) {
          const no = B.newLabel("dm.n");
          this.unionArmsByDiscriminant(
            B,
            def,
            values,
            canonical,
            def.arms.map(() => yes),
            no,
            preserveRefs,
            `@${name}.cases`,
          );
          B.startBlock(no);
        } else
          for (let tag = 0; tag < def.arms.length; tag++) {
            const ln = B.newLabel("dm.n");
            this.unionArmMatch(B, def, tag, yes, ln, preserveRefs);
            B.startBlock(ln);
          }
        B.terminate(`ret i1 false`);
        B.startBlock(yes);
        B.terminate(`ret i1 true`);
        break;
      }
      default: {
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (!h)
          throw new LlvmUnsupportedError(
            `dynMatch:${t.kind}`,
            undefined,
            `a checked-dynamic value tested against type ${typeKey(t)}`,
          );
        const adopted = this.islandConversion(t);
        if (adopted) {
          // An island's own instance matches too: its runtime unit answers.
          const matched = B.tmp();
          this.host.declare(`declare zeroext i1 @${adopted.is}(ptr)`);
          B.line(`${matched} = call zeroext i1 @${adopted.is}(ptr %d)`);
          B.terminate(`ret i1 ${matched}`);
          break;
        }
        const kd = this.kindOf(B, "%d");
        const isHandle = B.tmp();
        B.line(`${isHandle} = icmp eq i32 ${kd}, ${DYN_KIND.HANDLE}`);
        const lHandle = B.newLabel("dm.handle");
        const lNo = B.newLabel("dm.handle.no");
        B.condBr(isHandle, lHandle, lNo);
        B.startBlock(lHandle);
        const tagPtr = B.tmp();
        const tag = B.tmp();
        B.line(
          `${tagPtr} = getelementptr inbounds i8, ptr %d, i64 ${this.abiOffset(24, 20)} ; ->v.handle.tag`,
        );
        B.line(`${tag} = load i32, ptr ${tagPtr}`);
        const matched = B.tmp();
        B.line(`${matched} = icmp eq i32 ${tag}, ${DYN_HANDLE_TAG_NUM[t.kind]}`);
        B.terminate(`ret i1 ${matched}`);
        B.startBlock(lNo);
        B.terminate(`ret i1 false`);
        break;
      }
    }
    this.defs.push(
      `define internal zeroext i1 @${wrapped ? `${name}_body` : name}(ptr %d) ${FN_ATTRS} { ; matches ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    if (wrapped) this.emitVisitWrapper(name, t, recursive ? "match" : "visit");
    this.host.journalBuilt?.();
    return name;
  }

  /* ── schema-directed JSON.parse ───────────────────────────────── */

  private readonly jsonSchemas = new Map<string, string>();
  private readonly jsonParsers = new Map<string, string>();
  private readonly recordNameTables = new Map<string, { names: string; lens: string }>();
  /** Some emitted helper can keep a record's undeclared source: a checked
   * record builder that notes it, or a JSON schema of a closed record
   * (alloc.ts RECORD_SOURCES_GATE). */
  keepsRecordSources = false;
  /** The record types those helpers keep a source for, by shape id: none
   * may be a type whose source tests the frontend removed
   * (IrModule.recordSourcesFolded, LlvmEmitter.disposeObserverGates). */
  readonly keptSourceShapes = new Set<string>();

  /** Targets the one-pass parser (scr_json_parse_schema) can build
   * directly: number, boolean and string leaves inside arrays and records
   * (no tuple, internal '%' slot or `__proto__` member; at most 64 declared
   * fields, and at least one unless an index signature collects the
   * members), record members typed as unions of those leaves, records and
   * arrays, null and undefined (optional and nullable members; see
   * jsonUnionSupported), discriminated unions of records anywhere (see
   * jsonDiscriminatedSupported), and index signatures whose value type is
   * not a union. Everything else keeps the checked-dynamic route alone. */
  private jsonSchemaSupported(t: IrType, visiting: Set<string>, member = false): boolean {
    switch (t.kind) {
      case "f64":
      case "bool":
      case "string":
        return true;
      case "array":
        return this.jsonSchemaSupported(t.elem, visiting);
      case "record": {
        if (visiting.has(t.shapeId)) return true;
        const shape = this.host.recordsById.get(t.shapeId);
        if (!shape || shape.tuple) return false;
        const index = shape.indexValue;
        if (shape.fields.length > 64 || (shape.fields.length === 0 && !index)) return false;
        visiting.add(t.shapeId);
        return (
          shape.fields.every(
            (f) =>
              f.name === KEY_ORDER_FIELD ||
              (!f.name.startsWith("%") &&
                f.name !== "__proto__" &&
                this.jsonSchemaSupported(f.type, visiting, true)),
          ) &&
          (!index || this.jsonSchemaSupported(index, visiting))
        );
      }
      case "union": {
        const def = this.host.unionsById.get(t.unionId);
        if (def?.discriminant) return this.jsonDiscriminatedSupported(def, visiting);
        return member && this.jsonUnionSupported(t, visiting);
      }
      default:
        return false;
    }
  }

  /** A discriminated union the one-pass parser writes directly, as a record
   * member, an array element or the whole document: record arms that each
   * name the string literals their discriminant member holds, every
   * literal naming one arm, plus null and undefined arms. An object then
   * selects the one arm whose literal its discriminant member holds, the
   * only arm the checked route's literal tests leave to match
   * (unionArmsByDiscriminant); an object holding no such literal declines. */
  private jsonDiscriminatedSupported(def: IrUnionDef, visiting: Set<string>): boolean {
    const discriminant = def.discriminant!;
    const literals = new Set<string>();
    let records = 0;
    const supported = def.arms.every((arm, tag) => {
      if (arm.kind === "nullT" || arm.kind === "undefinedT") return true;
      if (arm.kind !== "record") return false;
      records++;
      const guard = discriminant.cases.find((candidate) => candidate.tag === tag);
      if (!guard || guard.values.length === 0) return false;
      for (const value of guard.values) {
        if (typeof value !== "string" || literals.has(value)) return false;
        literals.add(value);
      }
      return this.jsonSchemaSupported(arm, visiting);
    });
    return supported && records >= 2;
  }

  /** A union record member the one-pass parser writes directly: every arm
   * a number, boolean, string, null, undefined, or a supported record or
   * array, with at most one record and one array arm and no discriminant.
   * Each JSON value kind then selects at most one arm, so the checked
   * route's first full match is that arm, and a value that arm rejects
   * fails every arm. */
  private jsonUnionSupported(t: IrType & { kind: "union" }, visiting: Set<string>): boolean {
    const def = this.host.unionsById.get(t.unionId);
    if (!def || def.discriminant) return false;
    let records = 0,
      arrays = 0;
    return def.arms.every((arm) => {
      switch (arm.kind) {
        case "f64":
        case "bool":
        case "string":
        case "nullT":
        case "undefinedT":
          return true;
        case "record":
          return ++records === 1 && this.jsonSchemaSupported(arm, visiting);
        case "array":
          return ++arrays === 1 && this.jsonSchemaSupported(arm, visiting);
        default:
          return false;
      }
    });
  }

  /** The ScrJsonSchema constant for t (scr_runtime.h layout). Records list
   * fields in declaration order — the order JSON.stringify writes — so the
   * runtime's next-field guess usually matches without a scan. */
  private jsonSchema(t: IrType): string {
    const key = typeKey(t);
    const existing = this.jsonSchemas.get(key);
    if (existing) return existing;
    const host = this.host;
    const S = host.sizeType;
    const name = this.host.contentSymbol("sc_jsch_", key);
    this.jsonSchemas.set(key, name);
    this.host.journalAllocated?.(name, "dyn.jsonSchema", [t]);
    let body: string;
    switch (t.kind) {
      case "f64":
      case "bool":
      case "string": {
        const kind = t.kind === "f64" ? 0 : t.kind === "bool" ? 1 : 2;
        body = `${S} ${kind}, ${S} 0, ptr null, ptr null, ptr null, ptr null, ptr null, ptr null, ${S} 0`;
        break;
      }
      case "array": {
        const elem = this.jsonSchema(t.elem);
        const ctor = `${name}_new`;
        this.defs.push(
          `define internal ptr @${ctor}(${S} %cap) ${FN_ATTRS} {`,
          `entry:`,
          `  %a = ${arrNewCall(host, t.elem, "%cap")}`,
          `  ret ptr %a`,
          `}`,
          ``,
        );
        body = `${S} 4, ${S} 0, ptr null, ptr @${elem}, ptr null, ptr @${ctor}, ptr ${vAdapters(host, t).release}, ptr null, ${S} 0`;
        break;
      }
      case "record": {
        const shape = host.recordsById.get(t.shapeId);
        if (!shape)
          throw new InternalCompilerError(
            `llvm emitter bug: JSON schema of unknown shape ${t.shapeId}`,
          );
        const struct = mangleRecordStruct(t.shapeId);
        const base = host.nullableUnions.fieldBase(t.shapeId);
        const index = new Map(shape.fields.map((f, i) => [f.name, i + base]));
        // The runtime names kept-source keys by this index (record-sources.ts).
        // The order index is no key: parsed values keep the table's order
        // and their source's own order.
        const order = recordSourceFieldOrder(shape).filter((name) => name !== KEY_ORDER_FIELD);
        if (recordMayKeepSource(shape)) {
          this.keepsRecordSources = true;
          this.keptSourceShapes.add(t.shapeId);
        }
        const fieldTy = `{ ptr, ${S}, ${S}, ptr }`;
        const entries = order.map((fieldName) => {
          const field = shape.fields[index.get(fieldName)! - base]!;
          const sub = this.jsonSchema(field.type);
          const offset = `ptrtoint (ptr getelementptr (%${struct}, ptr null, i64 0, i32 ${index.get(fieldName)}) to ${S})`;
          return `${fieldTy} { ptr ${host.cstr(fieldName)}, ${S} ${Buffer.byteLength(fieldName, "utf8")}, ${S} ${offset}, ptr @${sub} }`;
        });
        let fields = "null";
        if (entries.length > 0) {
          fields = `@${name}_fields`;
          this.defs.push(
            `${fields} = internal constant [${entries.length} x ${fieldTy}] [${entries.join(", ")}]`,
            ``,
          );
        }
        // An index signature's undeclared members go to the overflow map
        // after the declared fields.
        const overflow = shape.indexValue
          ? {
              elem: `@${this.jsonSchema(shape.indexValue)}`,
              offset: `ptrtoint (ptr getelementptr (%${struct}, ptr null, i64 0, i32 ${shape.fields.length + base}) to ${S})`,
            }
          : { elem: "null", offset: "0" };
        body = `${S} 3, ${S} ${entries.length}, ptr ${fields}, ptr ${overflow.elem}, ptr @${mangleRecordNew(t.shapeId)}, ptr null, ptr ${vAdapters(host, t).release}, ptr null, ${S} ${overflow.offset}`;
        break;
      }
      case "union": {
        // A discriminated union can be a whole document, whose value the
        // parser releases when text follows it.
        const release = host.unionsById.get(t.unionId)?.discriminant
          ? vAdapters(host, t).release
          : "null";
        body = `${S} 5, ${S} 0, ptr null, ptr null, ptr null, ptr null, ptr ${release}, ptr @${this.jsonUnionSchema(t, name)}, ${S} 0`;
        break;
      }
      default:
        throw new InternalCompilerError(`llvm emitter bug: JSON schema of ${t.kind}`);
    }
    this.defs.push(
      `@${name} = internal constant { ${S}, ${S}, ptr, ptr, ptr, ptr, ptr, ptr, ${S} } { ${body} }`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /** The ScrJsonUnion descriptor of a union member (scr_json.h layout):
   * its slot representation, the arm each JSON value kind selects, and the
   * values the runtime stores for null and for a missing member. Boxed
   * unions build their boxes through `<name>_box`. A discriminated union
   * also lists its object arms by discriminant literal (`<name>_cases`),
   * and, because it can be an array element or a whole document, whose
   * values are boxes unless the union is a pointer union, it keeps its null
   * value and box whatever its field representation. */
  private jsonUnionSchema(t: IrType & { kind: "union" }, name: string): string {
    const host = this.host;
    const S = host.sizeType;
    const def = host.unionsById.get(t.unionId);
    if (!def) throw new InternalCompilerError(`llvm emitter bug: JSON schema of ${t.unionId}`);
    const nullable = host.nullableUnions.has(t.unionId);
    const inline = host.inlineUnions.record(t);
    const repr = nullable ? 0 : inline ? 1 : 2;
    // Indexed by SCR_JARM_*: null, number, boolean, string, object, array, absent.
    const armKinds = ["nullT", "f64", "bool", "string", "record", "array", "undefinedT"];
    const tags = armKinds.map((kind) => def.arms.findIndex((arm) => arm.kind === kind));
    const arms = armKinds.map((_, i) =>
      i >= 1 && i <= 5 && tags[i]! >= 0
        ? `ptr @${this.jsonSchema(def.arms[tags[i]!]!)}`
        : "ptr null",
    );
    const nullTag = tags[0]!;
    const absentTag = tags[6]!;
    const values = !inline || def.discriminant !== undefined;
    const nullValue = values && nullTag >= 0 ? host.unitInstanceRef(t.unionId, nullTag) : "null";
    const absentValue = values && absentTag >= 0 ? host.absentInstanceRef(t.unionId) : "null";
    let box = "null";
    if (repr === 2 || (def.discriminant && !nullable)) {
      box = `@${name}_box`;
      const lines = [`define internal ptr ${box}(i32 %tag, i64 %bits) ${FN_ATTRS} {`, `entry:`];
      const cases: string[] = [];
      const blocks: string[] = [];
      def.arms.forEach((arm, tag) => {
        if (arm.kind === "nullT" || arm.kind === "undefinedT") return;
        cases.push(`i32 ${tag}, label %arm${tag}`);
        blocks.push(`arm${tag}:`);
        if (arm.kind === "f64") {
          host.declare(`declare ptr @scr_union_new_f64(i32, double)`);
          blocks.push(
            `  %f${tag} = bitcast i64 %bits to double`,
            `  %u${tag} = call ptr @scr_union_new_f64(i32 ${tag}, double %f${tag})`,
          );
        } else if (arm.kind === "bool") {
          host.declare(`declare ptr @scr_union_new_bool(i32, i1 zeroext)`);
          blocks.push(
            `  %b${tag} = trunc i64 %bits to i1`,
            `  %u${tag} = call ptr @scr_union_new_bool(i32 ${tag}, i1 zeroext %b${tag})`,
          );
        } else {
          const rc = vAdapters(host, arm);
          host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
          blocks.push(
            `  %p${tag} = inttoptr i64 %bits to ptr`,
            `  %u${tag} = call ptr @scr_union_new_ref(i32 ${tag}, ptr %p${tag}, ptr ${rc.retain}, ptr ${rc.release}, ptr ${traceArg(host, arm)})`,
          );
        }
        blocks.push(`  ret ptr %u${tag}`);
      });
      this.defs.push(
        ...lines,
        `  switch i32 %tag, label %none [ ${cases.join(" ")} ]`,
        `none:`,
        `  unreachable`,
        ...blocks,
        `}`,
        ``,
      );
    }
    let cases = "null";
    if (def.discriminant) {
      const discriminant = def.discriminant;
      const caseTy = `{ ptr, ${S}, ${S}, ptr }`;
      const entries = discriminant.cases.flatMap((guard) =>
        guard.values.map(
          (value) =>
            `${caseTy} { ptr ${host.cstr(String(value))}, ${S} ${Buffer.byteLength(String(value), "utf8")}, ${S} ${guard.tag}, ptr @${this.jsonSchema(def.arms[guard.tag]!)} }`,
        ),
      );
      const table = `@${name}_case_table`;
      cases = `@${name}_cases`;
      this.defs.push(
        `${table} = internal constant [${entries.length} x ${caseTy}] [${entries.join(", ")}]`,
        `${cases} = internal constant { ptr, ${S}, ${S}, ptr } { ptr ${host.cstr(discriminant.field)}, ${S} ${Buffer.byteLength(discriminant.field, "utf8")}, ${S} ${entries.length}, ptr ${table} }`,
        ``,
      );
    }
    const descriptor = `${name}_union`;
    this.defs.push(
      `@${descriptor} = internal constant { ${S}, [7 x ${S}], [7 x ptr], ptr, ptr, ptr, ptr } { ${S} ${repr}, [7 x ${S}] [${tags.map((tag) => `${S} ${tag}`).join(", ")}], [7 x ptr] [${arms.join(", ")}], ptr ${nullValue}, ptr ${absentValue}, ptr ${box}, ptr ${cases} }`,
      ``,
    );
    return descriptor;
  }

  /** `record.sourceSpread(built, value)`: the built record keeps value's
   * kept-source order over its own declared names. */
  emitRecordSourceSpread(B: BlockBuilder, built: string, value: string, shapeId: string): void {
    const host = this.host;
    const shape = host.recordsById.get(shapeId)!;
    this.keepsRecordSources = true;
    this.keptSourceShapes.add(shapeId);
    const names = this.recordNameTable(shapeId, shape);
    host.declare(`declare void @scr_record_source_spread(ptr, ptr, ptr, ptr, ${host.sizeType})`);
    B.line(
      `call void @scr_record_source_spread(ptr ${built}, ptr ${value}, ptr ${names.names}, ptr ${names.lens}, ${host.sizeType} ${shape.fields.length})`,
    );
  }

  /** `record.sourceNote(built, keys)`: the built record keeps `keys` as its
   * source when they hold an undeclared key (a width spread's copy) or
   * another order: the declared keys a declared spread merge's sources
   * supplied, in creation order, or a width spread's own keys in order
   * (declared ones are placeholders; scr_record_source_note). */
  emitRecordSourceNote(B: BlockBuilder, built: string, keys: string, shapeId: string): void {
    const host = this.host;
    const shape = host.recordsById.get(shapeId)!;
    this.keepsRecordSources = true;
    this.keptSourceShapes.add(shapeId);
    const names = this.recordNameTable(shapeId, shape);
    host.declare(`declare void @scr_record_source_note(ptr, ptr, ptr, ptr, ${host.sizeType})`);
    B.line(
      `call void @scr_record_source_note(ptr ${built}, ptr ${keys}, ptr ${names.names}, ptr ${names.lens}, ${host.sizeType} ${shape.fields.length})`,
    );
  }

  /** The declared-name tables scr_record_source_note scans: parallel
   * constant arrays of field-name bytes and byte lengths in declaration
   * order (the order the record serializes), interned per shape. Internal
   * '%'-fields follow, so they never count as undeclared source keys. */
  private recordNameTable(shapeId: string, shape: IrRecordShape): { names: string; lens: string } {
    const existing = this.recordNameTables.get(shapeId);
    if (existing) return existing;
    const host = this.host;
    const S = host.sizeType;
    const base = this.host.contentSymbol("sc_rnames_", shapeId);
    const table = { names: `@${base}`, lens: `@${base}_lens` };
    this.recordNameTables.set(shapeId, table);
    this.host.journalAllocated?.(base, "dyn.recordNameTable", [shapeId]);
    const n = shape.fields.length;
    const names = recordSourceFieldOrder(shape);
    this.defs.push(
      `@${base} = internal constant [${n} x ptr] [${names.map((name) => `ptr ${host.cstr(name)}`).join(", ")}]`,
      `@${base}_lens = internal constant [${n} x ${S}] [${names.map((name) => `${S} ${Buffer.byteLength(name, "utf8")}`).join(", ")}]`,
      ``,
    );
    this.host.journalBuilt?.();
    return table;
  }

  /** `sc_jp_<n>(ptr text) -> T` for `JSON.parse(text) as T`, or null when T
   * is not a schema target. Tries the one-pass schema parser; when it
   * declines (any input the checked route might reject or read
   * differently), runs the checked-dynamic route — scr_json_parse plus the
   * dynCheck builder — which reports the exact error. Returns +1, or null
   * with the pending flag set. */
  jsonParseHelper(t: IrType): string | null {
    if (
      t.kind !== "record" &&
      t.kind !== "array" &&
      !(t.kind === "union" && this.host.unionsById.get(t.unionId)?.discriminant)
    )
      return null;
    const key = typeKey(t);
    const existing = this.jsonParsers.get(key);
    if (existing) return existing;
    if (!this.jsonSchemaSupported(t, new Set())) return null;
    const host = this.host;
    const name = this.host.contentSymbol("sc_jp_", key);
    this.jsonParsers.set(key, name);
    this.host.journalAllocated?.(name, "dyn.jsonParseHelper", [t]);
    const schema = this.jsonSchema(t);
    const check = this.dynCheckHelper(t);
    host.declare(`declare ptr @scr_json_parse_schema(ptr, ptr)`);
    host.declare(`declare ptr @scr_json_parse(ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    this.defs.push(
      `define internal ptr @${name}(ptr %text) ${FN_ATTRS} { ; JSON.parse as ${llvmCommentText(key)}`,
      `entry:`,
      `  %fast = call ptr @scr_json_parse_schema(ptr %text, ptr @${schema})`,
      `  %hit = icmp ne ptr %fast, null`,
      `  br i1 %hit, label %done, label %slow`,
      `done:`,
      `  ret ptr %fast`,
      `slow:`,
      `  %d = call ptr @scr_json_parse(ptr %text)`,
      `  %bad = icmp eq ptr %d, null`,
      `  br i1 %bad, label %fail, label %check`,
      `fail:`,
      `  ret ptr null`,
      `check:`,
      `  %v = call ptr @${check}(ptr %d, ptr null)`,
      `  call void @scr_dyn_release(ptr %d)`,
      `  ret ptr %v`,
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── dynCheckHelper (walkers.ts, ported) ──────────────────────── */

  /** `sc_dc_<n>(ptr d, ptr path) -> T` — validate the checked-dynamic tree against T and
   * BUILD the typed value (+1), or throw the catchable path-annotated
   * TypeError and return a dummy with the pending flag set. */
  /** The array a live view's snapshot commits back into, for element types
   * whose arrays can hold foreign elements (LlEmitter.mayHoldForeign):
   * like dynCheckHelper's array case on a checked array `%d`, except that
   * an element the element type cannot hold is stored as a foreign element
   * (undefined as a present undefined) instead of failing the conversion.
   * Boolean arrays, whose slots cannot hold one, keep the failing check. */
  dynViewArrayHelper(t: IrType & { kind: "array" }): string {
    const builderKey = `view:${typeKey(t)}`;
    const existing = this.dynBuilders.get(builderKey);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dva_", builderKey);
    this.dynBuilders.set(builderKey, name);
    const host = this.host;
    const elem = t.elem;
    const check = this.dynCheckHelper(elem);
    const match = this.dynMatchHelper(elem);
    const B = new BlockBuilder();
    const n = this.lenOf(B, "%d");
    const a = B.tmp();
    B.line(`${a} = ${arrNewCall(host, elem, n)}`);
    const items = this.itemsOf(B, "%d");
    const acc = elemAccess(elem);
    const accTy = acc === "f64" ? "double" : acc === "bool" ? "i1" : "ptr";
    host.declare(
      `declare double @scr_arr_push_${acc}(ptr, ${acc === "bool" ? "i1 zeroext" : accTy})`,
    );
    host.declare(`declare zeroext i1 @scr_dyn_arr_has_index(ptr, ${this.S})`);
    host.declare(`declare void @scr_arr_set_len(ptr, double)`);
    host.declare(`declare zeroext i1 @scr_arr_set_foreign(ptr, double, ptr)`);
    this.i64Loop(B, "dva", n, (i) => {
      const index = B.tmp();
      B.line(`${index} = ${sizeToDouble(this.S)} ${this.S} ${i} to double`);
      const present = B.tmp();
      B.line(`${present} = call zeroext i1 @scr_dyn_arr_has_index(ptr %d, ${this.S} ${i})`);
      const valueLabel = B.newLabel("dva.present");
      const holeLabel = B.newLabel("dva.hole");
      const typedLabel = B.newLabel("dva.typed");
      const foreignLabel = B.newLabel("dva.foreign");
      const doneLabel = B.newLabel("dva.done");
      B.condBr(present, valueLabel, holeLabel);
      B.startBlock(holeLabel);
      const length = B.tmp();
      B.line(`${length} = fadd double ${index}, 1.0`);
      B.line(`call void @scr_arr_set_len(ptr ${a}, double ${length})`);
      B.br(doneLabel);
      B.startBlock(valueLabel);
      const e = this.itemAt(B, items, i);
      const fits = B.tmp();
      B.line(`${fits} = call zeroext i1 @${match}(ptr ${e})`);
      B.condBr(fits, typedLabel, foreignLabel);
      B.startBlock(foreignLabel);
      const kept = B.tmp();
      B.line(`${kept} = call zeroext i1 @scr_arr_set_foreign(ptr ${a}, double ${index}, ptr ${e})`);
      B.condBr(kept, doneLabel, typedLabel);
      B.startBlock(typedLabel);
      const v = B.tmp();
      B.line(`${v} = call ${this.valTy(elem)} @${check}(ptr ${e}, ptr null)`);
      this.pendingBail(
        B,
        "dva",
        () => {
          host.declare(`declare void @scr_arr_release(ptr)`);
          B.line(`call void @scr_arr_release(ptr ${a})`);
        },
        "ptr null",
        elem,
        v,
      );
      const pushed = B.tmp();
      B.line(`${pushed} = call double @scr_arr_push_${acc}(ptr ${a}, ${accTy} ${v})`);
      B.br(doneLabel);
      B.startBlock(doneLabel);
    });
    B.terminate(`ret ptr ${a}`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %path) ${FN_ATTRS} { ; view commit ${llvmCommentText(typeKey(t))}`,
      B.render(),
      `}`,
      ``,
    );
    return name;
  }

  /** The checked conversion of the dynamic value `d` to the record type `t`
   * at a call site: the name of the converted record (+1).
   *
   * A record type's own values come back as capsules that still carry the
   * address of the type key they were boxed with. One address compare finds
   * them and hands out the same object, with no call. Every other value,
   * and a capsule boxed with another copy of the key constant (a second
   * object file of one program), takes the helper, whose first test compares
   * the key by content and whose remaining paths view, convert or throw.
   *
   * A typed slot's conversion (dynCheck.shared) passes `adopting`, the
   * type's dynCheckAdoptingHelper, which then stands in the helper's place:
   * the site's text differs from the unflagged site's in that name only. */
  checkedRecordConversion(
    B: BlockBuilder,
    t: IrType & { kind: "record" },
    d: string,
    path: string,
    preserveRefs = false,
    adopting?: string,
  ): string {
    const helper = adopting ?? this.dynCheckHelper(t, preserveRefs);
    const host = this.host;
    // A codec handle's record is found through its box, never as a capsule.
    if (textCodecRecordClass(t, (id) => host.recordsById.get(id)) !== null) {
      const converted = B.tmp();
      B.line(`${converted} = call ptr @${helper}(ptr ${d}, ptr ${path})`);
      return converted;
    }
    const capsule = B.tmp();
    B.line(`${capsule} = icmp eq i32 ${this.kindOf(B, d)}, ${DYN_KIND.TYPED_REF}`);
    const lCapsule = B.newLabel("dc.own.cap");
    const lOwn = B.newLabel("dc.own.hit");
    const lOther = B.newLabel("dc.own.other");
    const lDone = B.newLabel("dc.own.done");
    B.condBr(capsule, lCapsule, lOther);
    B.startBlock(lCapsule);
    // scr_dyn.h pins both offsets: the referent at 16, its type key three
    // pointers after it.
    const keyAt = B.tmp();
    const key = B.tmp();
    const own = B.tmp();
    B.line(
      `${keyAt} = getelementptr inbounds i8, ptr ${d}, i64 ${16 + 3 * (this.S === "i64" ? 8 : 4)} ; ->typed_ref.type_key`,
    );
    B.line(`${key} = load ptr, ptr ${keyAt}`);
    B.line(`${own} = icmp eq ptr ${key}, ${host.cstr(typeKey(t))}`);
    B.condBr(own, lOwn, lOther);
    B.startBlock(lOwn);
    const refAt = B.tmp();
    const ref = B.tmp();
    const held = B.tmp();
    B.line(`${refAt} = getelementptr inbounds i8, ptr ${d}, i64 16 ; ->typed_ref.ptr`);
    B.line(`${ref} = load ptr, ptr ${refAt}`);
    B.line(`${held} = call ptr ${vAdapters(host, t).retain}(ptr ${ref})`);
    B.br(lDone);
    B.startBlock(lOther);
    const checked = B.tmp();
    B.line(`${checked} = call ptr @${helper}(ptr ${d}, ptr ${path})`);
    B.br(lDone);
    B.startBlock(lDone);
    const converted = B.tmp();
    B.line(`${converted} = phi ptr [ ${held}, %${lOwn} ], [ ${checked}, %${lOther} ]`);
    return converted;
  }

  /** dynCheckHelper for a typed slot's conversion that keeps one object
   * (dynCheck.shared): the same signature and the same result, and a plain
   * object or array that converted becomes a live capsule of the value
   * built from it (scr_dyn_adopt_whole), so the dynamic value and the
   * typed one stay one object. The runtime adopts all of the value or none
   * of it: where a node cannot be adopted, the conversion stays the copy and
   * the source is left as it was. The adoption lives here, out of line: a call
   * site is the unflagged site's text with this callee, `<plain>_adopt`
   * (`<plain>_adopt_held` for a borrowed source).
   *
   * Only a plain object or array has nodes to adopt (the kinds
   * scr_dyn_adoptable names): every other value goes to the plain helper in
   * a tail call. A failed check leaves its error pending and adopts nothing.
   * A `borrowed` source is held for the adoption: the binding it was read
   * from is a holder its count does not show, and the lenient walk adopts a
   * node only when something else holds it.
   *
   * The plain helper itself where the program does not link the adoption
   * unit (a library), the type has no live capsule, or the adoption could
   * reach a record without fields, which would lose its source's properties
   * (adoptsAtTypedSlot). */
  dynCheckAdoptingHelper(
    t: IrType,
    preserveRefs: boolean,
    borrowed: boolean,
    keyIdentity = false,
  ): string {
    const plain = this.dynCheckHelper(t, preserveRefs);
    const host = this.host;
    const adopts = adoptsAtTypedSlot(
      t,
      (id) => host.recordsById.get(id),
      (id) => host.unionsById.get(id),
    );
    // A library build does not link the adoption unit, and a target with no
    // live capsule cannot adopt: the conversion would store a copy. A
    // collection key cannot take that copy (no other name would share it),
    // so it refuses at run time instead; every other conversion keeps the
    // copy as before.
    if (host.declAdopt?.() !== true || !adopts)
      return keyIdentity ? this.dynKeyRefusedHelper(plain) : plain;
    // Named after the plain helper, one name per (plain helper, borrowed):
    // the variant takes no number of the `sc_dc_<n>` sequence, so a program
    // that adopts differs from the same program without the flag only in
    // its flagged sites and the helpers added for them.
    const name = `${plain}_adopt${borrowed ? "_held" : ""}${keyIdentity ? "_key" : ""}`;
    if (this.dynAdopters.has(name)) return name;
    this.dynAdopters.add(name);
    host.journalAllocated?.(name, "dyn.dynCheckAdoptingHelper", [
      t,
      preserveRefs,
      borrowed,
      keyIdentity,
    ]);
    // A key's adoption is strict: the runtime refuses a source it cannot
    // make one object with the built key instead of leaving the copy.
    host.declare(
      keyIdentity
        ? `declare void @scr_dyn_adopt_key(ptr, ptr)`
        : `declare void @scr_dyn_adopt_whole(ptr, ptr)`,
    );
    host.declare(`declare void @scr_dyn_release(ptr)`);
    host.declare(`declare zeroext i1 @scr_exc_pending()`);
    const B = new BlockBuilder();
    const kind = this.kindOf(B, "%d");
    const isArr = B.tmp();
    const isObj = B.tmp();
    const plainData = B.tmp();
    B.line(`${isArr} = icmp eq i32 ${kind}, ${DYN_KIND.ARR}`);
    B.line(`${isObj} = icmp eq i32 ${kind}, ${DYN_KIND.OBJ}`);
    B.line(`${plainData} = or i1 ${isArr}, ${isObj}`);
    const lData = B.newLabel("dca.data");
    const lOther = B.newLabel("dca.other");
    const lAdopt = B.newLabel("dca.adopt");
    const lDone = B.newLabel("dca.done");
    B.condBr(plainData, lData, lOther);
    B.startBlock(lOther);
    if (keyIdentity) {
      // A capsule or other non-plain source is not adopted by the walk
      // below: the plain conversion answers its own object where it can
      // (the capsule fast path, a view), and a copy otherwise. The key
      // check names the copy instead of storing it.
      const got = B.tmp();
      B.line(`${got} = call ptr @${plain}(ptr %d, ptr %path)`);
      host.declare(`declare void @scr_dyn_key_check(ptr, ptr)`);
      B.line(`call void @scr_dyn_key_check(ptr %d, ptr ${got})`);
      B.terminate(`ret ptr ${got}`);
    } else {
      const passed = B.tmp();
      B.line(`${passed} = tail call ptr @${plain}(ptr %d, ptr %path)`);
      B.terminate(`ret ptr ${passed}`);
    }
    B.startBlock(lData);
    const built = B.tmp();
    B.line(`${built} = call ptr @${plain}(ptr %d, ptr %path)`);
    const failed = B.tmp();
    B.line(`${failed} = call zeroext i1 @scr_exc_pending()`);
    B.condBr(failed, lDone, lAdopt);
    B.startBlock(lAdopt);
    const capsule = this.liveToDyn(B, t, built);
    if (capsule !== null) {
      const held = borrowed ? this.retainDyn(B, "%d") : null;
      B.line(
        `call void @${keyIdentity ? "scr_dyn_adopt_key" : "scr_dyn_adopt_whole"}(ptr %d, ptr ${capsule})`,
      );
      if (held !== null) B.line(`call void @scr_dyn_release(ptr ${held})`);
      B.line(`call void @scr_dyn_release(ptr ${capsule})`);
    }
    B.br(lDone);
    B.startBlock(lDone);
    B.terminate(`ret ptr ${built}`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %path) noinline ${FN_ATTRS} {`,
      B.render(),
      `}`,
      ``,
    );
    host.journalBuilt?.();
    return name;
  }

  /** The conversion of a collection key whose source cannot be adopted: it
   * throws the named refusal and answers NULL instead of storing a copy no
   * other name shares. Emitted for a library build (no adoption unit) and
   * for a target with no live capsule. */
  private dynKeyRefusedHelper(plain: string): string {
    const name = `${plain}_key_refused`;
    if (this.dynAdopters.has(name)) return name;
    this.dynAdopters.add(name);
    const host = this.host;
    const message =
      "a dynamic collection key whose value cannot be adopted as the key type is not supported yet";
    host.declare(`declare void @scr_throw_error_msg_code(i32, ptr, ${host.sizeType}, ptr)`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %path) ${FN_ATTRS} {`,
      `entry:`,
      `  call void @scr_throw_error_msg_code(i32 0, ptr ${host.cstr(message)}, ${host.sizeType} ${Buffer.byteLength(message, "utf8")}, ptr ${host.cstr("SC2020")})`,
      `  ret ptr null`,
      `}`,
      ``,
    );
    return name;
  }

  dynCheckHelper(t: IrType, preserveRefs = false, soleOwner = false): string {
    // A `(T | undefined)[]` stored as T elements also takes undefined ones.
    const key = checkedConversionKey(t);
    // A conversion for a sole owner (an entry of a collection that takes its
    // typed layout in place) differs only where a plain object or array is
    // copied member by member (soleOwnerGuard).
    const sole = soleOwner && (t.kind === "record" || t.kind === "array" || t.kind === "union");
    const builderKey = sole ? `sole:${key}` : preserveRefs ? `identity:${key}` : key;
    const existing = this.dynBuilders.get(builderKey);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dc_", builderKey);
    this.dynBuilders.set(builderKey, name);
    this.host.journalAllocated?.(
      name,
      "dyn.dynCheckHelper",
      sole ? [t, preserveRefs, true] : [t, preserveRefs],
    );
    const recursive = this.isRecursiveShape(t);
    const memo = !recursive && this.holdsRecursiveShape(t) && this.valTy(t) === "ptr";
    const host = this.host;
    const retTy = this.valTy(t);
    const dummy =
      retTy === "double" ? `double ${f64Lit(0)}` : retTy === "i1" ? "i1 false" : "ptr null";
    host.declare(`declare void @scr_dyn_check_fail(ptr, ptr, ptr)`);
    const want = host.cstr(dynDesc(t, this.host.recordsById, this.host.unionsById));
    const B = new BlockBuilder();
    if (t.kind === "classval") {
      host.declare(`declare ptr @scr_dyn_class_check(ptr, ptr, ptr)`);
      // A subclass's class value checks into the base class's slot when
      // construction through the slot can call its thunk with the base
      // constructor's arguments; any other subclass fails the check.
      const subclasses = host.classValueSubtypes(t.className);
      const subKeyOf = (className: string) => host.cstr(typeKey({ kind: "classval", className }));
      if (subclasses.length >= 8) {
        // An indexed table rather than one exact key test per subclass: the
        // class value's key selects a slot with the same fold the generated
        // class tables use, and the slot's classes keep their exact key
        // tests, so a slot shared by two keys, and a value that is no
        // compiled class, reach the base check exactly as the chain did.
        host.declare(`declare zeroext i1 @scr_dyn_class_is(ptr, ptr)`);
        host.declare(`declare i32 @scr_dyn_class_value_slot(ptr, i32)`);
        const keys = subclasses.map(subKeyOf);
        const slotBits = classValueSlotBits(subclasses.length + 1);
        const bySlot = new Map<number, number[]>();
        for (let i = 0; i < subclasses.length; i++) {
          const slot = classValueSlot(
            typeKey({ kind: "classval", className: subclasses[i]! }),
            slotBits,
          );
          const ofSlot = bySlot.get(slot);
          if (ofSlot === undefined) bySlot.set(slot, [i]);
          else ofSlot.push(i);
        }
        const hashed = B.tmp();
        B.line(`${hashed} = call i32 @scr_dyn_class_value_slot(ptr %d, i32 ${slotBits})`);
        const base = B.newLabel("cv.base");
        const cases = [...bySlot.keys()].sort((left, right) => left - right);
        const entries = cases.map((slot) => `i32 ${slot}, label %${B.newLabel("cv.c")}`);
        const caseLabels = entries.map((entry) => entry.slice(entry.indexOf("label %") + 7));
        B.line(`switch i32 ${hashed}, label %${base} [ ${entries.join(" ")} ]`);
        cases.forEach((slot, at) => {
          const ofSlot = bySlot.get(slot)!;
          // Every key of a slot keeps its exact test, in the chain's order;
          // the last one falls through to the base check.
          const tests = ofSlot.map((_, k) => (k === 0 ? caseLabels[at]! : B.newLabel("cv.n")));
          ofSlot.forEach((i, k) => {
            B.startBlock(tests[k]!);
            const matched = B.tmp();
            B.line(`${matched} = call zeroext i1 @scr_dyn_class_is(ptr %d, ptr ${keys[i]})`);
            const yes = B.newLabel("cv.yes");
            B.condBr(matched, yes, k + 1 < ofSlot.length ? tests[k + 1]! : base);
            B.startBlock(yes);
            const sub = B.tmp();
            B.line(`${sub} = call ptr @scr_dyn_class_check(ptr %d, ptr ${keys[i]}, ptr %path)`);
            B.line(`ret ptr ${sub}`);
          });
        });
        B.startBlock(base);
      } else if (subclasses.length > 0) {
        host.declare(`declare zeroext i1 @scr_dyn_class_is(ptr, ptr)`);
        for (const className of subclasses) {
          const subKey = subKeyOf(className);
          const matched = B.tmp();
          B.line(`${matched} = call zeroext i1 @scr_dyn_class_is(ptr %d, ptr ${subKey})`);
          const yes = B.newLabel("sub.yes");
          const no = B.newLabel("sub.no");
          B.condBr(matched, yes, no);
          B.startBlock(yes);
          const sub = B.tmp();
          B.line(`${sub} = call ptr @scr_dyn_class_check(ptr %d, ptr ${subKey}, ptr %path)`);
          B.terminate(`ret ptr ${sub}`);
          B.startBlock(no);
        }
      }
      const checked = B.tmp();
      B.line(
        `${checked} = call ptr @scr_dyn_class_check(ptr %d, ptr ${host.cstr(key)}, ptr %path)`,
      );
      B.terminate(`ret ptr ${checked}`);
      this.defs.push(
        `define internal ptr @${name}(ptr %d, ptr %path) ${FN_ATTRS} {`,
        B.render(),
        `}`,
        ``,
      );
      this.host.journalBuilt?.();
      return name;
    }
    const codec = textCodecRecordClass(t, (id) => host.recordsById.get(id));
    if (codec !== null) {
      // The record the codec's handle box holds (+1), or the path TypeError.
      const checked = B.tmp();
      if (codec === "StringDecoder") {
        host.declare(`declare ptr @scr_string_decoder_from_dyn(ptr, ptr, ptr)`);
        B.line(
          `${checked} = call ptr @scr_string_decoder_from_dyn(ptr %d, ptr %path, ptr ${want})`,
        );
      } else {
        host.declare(`declare ptr @scr_text_codec_from_dyn(ptr, i1 zeroext, ptr, ptr)`);
        B.line(
          `${checked} = call ptr @scr_text_codec_from_dyn(ptr %d, i1 ${codec === "TextDecoder"}, ptr %path, ptr ${want})`,
        );
      }
      B.terminate(`ret ptr ${checked}`);
      this.defs.push(
        `define internal ptr @${name}(ptr %d, ptr %path) ${FN_ATTRS} {`,
        B.render(),
        `}`,
        ``,
      );
      this.host.journalBuilt?.();
      return name;
    }
    if (isRefCounted(t) && t.kind !== "dyn") {
      host.declare(`declare ptr @scr_dyn_typed_ref_unbox(ptr)`);
      if (t.kind === "object" && t.className === "%Error") {
        host.declare(`declare ptr @scr_errdyn_err_of(ptr)`);
        const error = B.tmp(),
          found = B.tmp();
        B.line(`${error} = call ptr @scr_errdyn_err_of(ptr %d)`);
        B.line(`${found} = icmp ne ptr ${error}, null`);
        const yes = B.newLabel("dc.error"),
          next = B.newLabel("dc.noterror");
        B.condBr(found, yes, next);
        B.startBlock(yes);
        B.terminate(`ret ptr ${error}`);
        B.startBlock(next);
      }
      if (isDynTypedRefType(t)) this.exactClassCapsule(B, t);
      const matched = this.typedRefMatches(B, t);
      const holders = this.capsuleHolders(t);
      const lRef = B.newLabel("dc.tr");
      const lNext = B.newLabel("dc.nt");
      B.condBr(matched, lRef, lNext);
      B.startBlock(lRef);
      const ref = B.tmp();
      B.line(`${ref} = call ptr @scr_dyn_typed_ref_unbox(ptr %d)`);
      B.terminate(`ret ptr ${ref}`);
      B.startBlock(lNext);
      if (t.kind === "record" && host.recordViews?.targets.has(t.shapeId) === true) {
        // A capsule of a record with all of this type's fields converts
        // to a view of that record: both names keep one object
        // (record-views.ts, decision D3).
        const view = this.recordViewCall(B, t.shapeId);
        const viewed = B.tmp();
        B.line(`${viewed} = icmp ne ptr ${view}, null`);
        const lView = B.newLabel("dc.view");
        const lOther = B.newLabel("dc.noview");
        B.condBr(viewed, lView, lOther);
        B.startBlock(lView);
        B.terminate(`ret ptr ${view}`);
        B.startBlock(lOther);
      }
      // A constructor-function stream (scr_dyn_builtin_stream.c) carries
      // its runtime stream.
      const streamKind = t.kind === "object" ? builtinStreamKind(t.className) : null;
      if (streamKind !== null && this.host.usesDynBuiltinStream?.() === true) {
        host.declare(`declare ptr @scr_dyn_builtin_stream_check(ptr, double)`);
        const own = B.tmp(),
          hit = B.tmp();
        B.line(
          `${own} = call ptr @scr_dyn_builtin_stream_check(ptr %d, double ${f64Lit(streamKind)})`,
        );
        B.line(`${hit} = icmp ne ptr ${own}, null`);
        const lOwn = B.newLabel("dc.ctor"),
          lNotOwn = B.newLabel("dc.notctor");
        B.condBr(hit, lOwn, lNotOwn);
        B.startBlock(lOwn);
        B.terminate(`ret ptr ${own}`);
        B.startBlock(lNotOwn);
      }
      if (t.kind !== "union" && preserveRefs) {
        const kind = this.kindOf(B, "%d");
        const capsule = B.tmp();
        B.line(`${capsule} = icmp eq i32 ${kind}, ${DYN_KIND.TYPED_REF}`);
        const reject = B.newLabel("dc.identity.reject");
        const plain = B.newLabel("dc.identity.plain");
        B.condBr(capsule, reject, plain);
        B.startBlock(reject);
        if (t.kind === "object" && holders.length > 0) {
          // An ancestor's capsule that holds an instance of the class is
          // that instance: unboxed like the class's own capsule.
          const other = B.newLabel("dc.identity.other");
          this.heldInstanceBranch(B, t.className, holders, lRef, other);
          B.startBlock(other);
        }
        B.line(
          `call void @scr_dyn_check_fail(ptr %path, ptr ${host.cstr("reference with its original layout")}, ptr %d)`,
        );
        B.terminate(`ret ${dummy}`);
        B.startBlock(plain);
      } else if (t.kind !== "union") {
        const view = this.viewFn(recursive || memo);
        host.declare(`declare ptr @scr_dyn_typed_ref_cached_cast(ptr, ptr, ${host.sizeType})`);
        host.declare(
          `declare void @scr_dyn_typed_ref_cache_cast(ptr, ptr, ${host.sizeType}, ptr, ptr, ptr, i1)`,
        );
        host.declare(`declare void @scr_dyn_release_v(ptr)`);
        const rc = vAdapters(host, t);
        const kind = this.kindOf(B, "%d");
        const capsule = B.tmp();
        B.line(`${capsule} = icmp eq i32 ${kind}, ${DYN_KIND.TYPED_REF}`);
        const lCapsule = B.newLabel("dc.tr.cap");
        const lPlain = B.newLabel("dc.tr.plain");
        B.condBr(capsule, lCapsule, lPlain);
        B.startBlock(lCapsule);
        if (t.kind === "object" && holders.length > 0) {
          // An ancestor's capsule that holds an instance of the class is
          // that instance: unboxed like the class's own capsule.
          const other = B.newLabel("dc.tr.other");
          this.heldInstanceBranch(B, t.className, holders, lRef, other);
          B.startBlock(other);
        }
        const cached = B.tmp();
        B.line(
          `${cached} = call ptr @scr_dyn_typed_ref_cached_cast(ptr %d, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")})`,
        );
        const hasCached = B.tmp();
        B.line(`${hasCached} = icmp ne ptr ${cached}, null`);
        if (recursive) {
          // A cached record keeps its identity: the refresh below rewrites
          // it in place. Later visits of this capsule in the session answer
          // it, instead of refreshing it while this visit rebuilds it.
          host.declare(`declare void @scr_dyn_build_note(ptr, ptr, ptr)`);
          B.line(`call void @scr_dyn_build_note(ptr %d, ptr @${name}, ptr ${cached})`);
        }
        if (t.kind !== "record" && t.kind !== "array") {
          const lCached = B.newLabel("dc.tr.hit");
          const lMaterialize = B.newLabel("dc.tr.mat");
          B.condBr(hasCached, lCached, lMaterialize);
          B.startBlock(lCached);
          B.terminate(`ret ptr ${cached}`);
          B.startBlock(lMaterialize);
        }
        const materialized = B.tmp();
        const checked = B.tmp();
        B.line(`${materialized} = call ptr @${view}(ptr %d)`);
        B.line(`${checked} = call ${retTy} @${name}(ptr ${materialized}, ptr %path)`);
        B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
        const ok = B.tmp();
        B.line(`${ok} = icmp ne ptr ${checked}, null`);
        if (t.kind === "record" || t.kind === "array") {
          const shape = t.kind === "record" ? host.recordsById.get(t.shapeId) : undefined;
          if (t.kind === "record" && !shape) {
            throw new InternalCompilerError(
              `llvm emitter bug: cached typed-ref cast of unknown shape ${t.shapeId}`,
            );
          }
          const lOk = B.newLabel("dc.tr.ok");
          const lBad = B.newLabel("dc.tr.bad");
          B.condBr(ok, lOk, lBad);
          B.startBlock(lBad);
          const lBadDrop = B.newLabel("dc.tr.bad.drop");
          const lBadRet = B.newLabel("dc.tr.bad.ret");
          B.condBr(hasCached, lBadDrop, lBadRet);
          B.startBlock(lBadDrop);
          B.line(`call void ${releaseSym(host, t)}(ptr ${cached})`);
          B.br(lBadRet);
          B.startBlock(lBadRet);
          B.terminate(`ret ptr null`);
          B.startBlock(lOk);
          const lRefresh = B.newLabel("dc.tr.refresh");
          const lCache = B.newLabel("dc.tr.put");
          B.condBr(hasCached, lRefresh, lCache);
          B.startBlock(lRefresh);
          if (t.kind !== "record") {
            // Inline slots live in each header's block; move them out
            // before the storage pointers change hands.
            host.declare("declare void @scr_arr_outline(ptr)");
            B.line(`call void @scr_arr_outline(ptr ${cached})`);
            B.line(`call void @scr_arr_outline(ptr ${checked})`);
          }
          const base = t.kind === "record" ? host.nullableUnions.fieldBase(t.shapeId) : 1;
          const members =
            t.kind === "record"
              ? [
                  ...shape!.fields.map((field, index) => ({
                    index: index + base,
                    type: llFieldType(field.type, host.inlineUnions.record(field.type)),
                    name: field.name,
                  })),
                  ...(shape!.indexValue
                    ? [
                        {
                          index: shape!.fields.length + base,
                          type: "ptr" as const,
                          name: "[key: string] overflow",
                        },
                      ]
                    : []),
                ]
              : [
                  // The dense states follow the data slots: they move with data and capacity.
                  { index: SCR_ARR_FIELD.len, type: "i32", name: "length" },
                  { index: SCR_ARR_FIELD.cap, type: "i32", name: "capacity" },
                  { index: SCR_ARR_FIELD.data, type: "ptr" as const, name: "data" },
                  { index: SCR_ARR_FIELD.filled, type: "i32" as const, name: "filled" },
                ];
          members.forEach((member) => {
            const cachedPtr = B.tmp();
            const checkedPtr = B.tmp();
            const oldValue = B.tmp();
            const newValue = B.tmp();
            const struct = t.kind === "record" ? `%${mangleRecordStruct(t.shapeId)}` : "%ScrArr";
            B.line(
              `${cachedPtr} = getelementptr inbounds ${struct}, ptr ${cached}, i64 0, i32 ${member.index}`,
            );
            B.line(
              `${checkedPtr} = getelementptr inbounds ${struct}, ptr ${checked}, i64 0, i32 ${member.index}`,
            );
            B.line(
              `${oldValue} = load ${member.type}, ptr ${cachedPtr} ; ${llvmCommentText(member.name)}`,
            );
            B.line(`${newValue} = load ${member.type}, ptr ${checkedPtr}`);
            B.line(`store ${member.type} ${newValue}, ptr ${cachedPtr}`);
            B.line(`store ${member.type} ${oldValue}, ptr ${checkedPtr}`);
          });
          if (t.kind !== "record") {
            // Whether the dense slots carry states (SCR_ARR_STATES in
            // `spare`) moves with them; the rest of `spare` stays.
            const cachedSpare = B.tmp(),
              checkedSpare = B.tmp();
            const sparePtr = (array: string): string => {
              const ptr = B.tmp();
              B.line(
                `${ptr} = getelementptr inbounds %ScrArr, ptr ${array}, i64 0, i32 ${SCR_ARR_FIELD.spare}`,
              );
              return ptr;
            };
            const cachedSparePtr = sparePtr(cached),
              checkedSparePtr = sparePtr(checked);
            B.line(`${cachedSpare} = load i16, ptr ${cachedSparePtr}`);
            B.line(`${checkedSpare} = load i16, ptr ${checkedSparePtr}`);
            const exchange = (own: string, other: string, ptr: string): void => {
              const kept = B.tmp(),
                moved = B.tmp(),
                next = B.tmp();
              B.line(`${kept} = and i16 ${own}, ${~SCR_ARR_STATES}`);
              B.line(`${moved} = and i16 ${other}, ${SCR_ARR_STATES}`);
              B.line(`${next} = or i16 ${kept}, ${moved}`);
              B.line(`store i16 ${next}, ptr ${ptr}`);
            };
            exchange(cachedSpare, checkedSpare, cachedSparePtr);
            exchange(checkedSpare, cachedSpare, checkedSparePtr);
            // Sparse slots and numeric properties live out of line; each
            // array keeps its own match metadata.
            host.declare("declare void @scr_arr_swap_indexed_ext(ptr, ptr)");
            B.line(`call void @scr_arr_swap_indexed_ext(ptr ${cached}, ptr ${checked})`);
          }
          if (recursive) {
            // The memo recorded the record built for the view: later visits
            // in the session answer the cached record that now holds it.
            host.declare(`declare void @scr_dyn_build_rekey(ptr, ptr, ptr)`);
            B.line(
              `call void @scr_dyn_build_rekey(ptr ${materialized}, ptr @${name}, ptr ${cached})`,
            );
          }
          B.line(`call void ${releaseSym(host, t)}(ptr ${checked})`);
          B.terminate(`ret ptr ${cached}`);
          B.startBlock(lCache);
          B.line(
            `call void @scr_dyn_typed_ref_cache_cast(ptr %d, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr ${checked}, ptr ${rc.retain}, ptr ${rc.release}, i1 ${traceAdapter(host, t) !== null ? "true" : "false"})`,
          );
          B.terminate(`ret ptr ${checked}`);
        } else {
          const lCache = B.newLabel("dc.tr.put");
          const lReturn = B.newLabel("dc.tr.ret");
          B.condBr(ok, lCache, lReturn);
          B.startBlock(lCache);
          B.line(
            `call void @scr_dyn_typed_ref_cache_cast(ptr %d, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr ${checked}, ptr ${rc.retain}, ptr ${rc.release}, i1 ${traceAdapter(host, t) !== null ? "true" : "false"})`,
          );
          B.br(lReturn);
          B.startBlock(lReturn);
          B.terminate(`ret ptr ${checked}`);
        }
        B.startBlock(lPlain);
      }
    }
    /** kind test with the standard fail path (got = the checked value). */
    const requireKind = (k: number, hint: string, d = "%d"): void => {
      const kd = this.kindOf(B, d);
      const ok = B.tmp();
      B.line(`${ok} = icmp eq i32 ${kd}, ${k}`);
      const lo = B.newLabel(`${hint}.k`);
      const lf = B.newLabel(`${hint}.f`);
      B.condBr(ok, lo, lf);
      B.startBlock(lf);
      B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr ${d})`);
      B.terminate(`ret ${dummy}`);
      B.startBlock(lo);
    };
    switch (t.kind) {
      case "date": {
        host.declare(`declare ptr @scr_dyn_native_date_check(ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_date_check(ptr %d, ptr %path)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "url":
      case "searchParams": {
        const native = t.kind === "url" ? "url" : "search_params";
        host.declare(`declare ptr @scr_dyn_native_${native}_check(ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_${native}_check(ptr %d, ptr %path)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "regex": {
        host.declare(`declare ptr @scr_dyn_native_regex_check(ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_regex_check(ptr %d, ptr %path)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "map":
      case "set": {
        const typed =
          t.kind === "map" ? t.key.kind !== "dyn" || t.value.kind !== "dyn" : t.elem.kind !== "dyn";
        const construct = typed ? (host.checkedCollectionNew?.(t) ?? null) : null;
        if (construct !== null) {
          this.checkTypedCollection(B, t, construct);
          break;
        }
        host.declare(`declare ptr @scr_dyn_native_collection_check(ptr, i32, ptr, ptr)`);
        const r = B.tmp();
        B.line(
          `${r} = call ptr @scr_dyn_native_collection_check(ptr %d, i32 ${t.kind === "map" ? 1 : 0}, ptr ${typed ? host.cstr(typeKey(t)) : "null"}, ptr %path)`,
        );
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bigint": {
        requireKind(DYN_KIND.BIGINT, "dc");
        host.declare(`declare ptr @scr_bigint_retain(ptr)`);
        const v = this.payloadOf(B, "%d", "ptr");
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_bigint_retain(ptr ${v})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "symbol": {
        requireKind(DYN_KIND.SYMBOL, "dc");
        host.declare(`declare ptr @scr_sym_retain(ptr)`);
        const v = this.payloadOf(B, "%d", "ptr");
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_sym_retain(ptr ${v})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "f64": {
        requireKind(DYN_KIND.NUM, "dc");
        const v = this.payloadOf(B, "%d", "double");
        B.terminate(`ret double ${v}`);
        break;
      }
      case "bool": {
        requireKind(DYN_KIND.BOOL, "dc");
        const v = this.boolOf(B, "%d");
        B.terminate(`ret i1 ${v}`);
        break;
      }
      case "string": {
        requireKind(DYN_KIND.STR, "dc");
        host.declare(`declare ptr @scr_str_retain_v(ptr)`);
        const s = this.payloadOf(B, "%d", "ptr");
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_str_retain_v(ptr ${s})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "dyn": {
        // Preserve the capsule at an unknown boundary. Generic dyn
        // operations materialize its one cached detached view, while
        // strict equality keeps repeated stream references identical.
        const retained = this.retainDyn(B, "%d");
        B.terminate(`ret ptr ${retained}`);
        break;
      }
      case "jsval": {
        // A jsval slot (ir/jsval-fields.ts) keeps the cell under the cell
        // tag: scr_js_from_dyn consumes the retained cell.
        const retained = this.retainDyn(B, "%d");
        host.declare(`declare ptr @scr_js_from_dyn(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_js_from_dyn(ptr ${retained})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "procStream": {
        host.declare(`declare double @scr_dyn_process_stdio_fd(ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call double @scr_dyn_process_stdio_fd(ptr %d, ptr %path)`);
        B.terminate(`ret double ${r}`);
        break;
      }
      case "bytes": {
        host.declare(`declare zeroext i1 @scr_dyn_bytes_is(ptr, i32)`);
        const matched = B.tmp();
        B.line(
          `${matched} = call zeroext i1 @scr_dyn_bytes_is(ptr %d, i32 ${BYTES_ELEM_NUM[t.elem]})`,
        );
        const yes = B.newLabel("dc.bytes");
        const no = B.newLabel("dc.bytes.fail");
        B.condBr(matched, yes, no);
        B.startBlock(no);
        B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
        B.terminate(`ret ptr null`);
        B.startBlock(yes);
        host.declare(`declare ptr @scr_dyn_bytes_unbox(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_bytes_unbox(ptr %d)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "generator":
        B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
        B.terminate(`ret ptr null`);
        break;
      case "promise": {
        requireKind(DYN_KIND.PROMISE, "dc");
        host.declare(`declare ptr @scr_promise_retain(ptr)`);
        const promise = this.payloadOf(B, "%d", "ptr"),
          retained = B.tmp();
        if (t.inner.kind !== "dyn") {
          host.declare(`declare ptr @scr_promise_new()`);
          host.declare(`declare void @scr_promise_race_add(ptr, ptr, ptr)`);
          B.line(`${retained} = call ptr @scr_promise_new()`);
          host.declare(`declare void @scr_promise_share_identity(ptr, ptr)`);
          B.line(`call void @scr_promise_share_identity(ptr ${retained}, ptr ${promise})`);
          B.line(
            `call void @scr_promise_race_add(ptr ${retained}, ptr ${promise}, ptr @${host.dynPromiseAdapter(t.inner)})`,
          );
          B.terminate(`ret ptr ${retained}`);
          break;
        }
        B.line(`${retained} = call ptr @scr_promise_retain(ptr ${promise})`);
        B.terminate(`ret ptr ${retained}`);
        break;
      }
      case "object": {
        // The %Error extraction (an instanceof-Error narrow on unknown):
        // validate the checked-dynamic tree's error encoding — the reserved "%error" marker
        // caughtToDyn builds — and extract through the runtime's IDENTITY
        // CACHE (scr_error_from_dyn): a dyn error that came from a runtime
        // ScrError answers that very instance, so out-and-back crossings
        // compare reference-equal (the tracing suite's shape); alien
        // %error objects rebuild once and cache the pair. The C walker's
        // arm exactly.
        if (t.className !== "%Error") {
          // Exact class capsules returned before this switch. A plain dyn
          // object cannot acquire a class brand structurally.
          B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
          B.terminate(`ret ptr null`);
          break;
        }
        const kd = this.kindOf(B, "%d");
        const isObj = B.tmp();
        B.line(`${isObj} = icmp eq i32 ${kd}, ${DYN_KIND.OBJ}`);
        const lObj = B.newLabel("dce.o");
        const lFail = B.newLabel("dce.f");
        B.condBr(isObj, lObj, lFail);
        B.startBlock(lObj);
        const marker = this.objGetLit(B, "%d", "%error");
        const hasMarker = B.tmp();
        B.line(`${hasMarker} = icmp ne ptr ${marker}, null`);
        const lGo = B.newLabel("dce.g");
        B.condBr(hasMarker, lGo, lFail);
        B.startBlock(lFail);
        B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
        B.terminate(`ret ptr null`);
        B.startBlock(lGo);
        host.declare(`declare ptr @scr_error_from_dyn(ptr)`);
        const e = B.tmp();
        B.line(`${e} = call ptr @scr_error_from_dyn(ptr %d)`);
        B.terminate(`ret ptr ${e}`);
        break;
      }
      case "record": {
        const shape = host.recordsById.get(t.shapeId);
        if (!shape)
          throw new InternalCompilerError(
            `llvm emitter bug: dynCheck of unknown shape ${t.shapeId}`,
          );
        const struct = mangleRecordStruct(t.shapeId);
        const base = host.nullableUnions.fieldBase(t.shapeId);
        const fieldIndex = new Map(shape.fields.map((f, i) => [f.name, i + base]));
        const releaseR = (): void => {
          B.line(`call void ${releaseSym(host, t)}(ptr %r0)`);
        };
        // One shared path node, restored per use (lives only during the
        // nested call).
        const pathSlot = "%dcp";
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const setPath = (keyText: string | null, index: string): void => {
          const pp = B.tmp();
          const kp = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr %path, ptr ${pp}`);
          B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr ${keyText === null ? "null" : host.cstr(keyText)}, ptr ${kp}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store ${host.sizeType} ${index}, ptr ${ip}`);
        };
        const setPathKeyPtr = (keyPtr: string): void => {
          const pp = B.tmp();
          const kp = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr %path, ptr ${pp}`);
          B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr ${keyPtr}, ptr ${kp}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store ${host.sizeType} 0, ptr ${ip}`);
        };
        // An inline union field copies the checked box's bits; the caller
        // releases the box afterwards.
        const storeInto = (fieldName: string, ft: IrType, value: string): void => {
          const idx = fieldIndex.get(fieldName)!;
          const p = B.tmp();
          B.line(
            `${p} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${idx} ; .${llvmCommentText(fieldName)}`,
          );
          const fieldTy = llFieldType(ft, host.inlineUnions.record(ft));
          if (fieldTy === INLINE_UNION_FIELD) {
            const { tag, bits } = unionBoxBits(B, value, host.unionNoneRef());
            storeInlineUnion(B, p, tag, bits);
          } else if (fieldTy === "i8") {
            const z = B.tmp();
            B.line(`${z} = zext i1 ${value} to i8`);
            B.line(`store i8 ${z}, ptr ${p}`);
          } else {
            B.line(`store ${fieldTy} ${value}, ptr ${p}`);
          }
        };
        const releaseInline = (ft: IrType, value: string): void => {
          if (host.inlineUnions.record(ft))
            B.line(`call void ${releaseSym(host, ft)}(ptr ${value})`);
        };
        // Tuple targets: a JSON ARRAY of exactly the arity.
        if (shape.tuple) {
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const arityWant = host.cstr(`array of length ${byIndex.length}`);
          const { source, owned } = this.arraySource(B, () => B.terminate(`ret ptr null`));
          requireKind(DYN_KIND.ARR, "dct", source);
          const len = this.lenOf(B, source);
          const lenOk = B.tmp();
          B.line(`${lenOk} = icmp eq ${host.sizeType} ${len}, ${byIndex.length}`);
          const lGo = B.newLabel("dct.g");
          const lAr = B.newLabel("dct.a");
          B.condBr(lenOk, lGo, lAr);
          B.startBlock(lAr);
          B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${arityWant}, ptr ${source})`);
          this.releaseIslandSource(B, source, owned);
          B.terminate(`ret ptr null`);
          B.startBlock(lGo);
          B.line(`%r0 = call ptr @${mangleRecordNew(t.shapeId)}()`);
          if (recursive) this.recordBuilt(B, name, "%r0");
          const items = this.itemsOf(B, source);
          byIndex.forEach((f, i) => {
            setPath(null, `${i}`);
            const e = this.itemAt(B, items, `${i}`);
            if (sole)
              this.soleOwnerGuard(B, f.type, e, "1", pathSlot, "Map or Set", () => {
                releaseR();
                this.releaseIslandSource(B, source, owned);
              });
            const v = B.tmp();
            B.line(
              `${v} = call ${this.valTy(f.type)} @${this.dynCheckHelper(f.type, preserveRefs, sole)}(ptr ${e}, ptr ${pathSlot})`,
            );
            storeInto(f.name, f.type, v);
            releaseInline(f.type, v);
            this.pendingBail(
              B,
              "dct",
              () => {
                releaseR();
                this.releaseIslandSource(B, source, owned);
              },
              "ptr null",
            );
          });
          this.releaseIslandSource(B, source, owned);
          B.terminate(`ret ptr %r0`);
          break;
        }
        // An index-signature record captures every own key, so it reads the
        // whole object up front; the other records read each field. The
        // snapshot is the index's own-key view only: a declared field is an
        // ordinary property read, which also answers a member the object
        // inherits or defines as non-enumerable.
        let src = "%d";
        let srcOwned: string | null = null;
        let isHandle: string | null = null;
        if (shape.indexValue) {
          const picked = this.objectSource(
            B,
            () => B.terminate(`ret ptr null`),
            this.declaredFieldTable(t.shapeId, shape),
          );
          src = picked.source;
          srcOwned = picked.owned;
          requireKind(DYN_KIND.OBJ, "dcr", src);
        } else {
          const kind = this.kindOf(B, "%d"),
            object = B.tmp(),
            proxy = B.tmp(),
            handle = B.tmp(),
            readable = B.tmp(),
            withHandle = B.tmp();
          B.line(`${object} = icmp eq i32 ${kind}, ${DYN_KIND.OBJ}`);
          B.line(`${proxy} = icmp eq i32 ${kind}, ${DYN_KIND.PROXY}`);
          // A native handle is a JavaScript object whose members its getters
          // answer, so a record shape checks it like a plain object.
          B.line(`${handle} = icmp eq i32 ${kind}, ${DYN_KIND.HANDLE}`);
          isHandle = handle;
          B.line(`${readable} = or i1 ${object}, ${proxy}`);
          B.line(`${withHandle} = or i1 ${readable}, ${handle}`);
          let accepts = withHandle;
          if (this.islandReads()) {
            const island = this.isIslandValue(B);
            accepts = B.tmp();
            B.line(`${accepts} = or i1 ${withHandle}, ${island}`);
          }
          const ok = B.newLabel("dcr.object"),
            fail = B.newLabel("dcr.fail");
          B.condBr(accepts, ok, fail);
          B.startBlock(fail);
          B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
          B.terminate(`ret ptr null`);
          B.startBlock(ok);
        }
        if (shape.fields.length === 0 && !shape.indexValue) {
          const sourceAccessor = `${this.toDynHelper(t)}_source_access`;
          const rc = vAdapters(host, t);
          host.declare(`declare ptr @scr_dyn_obj_source_cast(ptr, ptr, ptr)`);
          const source = B.tmp();
          const found = B.tmp();
          const lSource = B.newLabel("dcr.source");
          const lCopy = B.newLabel("dcr.copy");
          B.line(
            `${source} = call ptr @scr_dyn_obj_source_cast(ptr %d, ptr @${sourceAccessor}, ptr ${rc.retain})`,
          );
          B.line(`${found} = icmp ne ptr ${source}, null`);
          B.condBr(found, lSource, lCopy);
          B.startBlock(lSource);
          B.terminate(`ret ptr ${source}`);
          B.startBlock(lCopy);
        }
        B.line(`%r0 = call ptr @${mangleRecordNew(t.shapeId)}()`);
        if (recursive) this.recordBuilt(B, name, "%r0");
        // The order index stays 0: the source's own order is kept below
        // when it differs from the table.
        for (const f of shape.fields) {
          if (f.name === KEY_ORDER_FIELD) continue;
          const { value: m, release } = this.memberRead(B, f.name, f.type);
          this.pendingBail(
            B,
            "dcr.read",
            () => {
              B.line(`call void @${release}(ptr ${m})`);
              releaseR();
              this.releaseIslandSource(B, src, srcOwned);
            },
            "ptr null",
          );
          setPath(f.name, "0");
          if (sole && this.entryKeepsReferences(f.type))
            this.soleOwnerGuard(
              B,
              f.type,
              m,
              this.memberOwners(B, f.name, m),
              pathSlot,
              "Map or Set",
              () => {
                B.line(`call void @${release}(ptr ${m})`);
                releaseR();
                this.releaseIslandSource(B, src, srcOwned);
              },
            );
          const value = this.checkRecordFieldValue(
            B,
            isHandle,
            m,
            f.type,
            pathSlot,
            preserveRefs,
            sole,
          );
          B.line(`call void @${release}(ptr ${m})`);
          storeInto(f.name, f.type, value);
          this.pendingBail(
            B,
            "dcr",
            () => {
              releaseInline(f.type, value);
              releaseR();
              this.releaseIslandSource(B, src, srcOwned);
            },
            "ptr null",
          );
          if (f.type.kind === "union") {
            const stored = this.presenceOf(B, src, f.name, f.type, value);
            if (stored !== value) storeInto(f.name, f.type, stored);
          } else if (f.optional === true && f.type.kind === "dyn") {
            // A missing key stores the ABSENT marker; a present undefined
            // keeps the dyn undefined the read produced.
            storeInto(f.name, f.type, this.dynPresenceOf(B, "%d", f.name, value));
          }
          releaseInline(f.type, value);
        }
        // A closed layout cannot store undeclared keys: a source object
        // that has them stays beside the record so its reflective
        // surfaces still observe them (scr_record_source_note).
        if (recordMayKeepSource(shape)) {
          this.keepsRecordSources = true;
          this.keptSourceShapes.add(t.shapeId);
          const names = this.recordNameTable(t.shapeId, shape);
          host.declare(
            `declare void @scr_record_source_note(ptr, ptr, ptr, ptr, ${host.sizeType})`,
          );
          B.line(
            `call void @scr_record_source_note(ptr %r0, ptr %d, ptr ${names.names}, ptr ${names.lens}, ${host.sizeType} ${shape.fields.length})`,
          );
        }
        // Index-signature shapes CAPTURE undeclared keys into the
        // overflow map.
        if (shape.indexValue) {
          const iv = shape.indexValue;
          host.declare(`declare i32 @memcmp(ptr, ptr, ${host.sizeType})`);
          host.declare(`declare ptr @scr_str_new(ptr, ${host.sizeType})`);
          host.declare(`declare void @scr_str_release(ptr)`);
          const ovfp = B.tmp();
          const ovf = B.tmp();
          B.line(
            `${ovfp} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${shape.fields.length + base}`,
          );
          B.line(`${ovf} = load ptr, ptr ${ovfp} ; overflow map`);
          // A null-prototype source keeps its null prototype: ScrDyn.null_proto
          // becomes SCR_MAP_NULL_PROTO on the record's overflow map.
          {
            const npp = B.tmp();
            const np = B.tmp();
            const flagsp = B.tmp();
            B.line(
              `${npp} = getelementptr inbounds i8, ptr ${src}, i64 ${this.abiOffset(13, 9)} ; ->null_proto`,
            );
            B.line(`${np} = load i8, ptr ${npp}`);
            B.line(
              `${flagsp} = getelementptr inbounds i8, ptr ${ovf}, i64 ${mapFlagsOffset(host.sizeType)}`,
            );
            B.line(`store i8 ${np}, ptr ${flagsp}`);
          }
          const n = this.lenOf(B, src);
          this.i64Loop(B, "dcv", n, (i, brNext) => {
            const ent = this.entryAt(B, src, i);
            for (const f of shape.fields) {
              const klen = Buffer.byteLength(f.name, "utf8");
              const lenEq = B.tmp();
              B.line(`${lenEq} = icmp eq ${host.sizeType} ${ent.keyLen}, ${klen}`);
              const lCmp = B.newLabel("dcv.kc");
              const lNo = B.newLabel("dcv.kn");
              B.condBr(lenEq, lCmp, lNo);
              B.startBlock(lCmp);
              const c = B.tmp();
              const same = B.tmp();
              B.line(
                `${c} = call i32 @memcmp(ptr ${ent.key}, ptr ${host.cstr(f.name)}, ${host.sizeType} ${klen}) ; ${llvmCommentText(f.name)}`,
              );
              B.line(`${same} = icmp eq i32 ${c}, 0`);
              const skip = B.newLabel("dcv.ks");
              const lNo2 = B.newLabel("dcv.kn");
              B.condBr(same, skip, lNo2);
              B.startBlock(skip);
              brNext();
              B.startBlock(lNo2);
              B.br(lNo);
              B.startBlock(lNo);
            }
            let ev: string;
            if (iv.kind === "dyn") {
              ev = this.retainDyn(B, ent.value);
            } else {
              setPathKeyPtr(ent.key);
              if (sole)
                this.soleOwnerGuard(B, iv, ent.value, "1", pathSlot, "Map or Set", () => {
                  releaseR();
                  this.releaseIslandSource(B, src, srcOwned);
                });
              ev = B.tmp();
              B.line(
                `${ev} = call ${this.valTy(iv)} @${this.dynCheckHelper(iv, preserveRefs, sole)}(ptr ${ent.value}, ptr ${pathSlot})`,
              );
              this.pendingBail(
                B,
                "dcv",
                () => {
                  releaseR();
                  this.releaseIslandSource(B, src, srcOwned);
                },
                "ptr null",
                iv,
                ev,
              );
            }
            const ek = B.tmp();
            B.line(`${ek} = call ptr @scr_str_new(ptr ${ent.key}, ${host.sizeType} ${ent.keyLen})`);
            if (iv.kind === "f64") {
              host.declare(`declare void @scr_map_set_str_f64(ptr, ptr, double)`);
              B.line(`call void @scr_map_set_str_f64(ptr ${ovf}, ptr ${ek}, double ${ev})`);
            } else if (iv.kind === "bool") {
              host.declare(`declare void @scr_map_set_str_bool(ptr, ptr, i1 zeroext)`);
              B.line(`call void @scr_map_set_str_bool(ptr ${ovf}, ptr ${ek}, i1 ${ev})`);
            } else {
              host.declare(`declare void @scr_map_set_str_ref(ptr, ptr, ptr)`);
              B.line(
                `call void @scr_map_set_str_ref(ptr ${ovf}, ptr ${ek}, ptr ${ev}) ; v moves in`,
              );
            }
            B.line(`call void @scr_str_release(ptr ${ek})`);
          });
        }
        // A record built from a frozen object is frozen too, as the object it
        // copies (frozen-records.ts makes such shapes freezable).
        if (shape.freezable) {
          host.declare(`declare zeroext i1 @scr_dyn_checked_record_frozen(ptr)`);
          host.declare(`declare void @scr_record_freeze(ptr)`);
          const frozen = B.tmp();
          const lFreeze = B.newLabel("dcr.freeze");
          const lDone = B.newLabel("dcr.frozen");
          B.line(`${frozen} = call i1 @scr_dyn_checked_record_frozen(ptr ${src})`);
          B.condBr(frozen, lFreeze, lDone);
          B.startBlock(lFreeze);
          B.line(`call void @scr_record_freeze(ptr %r0)`);
          B.br(lDone);
          B.startBlock(lDone);
        }
        this.releaseIslandSource(B, src, srcOwned);
        B.terminate(`ret ptr %r0`);
        break;
      }
      case "array": {
        const elem = t.elem;
        const c = this.dynCheckHelper(elem, preserveRefs, sole);
        const { source, owned } = this.arraySource(B, () => B.terminate(`ret ptr null`));
        requireKind(DYN_KIND.ARR, "dca", source);
        const n = this.lenOf(B, source);
        const a = B.tmp();
        B.line(`${a} = ${arrNewCall(host, elem, n)}`);
        if (recursive) this.recordBuilt(B, name, a);
        const items = this.itemsOf(B, source);
        const pathSlot = "%dcp";
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const acc = elemAccess(elem);
        const accTy = acc === "f64" ? "double" : acc === "bool" ? "i1" : "ptr";
        host.declare(
          `declare double @scr_arr_push_${acc}(ptr, ${acc === "bool" ? "i1 zeroext" : accTy})`,
        );
        this.i64Loop(B, "dca", n, (i) => {
          host.declare(`declare zeroext i1 @scr_dyn_arr_has_index(ptr, ${this.S})`);
          const present = B.tmp();
          B.line(
            `${present} = call zeroext i1 @scr_dyn_arr_has_index(ptr ${source}, ${this.S} ${i})`,
          );
          const valueLabel = B.newLabel("dca.present");
          const holeLabel = B.newLabel("dca.hole");
          const doneLabel = B.newLabel("dca.done");
          B.condBr(present, valueLabel, holeLabel);
          B.startBlock(holeLabel);
          host.declare(`declare void @scr_arr_set_len(ptr, double)`);
          const index = B.tmp();
          const length = B.tmp();
          B.line(`${index} = ${sizeToDouble(this.S)} ${this.S} ${i} to double`);
          B.line(`${length} = fadd double ${index}, 1.0`);
          B.line(`call void @scr_arr_set_len(ptr ${a}, double ${length})`);
          B.br(doneLabel);
          B.startBlock(valueLabel);
          const pp = B.tmp();
          const kp = B.tmp();
          const ip = B.tmp();
          B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
          B.line(`store ptr %path, ptr ${pp}`);
          B.line(`${kp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
          B.line(`store ptr null, ptr ${kp}`);
          B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
          B.line(`store ${host.sizeType} ${i}, ptr ${ip}`);
          const e = this.itemAt(B, items, i);
          if (t.optionalElements) {
            // An undefined element is a present undefined element.
            const undef = B.tmp();
            const storeUndefined = B.newLabel("dca.undef");
            const checkLabel = B.newLabel("dca.check");
            B.line(`${undef} = icmp eq i32 ${this.kindOf(B, e)}, ${DYN_KIND.UNDEF}`);
            B.condBr(undef, storeUndefined, checkLabel);
            B.startBlock(storeUndefined);
            host.declare(`declare void @scr_arr_set_undefined(ptr, double)`);
            const at = B.tmp();
            B.line(`${at} = ${sizeToDouble(this.S)} ${this.S} ${i} to double`);
            B.line(`call void @scr_arr_set_undefined(ptr ${a}, double ${at})`);
            B.br(doneLabel);
            B.startBlock(checkLabel);
          }
          if (sole)
            this.soleOwnerGuard(B, elem, e, "1", pathSlot, "Map or Set", () => {
              host.declare(`declare void @scr_arr_release(ptr)`);
              B.line(`call void @scr_arr_release(ptr ${a})`);
              this.releaseIslandSource(B, source, owned);
            });
          const v = B.tmp();
          B.line(`${v} = call ${this.valTy(elem)} @${c}(ptr ${e}, ptr ${pathSlot})`);
          this.pendingBail(
            B,
            "dca",
            () => {
              host.declare(`declare void @scr_arr_release(ptr)`);
              B.line(`call void @scr_arr_release(ptr ${a})`);
              this.releaseIslandSource(B, source, owned);
            },
            "ptr null",
            elem,
            v,
          );
          const pushed = B.tmp();
          B.line(`${pushed} = call double @scr_arr_push_${acc}(ptr ${a}, ${accTy} ${v})`);
          B.br(doneLabel);
          B.startBlock(doneLabel);
        });
        this.releaseIslandSource(B, source, owned);
        B.terminate(`ret ptr ${a}`);
        break;
      }
      case "union": {
        const def = host.unionsById.get(t.unionId);
        if (!def)
          throw new InternalCompilerError(
            `llvm emitter bug: dynCheck of unknown union ${t.unionId}`,
          );
        // Arms in unionArmOrder, first FULL match wins. The matched arm's
        // builder can no longer fail, and it runs as a trusted build: a
        // nested union inside it picks the arm trustedArmKinds names without
        // matching the structure that this match already checked.
        const trustedKinds = preserveRefs ? def.arms.map(() => null) : this.trustedArmKinds(def);
        const trustedCall = (call: () => void): void => {
          host.declare(`declare zeroext i1 @scr_dyn_trust_enter()`);
          host.declare(`declare void @scr_dyn_trust_exit(i1 zeroext)`);
          const previous = B.tmp();
          B.line(`${previous} = call zeroext i1 @scr_dyn_trust_enter()`);
          call();
          B.line(`call void @scr_dyn_trust_exit(i1 zeroext ${previous})`);
        };
        const build = (i: number): void => {
          const arm = def.arms[i]!;
          if (arm.kind === "undefinedT" || arm.kind === "nullT") {
            // A matched unit arm builds nothing: THE interned immortal
            // instance (rc == SIZE_MAX — no retain owed).
            B.terminate(`ret ptr ${host.unitInstanceRef(t.unionId, i)}`);
          } else if (arm.kind === "f64" || arm.kind === "procStream") {
            host.declare(`declare ptr @scr_union_new_f64(i32, double)`);
            const x = B.tmp();
            const u = B.tmp();
            B.line(
              `${x} = call double @${this.dynCheckHelper(arm, preserveRefs, sole)}(ptr %d, ptr %path)`,
            );
            B.line(`${u} = call ptr @scr_union_new_f64(i32 ${i}, double ${x})`);
            B.terminate(`ret ptr ${u}`);
          } else if (arm.kind === "bool") {
            host.declare(`declare ptr @scr_union_new_bool(i32, i1 zeroext)`);
            const x = B.tmp();
            const u = B.tmp();
            B.line(
              `${x} = call zeroext i1 @${this.dynCheckHelper(arm, preserveRefs, sole)}(ptr %d, ptr %path)`,
            );
            B.line(`${u} = call ptr @scr_union_new_bool(i32 ${i}, i1 ${x})`);
            B.terminate(`ret ptr ${u}`);
          } else if (host.nullableUnions.has(t.unionId)) {
            // A nullable union is its (+1) reference payload.
            const x = B.tmp();
            trustedCall(() =>
              B.line(
                `${x} = call ptr @${this.dynCheckHelper(arm, preserveRefs, sole)}(ptr %d, ptr %path)`,
              ),
            );
            B.terminate(`ret ptr ${x}`);
          } else {
            const rc = vAdapters(host, arm);
            host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
            const x = B.tmp();
            const u = B.tmp();
            trustedCall(() =>
              B.line(
                `${x} = call ptr @${this.dynCheckHelper(arm, preserveRefs, sole)}(ptr %d, ptr %path)`,
              ),
            );
            B.line(
              `${u} = call ptr @scr_union_new_ref(i32 ${i}, ptr ${x}, ptr ${rc.retain}, ptr ${rc.release}, ptr ${traceArg(host, arm)})`,
            );
            B.terminate(`ret ptr ${u}`);
          }
        };
        const order = this.unionArmOrder(def);
        // With the capsule test, an arm's hit block has two ways in: its
        // label exists before the arms are tested.
        const own = this.capsuleArms(def, order);
        const shared = own.length > 0 ? def.arms.map(() => B.newLabel("dcu.h")) : null;
        if (shared) this.capsuleArmFirst(B, def, own, shared);
        const values = this.dispatchValues(def);
        if (values !== null) {
          const hits = shared ?? def.arms.map(() => B.newLabel("dcu.h"));
          const unmatched = B.newLabel("dcu.n");
          this.unionArmsByDiscriminant(
            B,
            def,
            values,
            order,
            hits,
            unmatched,
            preserveRefs,
            `@${name}.cases`,
            trustedKinds,
          );
          for (const i of order) {
            B.startBlock(hits[i]!);
            build(i);
          }
          B.startBlock(unmatched);
        } else
          for (const i of order) {
            const lHit = shared?.[i] ?? B.newLabel("dcu.h");
            const lNext = B.newLabel("dcu.n");
            this.unionArmMatch(B, def, i, lHit, lNext, preserveRefs, trustedKinds[i]!);
            B.startBlock(lHit);
            build(i);
            B.startBlock(lNext);
          }
        if (preserveRefs) {
          B.line(
            `call void @scr_dyn_check_fail(ptr %path, ptr ${host.cstr("reference with its original layout")}, ptr %d)`,
          );
          B.terminate(`ret ptr null`);
          break;
        }
        // Preserve an exact typed-ref arm above. If no producer tag matched,
        // retry the union against the ordinary copy-based structural
        // snapshot (the compiler's width-coercion stance, rather than a
        // live narrowed alias).
        const view = this.viewFn(recursive || memo);
        host.declare(`declare ptr @scr_dyn_typed_ref_cached_cast(ptr, ptr, ${host.sizeType})`);
        host.declare(
          `declare void @scr_dyn_typed_ref_cache_cast(ptr, ptr, ${host.sizeType}, ptr, ptr, ptr, i1)`,
        );
        host.declare(`declare void @scr_dyn_release_v(ptr)`);
        host.declare(`declare void @scr_union_release(ptr)`);
        const rc = vAdapters(host, t);
        const kind = this.kindOf(B, "%d");
        const capsule = B.tmp();
        B.line(`${capsule} = icmp eq i32 ${kind}, ${DYN_KIND.TYPED_REF}`);
        const lCapsule = B.newLabel("dcu.cap");
        const lFail = B.newLabel("dcu.fail");
        B.condBr(capsule, lCapsule, lFail);
        B.startBlock(lCapsule);
        if (host.nullableUnions.has(t.unionId)) {
          // No box identity to cache: the structural snapshot's payload is
          // the value, and NULL is the undefined arm, so failure is the
          // pending exception rather than a NULL result.
          const materialized = B.tmp();
          const checked = B.tmp();
          B.line(`${materialized} = call ptr @${view}(ptr %d)`);
          B.line(`${checked} = call ptr @${name}(ptr ${materialized}, ptr %path)`);
          B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
          B.terminate(`ret ptr ${checked}`);
          B.startBlock(lFail);
          this.unionArmFailure(B, def, kind);
          B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
          B.terminate(`ret ptr null`);
          break;
        }
        const cached = B.tmp();
        B.line(
          `${cached} = call ptr @scr_dyn_typed_ref_cached_cast(ptr %d, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")})`,
        );
        const hasCached = B.tmp();
        B.line(`${hasCached} = icmp ne ptr ${cached}, null`);
        const materialized = B.tmp();
        const checked = B.tmp();
        B.line(`${materialized} = call ptr @${view}(ptr %d)`);
        B.line(`${checked} = call ptr @${name}(ptr ${materialized}, ptr %path)`);
        B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
        const ok = B.tmp();
        B.line(`${ok} = icmp ne ptr ${checked}, null`);
        const lOk = B.newLabel("dcu.ok");
        const lBad = B.newLabel("dcu.bad");
        B.condBr(ok, lOk, lBad);
        B.startBlock(lBad);
        const lBadDrop = B.newLabel("dcu.bad.drop");
        const lBadRet = B.newLabel("dcu.bad.ret");
        B.condBr(hasCached, lBadDrop, lBadRet);
        B.startBlock(lBadDrop);
        B.line(`call void @scr_union_release(ptr ${cached})`);
        B.br(lBadRet);
        B.startBlock(lBadRet);
        B.terminate(`ret ptr null`);
        B.startBlock(lOk);
        const lRefresh = B.newLabel("dcu.refresh");
        const lCache = B.newLabel("dcu.put");
        B.condBr(hasCached, lRefresh, lCache);
        B.startBlock(lRefresh);
        const fields: [number, string, string][] = [
          [1, "i32", "tag"],
          [2, "ptr", "retain"],
          [3, "ptr", "release"],
          [4, "ptr", "trace"],
          [5, "i64", "slot"],
        ];
        fields.forEach(([index, fieldType, fieldName]) => {
          const cachedPtr = B.tmp();
          const checkedPtr = B.tmp();
          const oldValue = B.tmp();
          const newValue = B.tmp();
          B.line(
            `${cachedPtr} = getelementptr inbounds %ScrUnion, ptr ${cached}, i64 0, i32 ${index}`,
          );
          B.line(
            `${checkedPtr} = getelementptr inbounds %ScrUnion, ptr ${checked}, i64 0, i32 ${index}`,
          );
          B.line(
            `${oldValue} = load ${fieldType}, ptr ${cachedPtr} ; ${llvmCommentText(fieldName)}`,
          );
          B.line(`${newValue} = load ${fieldType}, ptr ${checkedPtr}`);
          B.line(`store ${fieldType} ${newValue}, ptr ${cachedPtr}`);
          B.line(`store ${fieldType} ${oldValue}, ptr ${checkedPtr}`);
        });
        B.line(`call void @scr_union_release(ptr ${checked})`);
        B.terminate(`ret ptr ${cached}`);
        B.startBlock(lCache);
        // Later casts refresh this box in place (above), so from now on
        // retypes of this union must not share a box (unionRetype).
        B.line(`store i8 1, ptr ${host.retypeGuardRef(t.unionId)}`);
        B.line(
          `call void @scr_dyn_typed_ref_cache_cast(ptr %d, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr ${checked}, ptr ${rc.retain}, ptr ${rc.release}, i1 ${traceAdapter(host, t) !== null ? "true" : "false"})`,
        );
        B.terminate(`ret ptr ${checked}`);
        B.startBlock(lFail);
        this.unionArmFailure(B, def, kind);
        B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
        B.terminate(`ret ptr null`);
        break;
      }
      case "func": {
        // The checked-dynamic function boundary, OUT direction: an
        // IDENTICAL boxed signature unwraps the closure directly;
        // anything else wraps in the per-target adapter closure whose
        // caps[0] obj-box owns the dyn value (untraced).
        const adapter = this.dynFuncAdapterHelper(t);
        const sigLit = host.cstr(key);
        const lWrap = B.newLabel("dcf.w");
        host.declare(`declare zeroext i1 @scr_dyn_is_callable(ptr)`);
        const callable = B.tmp();
        const valid = B.newLabel("dcf.k");
        const invalid = B.newLabel("dcf.f");
        B.line(`${callable} = call zeroext i1 @scr_dyn_is_callable(ptr %d)`);
        B.condBr(callable, valid, invalid);
        B.startBlock(invalid);
        B.line(`call void @scr_dyn_check_fail(ptr %path, ptr ${want}, ptr %d)`);
        B.terminate(`ret ${dummy}`);
        B.startBlock(valid);
        const direct = B.tmp();
        const lSignature = B.newLabel("dcf.signature");
        B.line(`${direct} = icmp eq i32 ${this.kindOf(B, "%d")}, ${DYN_KIND.FUNC}`);
        B.condBr(direct, lSignature, lWrap);
        B.startBlock(lSignature);
        host.declare(`declare i32 @strcmp(ptr, ptr)`);
        const sigp = B.tmp();
        const sig = B.tmp();
        B.line(
          `${sigp} = getelementptr inbounds i8, ptr %d, i64 ${this.abiOffset(32, 24)} ; ->v.fn.sig`,
        );
        B.line(`${sig} = load ptr, ptr ${sigp}`);
        const cmp = B.tmp();
        const same = B.tmp();
        B.line(`${cmp} = call i32 @strcmp(ptr ${sig}, ptr ${sigLit})`);
        B.line(`${same} = icmp eq i32 ${cmp}, 0`);
        const lSame = B.newLabel("dcf.s");
        B.condBr(same, lSame, lWrap);
        B.startBlock(lSame);
        host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
        const clop = B.tmp();
        const clo = B.tmp();
        const r = B.tmp();
        B.line(`${clop} = getelementptr inbounds i8, ptr %d, i64 16 ; ->v.fn.clo`);
        B.line(`${clo} = load ptr, ptr ${clop}`);
        B.line(`${r} = call ptr @scr_closure_retain_v(ptr ${clo})`);
        B.terminate(`ret ptr ${r}`);
        B.startBlock(lWrap);
        host.declare(`declare ptr @scr_closure_new(ptr, ${host.sizeType})`);
        host.declare(`declare ptr @scr_box_new_obj(ptr, ptr, ptr)`);
        host.declare(`declare void @scr_box_set_ref(ptr, ptr)`);
        host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
        host.declare(`declare void @scr_dyn_trace_v(ptr, ptr, ptr)`);
        host.declare(`declare void @scr_dyn_release_v(ptr)`);
        const a = B.tmp();
        B.line(`${a} = call ptr @scr_closure_new(ptr @${adapter}, ${host.sizeType} 1)`);
        host.declare(`declare i32 @scr_dyn_function_kind(ptr)`);
        const functionKind = B.tmp();
        const targetKind = B.tmp();
        B.line(`${functionKind} = call i32 @scr_dyn_function_kind(ptr %d)`);
        B.line(`${targetKind} = getelementptr inbounds %ScrClosure, ptr ${a}, i64 0, i32 4`);
        const adapterKind = B.tmp();
        B.line(
          `${adapterKind} = or i32 ${functionKind}, ${CLOSURE_KIND.CHECKED_ADAPTER} ; preserves the checked callable in caps[0]`,
        );
        B.line(`store i32 ${adapterKind}, ptr ${targetKind}`);
        const box = B.tmp();
        B.line(
          `${box} = call ptr @scr_box_new_obj(ptr @scr_dyn_retain_v, ptr @scr_dyn_release_v, ptr @scr_dyn_trace_v)`,
        );
        const capp = B.tmp();
        B.line(`${capp} = getelementptr inbounds %ScrClosure, ptr ${a}, i64 1 ; caps[0]`);
        B.line(`store ptr ${box}, ptr ${capp}`);
        const rd = this.retainDyn(B, "%d");
        B.line(`call void @scr_box_set_ref(ptr ${box}, ptr ${rd})`);
        // The shim is the same JS function under another signature: it
        // takes the boxed closure's identity (kept alive through caps[0]).
        host.declare(`declare void @scr_dyn_adopt_identity(ptr, ptr)`);
        B.line(`call void @scr_dyn_adopt_identity(ptr ${a}, ptr %d)`);
        B.terminate(`ret ptr ${a}`);
        break;
      }
      default: {
        // Runtime HANDLE targets: a tag-checked reference unwrap (+1 —
        // identity, no copy; the runtime throws the path-annotated
        // TypeError on any other kind or tag).
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) {
          const r = B.tmp();
          const unbox = this.islandConversion(t)?.unbox ?? DYN_HANDLE_UNBOX_FN[t.kind];
          if (unbox) {
            host.declare(`declare ptr @${unbox}(ptr, ptr, ptr)`);
            B.line(`${r} = call ptr @${unbox}(ptr %d, ptr %path, ptr ${want})`);
          } else {
            host.declare(`declare ptr @scr_dyn_handle_unbox(ptr, i32, ptr, ptr)`);
            B.line(
              `${r} = call ptr @scr_dyn_handle_unbox(ptr %d, i32 ${DYN_HANDLE_TAG_NUM[t.kind]}, ptr %path, ptr ${want})`,
            );
          }
          B.terminate(`ret ptr ${r}`);
          break;
        }
        throw new LlvmUnsupportedError(`type:${t.kind}`, undefined, `type ${typeKey(t)}`);
      }
    }
    this.defs.push(
      `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${recursive || memo ? `${name}_body` : name}(ptr %d, ptr %path) ${FN_ATTRS} { ; check ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    if (recursive || memo) this.emitVisitWrapper(name, t, recursive ? "build" : "memo");
    this.host.journalBuilt?.();
    return name;
  }

  /** The island-aware conversion functions of a kind whose instances made by
   * a Node island a native slot holds (ISLAND_ADOPTED_KINDS), in a program
   * that has islands; undefined for every other kind and program. */
  private islandConversion(t: IrType): { unbox: string; box: string; is: string } | undefined {
    const adoption = ISLAND_ADOPTED_KINDS.get(t.kind);
    return adoption?.at === "conversion" && this.host.nodeIslands?.() ? adoption : undefined;
  }

  /** `i1`: %d is a handle box with tag `tag`. */
  private handleTagMatches(B: BlockBuilder, tag: number): string {
    const kd = this.kindOf(B, "%d");
    const isHandle = B.tmp();
    B.line(`${isHandle} = icmp eq i32 ${kd}, ${DYN_KIND.HANDLE}`);
    const lHandle = B.newLabel("dm.handle");
    const lDone = B.newLabel("dm.handle.done");
    const entry = B.currentLabel();
    B.condBr(isHandle, lHandle, lDone);
    B.startBlock(lHandle);
    const tagPtr = B.tmp();
    const loaded = B.tmp();
    B.line(
      `${tagPtr} = getelementptr inbounds i8, ptr %d, i64 ${this.abiOffset(24, 20)} ; ->v.handle.tag`,
    );
    B.line(`${loaded} = load i32, ptr ${tagPtr}`);
    const same = B.tmp();
    B.line(`${same} = icmp eq i32 ${loaded}, ${tag}`);
    B.br(lDone);
    B.startBlock(lDone);
    const matched = B.tmp();
    B.line(`${matched} = phi i1 [ false, %${entry} ], [ ${same}, %${lHandle} ]`);
    return matched;
  }

  /* ── island values ──────────────────────────────────────────────
   * A value an island made crosses as a handle whose members live in V8.
   * When the program links islands, a checked conversion accepts the
   * handle as the shape it declares: a record reads each field through the
   * handle, as Node reads a property, and an array or index-signature
   * record, which the conversion walks in full, reads a native view of the
   * value first. A program without islands emits none of this. */
  private islandReads(): boolean {
    return this.host.nodeIslands?.() === true;
  }

  /** `i1`: %d is a value an island made (SCR_DYNH_NODE_ISLAND). */
  private isIslandValue(B: BlockBuilder): string {
    return this.handleTagMatches(B, ISLAND_HANDLE_TAG);
  }

  /** The source an array-shaped check walks: %d itself, or, for a value an
   * island made, a native array of its elements read through the handle
   * (`scr_dyn_island_array`). `pending` emits the helper's pending path and
   * its terminator, run when an element read threw. `owned` is the flag
   * `releaseIslandSource` tests at an exit. */
  private arraySource(
    B: BlockBuilder,
    pending: () => void,
  ): { source: string; owned: string | null } {
    return this.islandSource(B, "array", pending);
  }

  /** The source an index-signature record captures: %d itself, or, for a
   * value an island made, a native object holding its own enumerable keys
   * (`scr_dyn_island_object`). The view leaves out the shape's declared
   * fields, which the conversion reads as ordinary property reads, so a
   * getter among them runs once. */
  private objectSource(
    B: BlockBuilder,
    pending: () => void,
    declared: { names: string; lens: string; count: number } | undefined,
  ): { source: string; owned: string | null } {
    return this.islandSource(B, "object", pending, declared);
  }

  /** The declared field name table the island object view skips, or
   * undefined when the shape declares none or the program has no islands
   * (a build without them emits no table). */
  private declaredFieldTable(
    shapeId: string,
    shape: IrRecordShape,
  ): { names: string; lens: string; count: number } | undefined {
    if (!this.islandReads() || shape.fields.length === 0) return undefined;
    const table = this.recordNameTable(shapeId, shape);
    return { names: table.names, lens: table.lens, count: shape.fields.length };
  }

  private islandSource(
    B: BlockBuilder,
    view: "array" | "object",
    pending: () => void,
    declared?: { names: string; lens: string; count: number },
  ): { source: string; owned: string | null } {
    if (!this.islandReads()) return { source: "%d", owned: null };
    const fn = view === "array" ? "scr_dyn_island_array" : "scr_dyn_island_object";
    // Only the array view takes the one-argument form. The object view always
    // takes the declared field table, so a shape that declares no field passes
    // an empty one (`null`) rather than a second, conflicting declaration.
    const table = view === "object" ? (declared ?? null) : undefined;
    this.host.declare(
      table === undefined
        ? `declare ptr @${fn}(ptr)`
        : `declare ptr @${fn}(ptr, ptr, ptr, ${this.S})`,
    );
    const island = this.isIslandValue(B);
    const lIsland = B.newLabel("dci.island");
    const lNative = B.newLabel("dci.native");
    const lMade = B.newLabel("dci.made");
    const lNull = B.newLabel("dci.null");
    const lJoin = B.newLabel("dci.join");
    B.condBr(island, lIsland, lNative);
    B.startBlock(lIsland);
    const made = B.tmp();
    const viewVal = B.tmp();
    B.line(
      table === undefined
        ? `${viewVal} = call ptr @${fn}(ptr %d)`
        : table === null
          ? `${viewVal} = call ptr @${fn}(ptr %d, ptr null, ptr null, ${this.S} 0)`
          : `${viewVal} = call ptr @${fn}(ptr %d, ptr ${table.names}, ptr ${table.lens}, ${this.S} ${table.count})`,
    );
    B.line(`${made} = icmp ne ptr ${viewVal}, null`);
    B.condBr(made, lMade, lNull);
    B.startBlock(lNull);
    // A value that is not the shape the conversion declares has nothing
    // pending: the check goes on to report %d, the value it was given.
    const threw = B.tmp();
    for (const line of this.host.pendingTestLines(threw)) B.line(line.trimStart());
    const lBail = B.newLabel("dci.bail");
    B.condBr(threw, lBail, lNative);
    B.startBlock(lBail);
    pending();
    B.startBlock(lMade);
    B.br(lJoin);
    B.startBlock(lNative);
    B.br(lJoin);
    B.startBlock(lJoin);
    const source = B.tmp();
    B.line(`${source} = phi ptr [ ${viewVal}, %${lMade} ], [ %d, %${lNative} ]`);
    const owned = B.tmp();
    B.line(`${owned} = phi i1 [ true, %${lMade} ], [ false, %${lNative} ]`);
    return { source, owned };
  }

  /** Releases the native view an island source owns, at one of the check's
   * exits. A source that is %d itself owns nothing. */
  private releaseIslandSource(B: BlockBuilder, source: string, owned: string | null): void {
    if (owned === null) return;
    this.host.declare(`declare void @scr_dyn_release(ptr)`);
    const lRelease = B.newLabel("dci.release");
    const lDone = B.newLabel("dci.released");
    B.condBr(owned, lRelease, lDone);
    B.startBlock(lRelease);
    B.line(`call void @scr_dyn_release(ptr ${source})`);
    B.br(lDone);
    B.startBlock(lDone);
  }

  /** A TextEncoder, TextDecoder or StringDecoder record boxes as its
   * handle (+1), which holds the record by reference. The decoders pass
   * the byte offsets of the fields their boxed methods read. */
  private textCodecToDyn(
    B: BlockBuilder,
    t: IrType & { kind: "record" },
    shape: IrRecordShape,
    codec: "TextEncoder" | "TextDecoder" | "StringDecoder",
  ): void {
    const host = this.host;
    const rc = vAdapters(host, t);
    const r = B.tmp();
    if (codec === "TextEncoder") {
      host.declare(`declare ptr @scr_text_encoder_to_dyn(ptr, ptr, ptr)`);
      B.line(
        `${r} = call ptr @scr_text_encoder_to_dyn(ptr %v, ptr ${rc.retain}, ptr ${rc.release})`,
      );
    } else {
      const struct = mangleRecordStruct(t.shapeId);
      const base = host.nullableUnions.fieldBase(t.shapeId);
      const start = B.tmp();
      B.line(`${start} = ptrtoint ptr %v to ${this.S}`);
      const fields: readonly string[] =
        codec === "StringDecoder" ? STRING_DECODER_FIELDS : TEXT_DECODER_FIELDS;
      const offsets = fields.map((field) => {
        const index = shape.fields.findIndex((f) => f.name === field);
        if (index < 0)
          throw new InternalCompilerError(`llvm emitter bug: ${codec} record lacks ${field}`);
        const p = B.tmp();
        const at = B.tmp();
        const offset = B.tmp();
        B.line(
          `${p} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${index + base} ; .${llvmCommentText(field)}`,
        );
        B.line(`${at} = ptrtoint ptr ${p} to ${this.S}`);
        B.line(`${offset} = sub ${this.S} ${at}, ${start}`);
        return `${this.S} ${offset}`;
      });
      const fn =
        codec === "StringDecoder" ? "scr_string_decoder_to_dyn" : "scr_text_decoder_to_dyn";
      host.declare(`declare ptr @${fn}(ptr, ptr, ptr, ${fields.map(() => this.S).join(", ")})`);
      B.line(
        `${r} = call ptr @${fn}(ptr %v, ptr ${rc.retain}, ptr ${rc.release}, ${offsets.join(", ")})`,
      );
    }
    B.terminate(`ret ptr ${r}`);
  }

  /* ── toDynHelper (walkers.ts, ported) ─────────────────────────── */

  /** `sc_td_<n>(<T> v) -> ptr` — build a fresh dyn value from a
   * static one (+1), DEEP-COPYING composites. Borrows the operand.
   * Never throws. */
  toDynHelper(t: IrType): string {
    const key = typeKey(t);
    const existing = this.toDynFns.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_td_", key);
    this.toDynFns.set(key, name);
    this.host.journalAllocated?.(name, "dyn.toDynHelper", [t]);
    const host = this.host;
    const B = new BlockBuilder();
    let sourceAccessor: { name: string; release: string } | null = null;
    switch (t.kind) {
      case "date": {
        // A Date handle holding the same Date object.
        host.declare(`declare ptr @scr_dyn_native_date(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_date(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "url":
      case "searchParams": {
        const native = t.kind === "url" ? "url" : "search_params";
        host.declare(`declare ptr @scr_dyn_native_${native}(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_${native}(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "regex": {
        host.declare(`declare ptr @scr_dyn_native_regex(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_regex(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "map":
      case "set": {
        host.declare(`declare ptr @scr_dyn_native_${t.kind}(ptr)`);
        if (
          t.kind === "map" ? t.key.kind !== "dyn" || t.value.kind !== "dyn" : t.elem.kind !== "dyn"
        ) {
          host.declare(`declare void @scr_map_dyn_attach(ptr, ptr)`);
          B.line(`call void @scr_map_dyn_attach(ptr %v, ptr @${this.collectionDynOps(t)})`);
        }
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_native_${t.kind}(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bigint": {
        host.declare(`declare ptr @scr_dyn_new_bigint(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_bigint(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "symbol": {
        host.declare(`declare ptr @scr_dyn_new_symbol(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_symbol(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "f64": {
        host.declare(`declare ptr @scr_dyn_new_num(double)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_num(double %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bool": {
        host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_bool(i1 %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "procStream": {
        // The stream object queues its write callbacks and write errors on
        // a tick, so a program that holds it runs the loop, as one that
        // reaches it through process.stdio does (USES_TIMERS_LIB_FNS).
        host.keepLoopLive();
        host.declare(`declare ptr @scr_process_stdio(double)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_process_stdio(double %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "string": {
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_str(ptr %v) ; retains v`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "generator": {
        // Keep the suspended fiber and its channels by identity. Member
        // calls are generated from the exact capsule key by the frontend.
        const rc = vAdapters(host, t);
        const r = B.tmp();
        const snapshot = `${name}_snapshot`;
        const message =
          "property reflection on a native generator through an untyped value is not supported yet";
        host.declare(`declare void @scr_throw_error_msg_code(i32, ptr, ${host.sizeType}, ptr)`);
        this.defs.push(
          `define internal ptr @${snapshot}(ptr %v) ${FN_ATTRS} {`,
          `entry:`,
          `  call void @scr_throw_error_msg_code(i32 0, ptr ${host.cstr(message)}, ${host.sizeType} ${Buffer.byteLength(message, "utf8")}, ptr ${host.cstr("SC1071")})`,
          `  ret ptr null`,
          `}`,
          ``,
        );
        B.line(
          `${r} = call ptr ${typedRefConstructor(host, t)}(ptr %v, ptr ${rc.retain}, ptr ${rc.release}, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr @${snapshot}, ptr null)`,
        );
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "object": {
        const className = t.className;
        if (host.isErrorClass(className)) {
          host.declare(`declare ptr @scr_dyn_from_error(ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_from_error(ptr %v)`);
          B.terminate(`ret ptr ${r}`);
          break;
        }
        if (!isDynTypedRefType(t)) {
          throw new InternalCompilerError(`llvm emitter bug: to-dyn of runtime class ${className}`);
        }
        const adapter = host.liveDynRefAdapter(t);
        const rc = vAdapters(host, t);
        const keyLit = host.cstr(typeKey(t));

        const r = B.tmp();
        B.line(
          `${r} = call ptr ${typedRefConstructor(host, t)}(ptr %v, ptr ${rc.retain}, ptr ${rc.release}, ptr ${keyLit}, ${host.sizeType} ${Buffer.byteLength(typeKey(t), "utf8")}, ptr @${adapter.snapshot}, ptr ${adapter.commit})`,
        );
        // The same live view as a direct box: class members for `in` and
        // the class name for inspection.
        for (const line of bindLiveArrayOps(host, adapter, r)) B.line(line);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "dyn": {
        const r = this.retainDyn(B, "%v");
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "jsval": {
        // A jsval slot's value as a cell: an immediate is boxed.
        host.declare(`declare ptr @scr_js_to_dyn_borrow(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_js_to_dyn_borrow(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "classval": {
        host.declare(`declare ptr @scr_dyn_new_class(ptr, ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_class(ptr %v, ptr ${host.cstr(key)})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "func": {
        const r = B.tmp();
        B.line(`${r} = ${this.unnamedFuncBoxCall(t, "%v")}`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "bytes": {
        host.declare(`declare ptr @scr_dyn_new_bytes(ptr)`);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_bytes(ptr %v)`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      case "record": {
        const shape = host.recordsById.get(t.shapeId);
        if (!shape)
          throw new InternalCompilerError(`llvm emitter bug: to-dyn of unknown shape ${t.shapeId}`);
        const codec = recordHandleCodecClass(shape);
        if (codec !== null) {
          this.textCodecToDyn(B, t, shape, codec);
          break;
        }
        // A copy linked to its source converts as its composed record.
        emitLinkedRecordBranches(host, B, t.shapeId, "%v", (sourceT, composed) => {
          const r = B.tmp();
          B.line(`${r} = call ptr @${this.toDynHelper(sourceT)}(ptr ${composed})`);
          return `ret ptr ${r}`;
        });
        const struct = mangleRecordStruct(t.shapeId);
        const base = host.nullableUnions.fieldBase(t.shapeId);
        const fieldIndex = new Map(shape.fields.map((f, i) => [f.name, i + base]));
        const loadFieldOf = (fname: string, ft: IrType): string => {
          const p = B.tmp();
          B.line(
            `${p} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${fieldIndex.get(fname)!} ; .${llvmCommentText(fname)}`,
          );
          // An inline union field lends a private stack box (ABSENT kept).
          if (host.inlineUnions.record(ft)) {
            const { tag, bits } = loadInlineUnion(B, p);
            return stackUnionBox(B, host.sizeType, tag, bits);
          }
          const raw = B.tmp();
          B.line(`${raw} = load ${llFieldType(ft, false)}, ptr ${p}`);
          if (llFieldType(ft, false) !== "i8") return raw;
          const b = B.tmp();
          B.line(`${b} = trunc i8 ${raw} to i1`);
          return b;
        };
        host.declare(`declare void @scr_dyn_obj_set(ptr, ptr, ${host.sizeType}, ptr)`);
        // CYCLE-CAPABLE shapes guard the deep copy: enter TRAPS on a value
        // already being converted (a cyclic value has no finite dyn copy —
        // SEMANTICS.md).
        const cyclicRec = traceAdapter(host, t) !== null;
        if (cyclicRec) {
          host.declare(`declare void @scr_dyn_from_enter(ptr)`);
          host.declare(`declare void @scr_dyn_from_leave()`);
          B.line(`call void @scr_dyn_from_enter(ptr %v)`);
        }
        if (shape.tuple) {
          // A tuple converts as the JSON ARRAY it is everywhere else. An
          // ABSENT optional element converts as a HOLE: length counts it,
          // while `in`, Object.keys and the own-key probes skip it.
          host.declare(`declare ptr @scr_dyn_new_arr()`);
          host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
          host.declare(`declare void @scr_dyn_arr_push_hole(ptr)`);
          const byIndex = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
          const d = B.tmp();
          B.line(`${d} = call ptr @scr_dyn_new_arr()`);
          for (const f of byIndex) {
            const fv = loadFieldOf(f.name, f.type);
            if (f.type.kind !== "union") {
              const conv = B.tmp();
              B.line(
                `${conv} = call ptr @${this.toDynHelper(f.type)}(${this.valTy(f.type)} ${fv})`,
              );
              B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${conv})`);
              continue;
            }
            const lHole = this.skipIfAbsent(B, fv, f.type);
            const conv = B.tmp();
            B.line(`${conv} = call ptr @${this.toDynHelper(f.type)}(${this.valTy(f.type)} ${fv})`);
            B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${conv})`);
            if (lHole === null) continue;
            // A present element pushed its value and goes on to the next
            // element; only the absent branch pushes the hole.
            const lNext = B.newLabel("tdr.next");
            B.br(lNext);
            B.startBlock(lHole);
            B.line(`call void @scr_dyn_arr_push_hole(ptr ${d})`);
            B.br(lNext);
            B.startBlock(lNext);
          }
          if (cyclicRec) B.line(`call void @scr_dyn_from_leave()`);
          host.declare(`declare ptr @scr_dyn_mark_snapshot(ptr)`);
          B.line(`call ptr @scr_dyn_mark_snapshot(ptr ${d})`);
          B.terminate(`ret ptr ${d}`);
          break;
        }
        const d = B.tmp();
        if (recordDynKeepsIdentity(shape)) {
          const rc = vAdapters(host, t);
          sourceAccessor = {
            name: `${name}_source_access`,
            release: rc.release,
          };
          host.declare(`declare ptr @scr_dyn_new_obj_with_identity(ptr, ptr, ptr)`);
          B.line(
            `${d} = call ptr @scr_dyn_new_obj_with_identity(ptr %v, ptr ${rc.retain}, ptr @${sourceAccessor.name})`,
          );
        } else if (shape.indexValue) {
          // An index-signature record keeps a null prototype
          // (SCR_MAP_NULL_PROTO on its overflow map; Object.groupBy and a
          // mixed declared-field + index record).
          host.declare(`declare ptr @scr_dyn_new_obj()`);
          host.declare(`declare ptr @scr_dyn_new_obj_null_proto()`);
          const ovfp = B.tmp();
          const ovf = B.tmp();
          const flagsp = B.tmp();
          const flags = B.tmp();
          const np = B.tmp();
          const alloc = B.tmp();
          B.line(
            `${ovfp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${shape.fields.length + base}`,
          );
          B.line(`${ovf} = load ptr, ptr ${ovfp} ; overflow map`);
          B.line(
            `${flagsp} = getelementptr inbounds i8, ptr ${ovf}, i64 ${mapFlagsOffset(host.sizeType)}`,
          );
          B.line(`${flags} = load i8, ptr ${flagsp}`);
          B.line(`${np} = icmp ne i8 ${flags}, 0`);
          B.line(
            `${alloc} = select i1 ${np}, ptr @scr_dyn_new_obj_null_proto, ptr @scr_dyn_new_obj`,
          );
          B.line(`${d} = call ptr ${alloc}()`);
        } else {
          host.declare(`declare ptr @scr_dyn_new_obj()`);
          B.line(`${d} = call ptr @scr_dyn_new_obj()`);
        }
        // Keys insert in DECLARED order (JS insertion order), or in the
        // value's own order for a shape with orderVariants; internal
        // '%'-fields follow so a record→dyn→record round trip keeps them
        // (all but the order index, which is no key).
        const byName = new Map(shape.fields.map((f) => [f.name, f]));
        // An accessor property is one key whose getter and setter are the
        // slot closures (see accessorSlotProp), in accessorOrder's place.
        const orders =
          shape.accessorOrder !== undefined ? [shape.accessorOrder] : shapeKeyOrders(shape);
        const perOrder = (order: readonly string[]): void => {
          const inOrder = new Set(order);
          const accessors = new Set(
            shape.accessorOrder === undefined
              ? []
              : shape.fields.flatMap((f) => {
                  const slot = accessorSlotProp(f.name);
                  return slot === null ? [] : [slot.prop];
                }),
          );
          type DynField = { name: string; type: IrType; optional?: true } | { accessor: string };
          const dynFields: DynField[] = [
            ...order.flatMap((n) => {
              if (accessors.has(n)) return [{ accessor: n } as DynField];
              const f = byName.get(n);
              return f === undefined ? [] : [f as DynField];
            }),
            ...shape.fields.filter(
              (f) =>
                !inOrder.has(f.name) &&
                f.name !== KEY_ORDER_FIELD &&
                !(accessors.size > 0 && accessorSlotProp(f.name) !== null),
            ),
          ];
          for (const entry of dynFields) {
            if ("accessor" in entry) {
              host.declare(
                `declare void @scr_dyn_obj_set_accessor(ptr, ptr, ${host.sizeType}, ptr, ptr)`,
              );
              const boxed = (kind: "get" | "set"): string => {
                const slot = byName.get(`%${kind}:${entry.accessor}`);
                if (slot === undefined) return "null";
                const fv = loadFieldOf(slot.name, slot.type);
                const conv = B.tmp();
                B.line(
                  `${conv} = call ptr @${this.toDynHelper(slot.type)}(${this.valTy(slot.type)} ${fv})`,
                );
                return conv;
              };
              const getter = boxed("get");
              const setter = boxed("set");
              B.line(
                `call void @scr_dyn_obj_set_accessor(ptr ${d}, ptr ${host.cstr(entry.accessor)}, ${host.sizeType} ${Buffer.byteLength(entry.accessor, "utf8")}, ptr ${getter}, ptr ${setter}) ; ${llvmCommentText(entry.accessor)}`,
              );
              continue;
            }
            const f = entry;
            const klen = Buffer.byteLength(f.name, "utf8");
            const fv = loadFieldOf(f.name, f.type);
            // An ABSENT optional field contributes no key.
            const lSkip =
              f.type.kind === "union"
                ? this.skipIfAbsent(B, fv, f.type)
                : this.skipIfDynAbsent(B, fv, f.optional, f.type);
            const conv = B.tmp();
            B.line(`${conv} = call ptr @${this.toDynHelper(f.type)}(${this.valTy(f.type)} ${fv})`);
            B.line(
              `call void @scr_dyn_obj_set(ptr ${d}, ptr ${host.cstr(f.name)}, ${host.sizeType} ${klen}, ptr ${conv}) ; ${llvmCommentText(f.name)}`,
            );
            if (lSkip !== null) {
              B.br(lSkip);
              B.startBlock(lSkip);
            }
          }
        };
        if (orders.length === 1) perOrder(orders[0]!);
        else emitPerKeyOrder(B, shape, base, "%v", perOrder);
        // A Dirent row takes Node's Dirent prototype (the type probes) and
        // its Symbol(type) key; %dtype stays readable but non-enumerable.
        if (isDirentShape(shape)) {
          host.declare(`declare void @scr_dyn_dirent_finish(ptr)`);
          B.line(`call void @scr_dyn_dirent_finish(ptr ${d})`);
        }
        // A perf_hooks entry row takes the class prototype its entryType
        // names (PerformanceMark or PerformanceMeasure, inheriting
        // PerformanceEntry), so instanceof and util.inspect answer like
        // Node's.
        if (isPerfEntryShape(shape) || isPerfNodeTimingShape(shape)) {
          host.declare(`declare void @scr_dyn_perf_entry_finish(ptr)`);
          B.line(`call void @scr_dyn_perf_entry_finish(ptr ${d})`);
        }
        if (shape.indexValue) {
          const iv = shape.indexValue;
          host.declare(`declare ptr @scr_map_keys_js_order(ptr)`);
          host.declare(`declare double @scr_arr_len(ptr)`);
          host.declare(`declare ptr @scr_arr_get_ref(ptr, double)`);
          host.declare(`declare void @scr_str_release(ptr)`);
          host.declare(`declare void @scr_arr_release(ptr)`);
          const ovfp = B.tmp();
          const ovf = B.tmp();
          B.line(
            `${ovfp} = getelementptr inbounds %${struct}, ptr %v, i64 0, i32 ${shape.fields.length + base}`,
          );
          B.line(`${ovf} = load ptr, ptr ${ovfp} ; overflow map`);
          const ks = B.tmp();
          const len = B.tmp();
          B.line(`${ks} = call ptr @scr_map_keys_js_order(ptr ${ovf})`);
          B.line(`${len} = call double @scr_arr_len(ptr ${ks})`);
          B.countedLoop(len, (i) => {
            const k = B.tmp();
            B.line(`${k} = call ptr @scr_arr_get_ref(ptr ${ks}, double ${i}) ; key (+1)`);
            const { len: klen, data: kdata } = this.strParts(B, k);
            if (iv.kind === "f64" || iv.kind === "bool") {
              const outTy = iv.kind === "f64" ? "double" : "i8";
              const outSlot = B.slot();
              B.entryAllocas.push(`${outSlot} = alloca ${outTy}`);
              B.line(`store ${outTy} ${iv.kind === "f64" ? f64Lit(0) : "0"}, ptr ${outSlot}`);
              host.declare(
                `declare zeroext i1 @scr_map_get_str_${iv.kind === "f64" ? "f64" : "bool"}(ptr, ptr, ptr)`,
              );
              const found = B.tmp();
              B.line(
                `${found} = call zeroext i1 @scr_map_get_str_${iv.kind === "f64" ? "f64" : "bool"}(ptr ${ovf}, ptr ${k}, ptr ${outSlot})`,
              );
              const raw = B.tmp();
              B.line(`${raw} = load ${outTy}, ptr ${outSlot}`);
              let val = raw;
              if (iv.kind === "bool") {
                val = B.tmp();
                B.line(`${val} = trunc i8 ${raw} to i1`);
              }
              const boxed = B.tmp();
              if (iv.kind === "f64") {
                host.declare(`declare ptr @scr_dyn_new_num(double)`);
                B.line(`${boxed} = call ptr @scr_dyn_new_num(double ${val})`);
              } else {
                host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
                B.line(`${boxed} = call ptr @scr_dyn_new_bool(i1 ${val})`);
              }
              B.line(
                `call void @scr_dyn_obj_set(ptr ${d}, ptr ${kdata}, ${host.sizeType} ${klen}, ptr ${boxed})`,
              );
            } else if (iv.kind === "dyn") {
              // get_str_ref returns +1 — exactly the ownership obj_set takes.
              host.declare(`declare ptr @scr_map_get_str_ref(ptr, ptr)`);
              const hit = B.tmp();
              B.line(`${hit} = call ptr @scr_map_get_str_ref(ptr ${ovf}, ptr ${k})`);
              B.line(
                `call void @scr_dyn_obj_set(ptr ${d}, ptr ${kdata}, ${host.sizeType} ${klen}, ptr ${hit})`,
              );
            } else {
              host.declare(`declare ptr @scr_map_get_str_ref(ptr, ptr)`);
              const hit = B.tmp();
              B.line(`${hit} = call ptr @scr_map_get_str_ref(ptr ${ovf}, ptr ${k})`);
              const conv = B.tmp();
              B.line(`${conv} = call ptr @${this.toDynHelper(iv)}(ptr ${hit})`);
              B.line(
                `call void @scr_dyn_obj_set(ptr ${d}, ptr ${kdata}, ${host.sizeType} ${klen}, ptr ${conv})`,
              );
              B.line(`call void ${releaseSym(host, iv)}(ptr ${hit})`);
            }
            B.line(`call void @scr_str_release(ptr ${k})`);
          });
          B.line(`call void @scr_arr_release(ptr ${ks})`);
        }
        if (cyclicRec) B.line(`call void @scr_dyn_from_leave()`);
        let snapshot = d;
        if (!shape.indexValue && !recordDynKeepsIdentity(shape)) {
          // Undeclared properties the record kept from its checked source
          // rejoin the copy in their own-key positions.
          host.declare(`declare ptr @scr_record_source_apply(ptr, ptr)`);
          snapshot = B.tmp();
          B.line(`${snapshot} = call ptr @scr_record_source_apply(ptr ${d}, ptr %v)`);
        }
        host.declare(`declare ptr @scr_dyn_mark_snapshot(ptr)`);
        B.line(`call ptr @scr_dyn_mark_snapshot(ptr ${snapshot})`);
        B.terminate(`ret ptr ${snapshot}`);
        break;
      }
      case "array": {
        const elem = t.elem;
        host.declare(`declare ptr @scr_dyn_new_arr()`);
        host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
        host.declare(`declare double @scr_arr_len(ptr)`);
        // Cycle-capable arrays guard the deep copy like records above.
        const cyclicArr = traceAdapter(host, t) !== null;
        if (cyclicArr) {
          host.declare(`declare void @scr_dyn_from_enter(ptr)`);
          host.declare(`declare void @scr_dyn_from_leave()`);
          B.line(`call void @scr_dyn_from_enter(ptr %v)`);
        }
        const d = B.tmp();
        B.line(`${d} = call ptr @scr_dyn_new_arr()`);
        const len = B.tmp();
        B.line(`${len} = call double @scr_arr_len(ptr %v)`);
        B.countedLoop(len, (i) => {
          host.declare(`declare double @scr_arr_state(ptr, double)`);
          const state = B.tmp();
          const undefinedState = B.tmp();
          const undefinedLabel = B.newLabel("tda.undefined");
          const holeLabel = B.newLabel("tda.hole");
          const presentLabel = B.newLabel("tda.present");
          const valueLabel = B.newLabel("tda.value");
          const doneLabel = B.newLabel("tda.done");
          B.line(`${state} = call double @scr_arr_state(ptr %v, double ${i})`);
          const hole = B.tmp();
          B.line(`${hole} = fcmp oeq double ${state}, 0.0`); // SCR_ARR_HOLE
          B.condBr(hole, holeLabel, presentLabel);
          B.startBlock(holeLabel);
          host.declare(`declare void @scr_dyn_arr_push_hole(ptr)`);
          B.line(`call void @scr_dyn_arr_push_hole(ptr ${d})`);
          B.br(doneLabel);
          B.startBlock(presentLabel);
          B.line(`${undefinedState} = fcmp oeq double ${state}, 2.0`); // SCR_ARR_UNDEFINED
          if (host.mayHoldForeign(t.elem)) {
            // A foreign element (SCR_ARR_FOREIGN) holds its own value.
            const typedLabel = B.newLabel("tda.typed");
            const foreignLabel = B.newLabel("tda.foreign");
            B.terminate(`br i1 ${undefinedState}, label %${undefinedLabel}, label %${typedLabel}`);
            B.startBlock(typedLabel);
            const foreign = B.tmp();
            B.line(`${foreign} = fcmp oeq double ${state}, 3.0`);
            B.condBr(foreign, foreignLabel, valueLabel);
            B.startBlock(foreignLabel);
            host.declare(`declare ptr @scr_arr_get_foreign(ptr, double)`);
            host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
            const payload = B.tmp();
            B.line(`${payload} = call ptr @scr_arr_get_foreign(ptr %v, double ${i}) ; +1`);
            B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${payload})`);
            B.br(doneLabel);
          } else {
            B.terminate(`br i1 ${undefinedState}, label %${undefinedLabel}, label %${valueLabel}`);
          }
          B.startBlock(undefinedLabel);
          const retained = this.retainDyn(B, this.undef(B));
          B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${retained})`);
          B.terminate(`br label %${doneLabel}`);
          B.startBlock(valueLabel);
          if (elem.kind === "f64" || elem.kind === "bool") {
            const acc = elem.kind;
            const accTy = elem.kind === "f64" ? "double" : "i1";
            host.declare(
              `declare ${elem.kind === "bool" ? "zeroext i1" : accTy} @scr_arr_get_${acc}(ptr, double)`,
            );
            const e = B.tmp();
            B.line(`${e} = call ${accTy} @scr_arr_get_${acc}(ptr %v, double ${i})`);
            const boxed = B.tmp();
            if (elem.kind === "f64") {
              host.declare(`declare ptr @scr_dyn_new_num(double)`);
              B.line(`${boxed} = call ptr @scr_dyn_new_num(double ${e})`);
            } else {
              host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
              B.line(`${boxed} = call ptr @scr_dyn_new_bool(i1 ${e})`);
            }
            B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${boxed})`);
          } else {
            host.declare(`declare ptr @scr_arr_get_ref(ptr, double)`);
            const e = B.tmp();
            B.line(`${e} = call ptr @scr_arr_get_ref(ptr %v, double ${i}) ; +1`);
            // A shared array conversion can leave another arm in the slot.
            host.checkArrayElem?.(B, e, elem);
            const conv = B.tmp();
            B.line(`${conv} = call ptr @${this.toDynHelper(elem)}(ptr ${e})`);
            B.line(`call void @scr_dyn_arr_push(ptr ${d}, ptr ${conv})`);
            B.line(`call void ${releaseSym(host, elem)}(ptr ${e})`);
          }
          B.terminate(`br label %${doneLabel}`);
          B.startBlock(doneLabel);
        });
        host.declare(`declare void @scr_arr_copy_metadata(ptr, ptr)`);
        B.line(`call void @scr_arr_copy_metadata(ptr %v, ptr ${d})`);
        if (cyclicArr) B.line(`call void @scr_dyn_from_leave()`);
        host.declare(`declare ptr @scr_dyn_mark_snapshot(ptr)`);
        B.line(`call ptr @scr_dyn_mark_snapshot(ptr ${d})`);
        B.terminate(`ret ptr ${d}`);
        break;
      }
      case "union": {
        const def = host.unionsById.get(t.unionId);
        if (!def)
          throw new InternalCompilerError(`llvm emitter bug: to-dyn of unknown union ${t.unionId}`);
        const nullable = host.nullableUnions.get(t.unionId);
        const tag = emitUnionTag(B, nullable, "%v");
        const bad = B.newLabel("tdu.bad");
        const labels = def.arms.map(() => B.newLabel("tdu.a"));
        B.terminate(
          `switch i32 ${tag}, label %${bad} [ ${def.arms.map((_, i) => `i32 ${i}, label %${labels[i]}`).join(" ")} ]`,
        );
        def.arms.forEach((arm, i) => {
          B.startBlock(labels[i]!);
          if (arm.kind === "undefinedT") {
            const u = this.undef(B);
            const r = this.retainDyn(B, u);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "nullT") {
            host.declare(`declare ptr @scr_dyn_new_null()`);
            const r = B.tmp();
            B.line(`${r} = call ptr @scr_dyn_new_null()`);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "f64" || arm.kind === "procStream") {
            host.declare(`declare double @scr_union_get_f64(ptr)`);
            const x = B.tmp();
            const r = B.tmp();
            B.line(`${x} = call double @scr_union_get_f64(ptr %v)`);
            B.line(`${r} = call ptr @${this.toDynHelper(arm)}(double ${x})`);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "bool") {
            host.declare(`declare zeroext i1 @scr_union_get_bool(ptr)`);
            host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
            const x = B.tmp();
            const r = B.tmp();
            B.line(`${x} = call zeroext i1 @scr_union_get_bool(ptr %v)`);
            B.line(`${r} = call ptr @scr_dyn_new_bool(i1 ${x})`);
            B.terminate(`ret ptr ${r}`);
          } else if (arm.kind === "func") {
            // A boxable function arm crosses through the checked-dynamic
            // function boundary (the dynFrom func special case, sans name).
            const p = emitUnionPeek(B, nullable, "%v");
            const r = B.tmp();
            B.line(`${r} = ${this.unnamedFuncBoxCall(arm, p)}`);
            B.terminate(`ret ptr ${r}`);
          } else {
            const p = emitUnionPeek(B, nullable, "%v");
            const r = B.tmp();
            B.line(
              `${r} = call ptr @${this.toDynHelper(arm)}(ptr ${p}) ; ${llvmCommentText(arm.kind)}`,
            );
            B.terminate(`ret ptr ${r}`);
          }
        });
        B.startBlock(bad);
        host.needBadTag();
        B.line(`call void @sc_bad_tag()`);
        B.terminate(`unreachable`);
        break;
      }
      case "promise": {
        // Promises box by REFERENCE (SCR_DYN_PROMISE — identity is the
        // promise): promise<dyn> carries its ScrPromise directly (the
        // payload is already a dyn value); any other inner boxes an
        // ADAPTER promise whose settle callback converts the payload
        // (rejections copy raw inside the runtime's cb-waiter machinery).
        if (t.inner.kind === "dyn") {
          host.declare(`declare ptr @scr_dyn_new_promise(ptr)`);
          const r = B.tmp();
          B.line(`${r} = call ptr @scr_dyn_new_promise(ptr %v)`);
          B.terminate(`ret ptr ${r}`);
          break;
        }
        host.declare(`declare ptr @scr_dyn_new_promise_adapting(ptr, ptr)`);
        const adapter = this.promiseDynAdapterHelper(t.inner);
        const r = B.tmp();
        B.line(`${r} = call ptr @scr_dyn_new_promise_adapting(ptr %v, ptr @${adapter})`);
        B.terminate(`ret ptr ${r}`);
        break;
      }
      default: {
        // Runtime HANDLE kinds box by REFERENCE (identity — no copy):
        // scr_dyn_new_handle retains the borrowed operand through the
        // tag's installed ops.
        const h = DYN_HANDLE_KINDS.get(t.kind);
        if (h) {
          const box = this.islandConversion(t)?.box ?? DYN_HANDLE_BOX_FN[t.kind];
          const r = B.tmp();
          if (box) {
            host.declare(`declare ptr @${box}(ptr)`);
            B.line(`${r} = call ptr @${box}(ptr %v)`);
          } else {
            host.declare(`declare ptr @scr_dyn_new_handle(ptr, i32)`);
            B.line(
              `${r} = call ptr @scr_dyn_new_handle(ptr %v, i32 ${DYN_HANDLE_TAG_NUM[t.kind]})`,
            );
          }
          B.terminate(`ret ptr ${r}`);
          break;
        }
        throw new LlvmUnsupportedError(`type:${t.kind}`, undefined, `type ${typeKey(t)}`);
      }
    }
    this.defs.push(
      `define internal ptr @${name}(${this.valTy(t)} %v) ${FN_ATTRS} { ; to-dyn ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    if (sourceAccessor) {
      this.defs.push(
        `define internal ptr @${sourceAccessor.name}(ptr %v, i1 %materialize) ${FN_ATTRS} { ; record source ${llvmCommentText(key)}`,
        `entry:`,
        `  br i1 %materialize, label %snapshot, label %release`,
        `snapshot:`,
        `  %d = call ptr @${name}(ptr %v)`,
        `  ret ptr %d`,
        `release:`,
        `  call void ${sourceAccessor.release}(ptr %v)`,
        `  ret ptr null`,
        `}`,
        ``,
      );
    }
    this.host.journalBuilt?.();
    return name;
  }

  /** The checked-dynamic tree-promise settle adapter for one fulfillment payload type —
   * promiseDynAdapterHelper (walkers.ts), ported:
   * `void sc_pda_<n>(ptr %dst, ptr %src)` reads src's fulfilled payload
   * by its compile-time kind, converts it to a dyn value, and fulfills
   * dst with it (scr_dyn_new_promise_adapting's callback; rejections
   * never reach an adapter — the runtime copies them raw). Interned per
   * inner typeKey. */
  private promiseDynAdapterHelper(inner: IrType): string {
    const key = typeKey(inner);
    const existing = this.promiseDynAdapters.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_pda_", key);
    this.promiseDynAdapters.set(key, name);
    this.host.journalAllocated?.(name, "dyn.promiseDynAdapterHelper", [inner]);
    const host = this.host;
    const B = new BlockBuilder();
    host.declare(`declare void @scr_promise_fulfill_ref(ptr, ptr, ptr, ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    host.declare(`declare void @scr_dyn_trace_v(ptr, ptr, ptr)`);
    host.declare(`declare void @scr_dyn_release_v(ptr)`);
    const fulfill = (dv: string): void => {
      B.line(
        `call void @scr_promise_fulfill_ref(ptr %dst, ptr ${dv}, ptr @scr_dyn_retain_v, ptr @scr_dyn_release_v, ptr @scr_dyn_trace_v)`,
      );
    };
    switch (inner.kind) {
      case "void":
      case "undefinedT": {
        const u = this.undef(B);
        fulfill(this.retainDyn(B, u));
        break;
      }
      case "nullT": {
        host.declare(`declare ptr @scr_dyn_new_null()`);
        const dv = B.tmp();
        B.line(`${dv} = call ptr @scr_dyn_new_null()`);
        fulfill(dv);
        break;
      }
      case "procStream":
      case "f64": {
        host.declare(`declare double @scr_promise_payload_f64(ptr)`);
        const x = B.tmp();
        const dv = B.tmp();
        B.line(`${x} = call double @scr_promise_payload_f64(ptr %src)`);
        B.line(`${dv} = call ptr @${this.toDynHelper(inner)}(double ${x})`);
        fulfill(dv);
        break;
      }
      case "bool": {
        host.declare(`declare zeroext i1 @scr_promise_payload_bool(ptr)`);
        host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
        const x = B.tmp();
        const dv = B.tmp();
        B.line(`${x} = call zeroext i1 @scr_promise_payload_bool(ptr %src)`);
        B.line(`${dv} = call ptr @scr_dyn_new_bool(i1 ${x})`);
        fulfill(dv);
        break;
      }
      case "string": {
        host.declare(`declare ptr @scr_promise_payload_str(ptr)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        host.declare(`declare void @scr_str_release(ptr)`);
        const s = B.tmp();
        const dv = B.tmp();
        B.line(`${s} = call ptr @scr_promise_payload_str(ptr %src) ; +1`);
        B.line(`${dv} = call ptr @scr_dyn_new_str(ptr ${s}) ; retains s`);
        B.line(`call void @scr_str_release(ptr ${s})`);
        fulfill(dv);
        break;
      }
      default: {
        // Ref-payload inners (records, arrays, bytes, %Error, unions,
        // nested promises, handles): extract (+1 via the stored retain),
        // convert through the shared to-dyn spelling, release the extract.
        // A record or array payload crosses the way `dynFrom liveRef` boxes
        // one — a LIVE capsule of the settled record — so the settled
        // payload and the record the producer holds stay one object
        // (`(await p) === shared`). Everything else keeps the to-dyn
        // spelling: maps, sets, class instances and bytes box by reference
        // there already.
        host.declare(`declare ptr @scr_promise_payload_ref(ptr)`);
        const pv = B.tmp();
        B.line(`${pv} = call ptr @scr_promise_payload_ref(ptr %src) ; +1`);
        const dv = promisePayloadIsLive(host, inner)
          ? (this.liveToDyn(B, inner, pv) ?? this.toDynExpr(B, inner, pv))
          : this.toDynExpr(B, inner, pv);
        if (isRefCounted(inner)) B.line(`call void ${releaseSym(host, inner)}(ptr ${pv})`);
        fulfill(dv);
        break;
      }
    }
    B.terminate(`ret void`);
    this.defs.push(
      `define internal void @${name}(ptr %dst, ptr %src) ${FN_ATTRS} { ; dyn-box settle adapter for promise<${llvmCommentText(key)}>`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── the dyn ToString pair (dynToStrHelper, ported) ────────────────── */

  /** Node's String() over a dyn value — sc_ds (+1 result) over the
   * recursive sc_ds_buf walker. Borrowed operand; an exception that an
   * object's toString or valueOf throws stays pending. */
  dynToStrHelper(): string {
    if (this.dynToStrFn) return this.dynToStrFn;
    const name = "sc_ds";
    this.dynToStrFn = name;
    this.host.journalAllocated?.(name, "dyn.dynToStrHelper", []);
    const host = this.host;
    host.declare(`declare void @scr_jb_init(ptr)`);
    host.declare(`declare ptr @scr_jb_finish(ptr)`);
    host.declare(`declare void @scr_jb_putc(ptr, i8)`);
    host.declare(`declare void @scr_jb_puts(ptr, ptr)`);
    host.declare(`declare void @scr_str_release(ptr)`);

    // The recursive buffer walker.
    {
      const B = new BlockBuilder();
      const kd = this.kindOf(B, "%d");
      const done = B.newLabel("ds.d");
      const labels = new Map<number, string>();
      for (const k of [
        DYN_KIND.NULL,
        DYN_KIND.BOOL,
        DYN_KIND.NUM,
        DYN_KIND.STR,
        DYN_KIND.ARR,
        DYN_KIND.OBJ,
        DYN_KIND.UNDEF,
        DYN_KIND.BYTES,
        DYN_KIND.FUNC,
        DYN_KIND.HANDLE,
        DYN_KIND.PROMISE,
        DYN_KIND.TYPED_REF,
        DYN_KIND.PROXY,
        DYN_KIND.BIGINT,
        DYN_KIND.SYMBOL,
      ]) {
        labels.set(k, B.newLabel(`ds.k${k}`));
      }
      const branches: string[] = [];
      for (const [kind, label] of labels) branches.push(`i32 ${kind}, label %${label}`);
      B.terminate(`switch i32 ${kd}, label %${done} [ ${branches.join(" ")} ]`);
      B.startBlock(labels.get(DYN_KIND.PROXY)!);
      {
        // String(p) / `${p}`: ToPrimitive through the Proxy's own traps, then
        // ToString of the primitive. Null leaves the exception the conversion
        // threw pending.
        host.declare(`declare ptr @scr_dyn_proxy_to_string(ptr)`);
        host.declare(`declare void @scr_str_release(ptr)`);
        const text = B.tmp();
        B.line(`${text} = call ptr @scr_dyn_proxy_to_string(ptr %d)`);
        const converted = B.tmp();
        B.line(`${converted} = icmp ne ptr ${text}, null`);
        const lPut = B.newLabel("ds.px");
        B.condBr(converted, lPut, done);
        B.startBlock(lPut);
        this.putScrStr(B, "%b", text);
        B.line(`call void @scr_str_release(ptr ${text})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.TYPED_REF)!);
      {
        host.declare(`declare ptr @scr_dyn_typed_ref_string_view(ptr)`);
        host.declare(`declare void @scr_dyn_release_v(ptr)`);
        const materialized = B.tmp();
        B.line(`${materialized} = call ptr @scr_dyn_typed_ref_string_view(ptr %d)`);
        B.line(`call void @sc_ds_buf(ptr %b, ptr ${materialized})`);
        B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.UNDEF)!);
      this.puts(B, "%b", "undefined");
      B.br(done);
      B.startBlock(labels.get(DYN_KIND.NULL)!);
      this.puts(B, "%b", "null");
      B.br(done);
      B.startBlock(labels.get(DYN_KIND.BOOL)!);
      {
        const bv = this.boolOf(B, "%d");
        const s = B.tmp();
        B.line(`${s} = select i1 ${bv}, ptr ${host.cstr("true")}, ptr ${host.cstr("false")}`);
        B.line(`call void @scr_jb_puts(ptr %b, ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.BIGINT)!);
      {
        host.declare(`declare ptr @scr_bigint_to_string(ptr, double)`);
        const v = this.payloadOf(B, "%d", "ptr");
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_bigint_to_string(ptr ${v}, double ${f64Lit(10)})`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.SYMBOL)!);
      {
        host.declare(`declare ptr @scr_dyn_string_coerce(ptr)`);
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_string_coerce(ptr %d)`);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.NUM)!);
      {
        // String(n): NaN/Infinity spelled out, not the JSON null.
        const x = this.payloadOf(B, "%d", "double");
        host.declare(`declare void @scr_jb_put_number(ptr, double)`);
        B.line(`call void @scr_jb_put_number(ptr %b, double ${x})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.STR)!);
      {
        const s = this.payloadOf(B, "%d", "ptr");
        this.putScrStr(B, "%b", s);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.ARR)!);
      {
        // Array.prototype.toString: join(",") — null/undefined ELEMENTS
        // print empty (unlike top level), nested arrays flatten. The length
        // is read once, as join reads it.
        const n = this.lenOf(B, "%d");
        this.i64Loop(B, "ds.ar", n, (i, brNext) => {
          const nz = B.tmp();
          B.line(`${nz} = icmp ugt ${this.S} ${i}, 0`);
          const lcm = B.newLabel("ds.cm");
          const lel = B.newLabel("ds.el");
          B.condBr(nz, lcm, lel);
          B.startBlock(lcm);
          B.line(`call void @scr_jb_putc(ptr %b, i8 44)`);
          B.br(lel);
          B.startBlock(lel);
          // Each index reads the element as join does (scr_dyn_arr_at, +1):
          // from the current storage, undefined past the current length,
          // and through the prototype for a hole. An element's toString
          // can append to, shrink or reallocate the array; a getter that
          // throws answers NULL with the exception pending.
          host.declare(`declare ptr @scr_dyn_arr_at(ptr, double)`);
          host.declare(`declare void @scr_dyn_release_v(ptr)`);
          const index = B.tmp();
          B.line(`${index} = uitofp ${this.S} ${i} to double`);
          const e = B.tmp();
          B.line(`${e} = call ptr @scr_dyn_arr_at(ptr %d, double ${index})`);
          const missing = B.tmp();
          B.line(`${missing} = icmp eq ptr ${e}, null`);
          const lGot = B.newLabel("ds.gt");
          B.condBr(missing, done, lGot);
          B.startBlock(lGot);
          const ek = this.kindOf(B, e);
          const isU = B.tmp();
          const isN = B.tmp();
          const unit = B.tmp();
          B.line(`${isU} = icmp eq i32 ${ek}, ${DYN_KIND.UNDEF}`);
          B.line(`${isN} = icmp eq i32 ${ek}, ${DYN_KIND.NULL}`);
          B.line(`${unit} = or i1 ${isU}, ${isN}`);
          const lRec = B.newLabel("ds.rc");
          const lSkip = B.newLabel("ds.sk");
          B.condBr(unit, lSkip, lRec);
          B.startBlock(lSkip);
          B.line(`call void @scr_dyn_release_v(ptr ${e})`);
          brNext();
          B.startBlock(lRec);
          B.line(`call void @sc_ds_buf(ptr %b, ptr ${e})`);
          B.line(`call void @scr_dyn_release_v(ptr ${e})`);
          // The first exception an element's conversion throws ends the
          // conversion; later elements are not read.
          const thrown = B.tmp();
          for (const line of host.pendingTestLines(thrown)) B.line(line.trimStart());
          const lMore = B.newLabel("ds.mo");
          B.condBr(thrown, done, lMore);
          B.startBlock(lMore);
        });
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.OBJ)!);
      {
        // The checked-dynamic tree's error encoding renders Error.prototype.toString;
        // other objects convert with ToPrimitive's string hint: a toString or
        // valueOf of their own or of their prototypes, else "[object Object]".
        const marker = this.objGetLit(B, "%d", "%error");
        const isErr = B.tmp();
        B.line(`${isErr} = icmp ne ptr ${marker}, null`);
        const lErr = B.newLabel("ds.er");
        const lPlain = B.newLabel("ds.pl");
        B.condBr(isErr, lErr, lPlain);
        B.startBlock(lPlain);
        {
          // Null leaves the exception the conversion threw pending.
          host.declare(`declare ptr @scr_dyn_string_coerce_js(ptr)`);
          host.declare(`declare void @scr_str_release(ptr)`);
          const text = B.tmp();
          B.line(`${text} = call ptr @scr_dyn_string_coerce_js(ptr %d)`);
          const converted = B.tmp();
          B.line(`${converted} = icmp ne ptr ${text}, null`);
          const lPut = B.newLabel("ds.pp");
          B.condBr(converted, lPut, done);
          B.startBlock(lPut);
          this.putScrStr(B, "%b", text);
          B.line(`call void @scr_str_release(ptr ${text})`);
          B.br(done);
        }
        B.startBlock(lErr);
        // Error.prototype.toString, reading name and message through the
        // prototype. Null leaves the exception its conversion threw pending.
        host.declare(`declare ptr @scr_dyn_error_string(ptr)`);
        host.declare(`declare void @scr_str_release(ptr)`);
        const text = B.tmp();
        B.line(`${text} = call ptr @scr_dyn_error_string(ptr %d)`);
        const written = B.tmp();
        B.line(`${written} = icmp ne ptr ${text}, null`);
        const lPut = B.newLabel("ds.ep");
        B.condBr(written, lPut, done);
        B.startBlock(lPut);
        this.putScrStr(B, "%b", text);
        B.line(`call void @scr_str_release(ptr ${text})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.BYTES)!);
      {
        // Buffer-flavored values coerce utf8; typed arrays join their
        // elements and a DataView answers "[object DataView]" (the
        // runtime's conversion).
        const bufp = B.tmp();
        const bufRaw = B.tmp();
        const isBuf = B.tmp();
        B.line(
          `${bufp} = getelementptr inbounds i8, ptr %d, i64 ${this.abiOffset(12, 8)} ; ->buffer`,
        );
        B.line(`${bufRaw} = load i8, ptr ${bufp}`);
        B.line(`${isBuf} = icmp ne i8 ${bufRaw}, 0`);
        const lBuf = B.newLabel("ds.bu");
        const lJoin = B.newLabel("ds.bj");
        B.condBr(isBuf, lBuf, lJoin);
        B.startBlock(lBuf);
        host.declare(`declare ptr @scr_bytes_to_str(ptr, ptr)`);
        const bytes = this.payloadOf(B, "%d", "ptr");
        const enc = host.internLiteral("utf8");
        const txt = B.tmp();
        B.line(`${txt} = call ptr @scr_bytes_to_str(ptr ${bytes}, ptr ${enc})`);
        this.putScrStr(B, "%b", txt);
        B.line(`call void @scr_str_release(ptr ${txt})`);
        B.br(done);
        B.startBlock(lJoin);
        host.declare(`declare ptr @scr_dyn_to_string(ptr, ptr)`);
        const joined = B.tmp();
        B.line(`${joined} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", joined);
        B.line(`call void @scr_str_release(ptr ${joined})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.FUNC)!);
      {
        // Function.prototype.toString: the function's own source text when
        // the program keeps it (a function the program wrote and boxes
        // prints as Node prints it), else the native-code form.
        if (this.fnSourceKept()) {
          host.declare(`declare ptr @scr_dyn_fn_source_text(ptr)`);
          const src = B.tmp();
          B.line(`${src} = call ptr @scr_dyn_fn_source_text(ptr %d)`);
          const kept = B.tmp();
          B.line(`${kept} = icmp ne ptr ${src}, null`);
          const lSource = B.newLabel("ds.fs");
          const lNative = B.newLabel("ds.fn0");
          B.condBr(kept, lSource, lNative);
          B.startBlock(lSource);
          B.line(`call void @scr_jb_puts(ptr %b, ptr ${src})`);
          B.br(done);
          B.startBlock(lNative);
        }
        this.puts(B, "%b", "function ");
        const namep = B.tmp();
        const nm = B.tmp();
        B.line(
          `${namep} = getelementptr inbounds i8, ptr %d, i64 ${this.abiOffset(40, 28)} ; ->v.fn.name`,
        );
        B.line(`${nm} = load ptr, ptr ${namep}`);
        const nn = B.tmp();
        B.line(`${nn} = icmp ne ptr ${nm}, null`);
        const lt = B.newLabel("ds.fn");
        const lj = B.newLabel("ds.fj");
        B.condBr(nn, lt, lj);
        B.startBlock(lt);
        B.line(`call void @scr_jb_puts(ptr %b, ptr ${nm})`);
        B.br(lj);
        B.startBlock(lj);
        this.puts(B, "%b", "() { [native code] }");
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.HANDLE)!);
      {
        host.declare(`declare ptr @scr_dyn_to_string(ptr, ptr)`);
        const s = B.tmp();
        B.line(`${s} = call ptr @scr_dyn_to_string(ptr %d, ptr null)`);
        this.putScrStr(B, "%b", s);
        B.line(`call void @scr_str_release(ptr ${s})`);
        B.br(done);
      }
      B.startBlock(labels.get(DYN_KIND.PROMISE)!);
      // Object.prototype.toString with the Promise @@toStringTag.
      this.puts(B, "%b", "[object Promise]");
      B.br(done);
      B.startBlock(done);
      B.terminate(`ret void`);
      this.defs.push(
        `define internal void @${name}_buf(ptr %b, ptr %d) ${FN_ATTRS} { ; String(unknown), recursive`,
        B.render(),
        `}`,
        ``,
      );
    }

    // The +1 wrapper with the string fast path.
    {
      const B = new BlockBuilder();
      const kd = this.kindOf(B, "%d");
      const isStr = B.tmp();
      B.line(`${isStr} = icmp eq i32 ${kd}, ${DYN_KIND.STR}`);
      const lFast = B.newLabel("ds.f");
      const lSlow = B.newLabel("ds.s");
      B.condBr(isStr, lFast, lSlow);
      B.startBlock(lFast);
      host.declare(`declare ptr @scr_str_retain_v(ptr)`);
      const s = this.payloadOf(B, "%d", "ptr");
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_str_retain_v(ptr ${s})`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lSlow);
      const buf = "%dsb";
      B.entryAllocas.push(`${buf} = alloca %ScrJsonBuf`);
      B.line(`call void @scr_jb_init(ptr ${buf})`);
      B.line(`call void @${name}_buf(ptr ${buf}, ptr %d)`);
      const out = B.tmp();
      B.line(`${out} = call ptr @scr_jb_finish(ptr ${buf})`);
      B.terminate(`ret ptr ${out}`);
      this.defs.push(
        `define internal ptr @${name}(ptr %d) ${FN_ATTRS} { ; String(unknown) -> owned (+1)`,
        B.render(),
        `}`,
        ``,
      );
    }
    this.host.journalBuilt?.();
    return name;
  }

  /* ── caughtToDyn (walkers.ts, ported) ─────────────────────────── */

  /** A catch binding flowing into an `unknown` slot: the typed→unknown
   * deep-copy stance over the exception snapshot's runtime kind. */
  caughtToDynHelper(): string {
    if (this.caughtToDynFn) return this.caughtToDynFn;
    const name = "sc_cd";
    this.caughtToDynFn = name;
    this.host.journalAllocated?.(name, "dyn.caughtToDynHelper", []);
    const host = this.host;
    const B = new BlockBuilder();
    const kp = B.tmp();
    const kd = B.tmp();
    B.line(`${kp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 1`);
    B.line(`${kd} = load i32, ptr ${kp}`);
    const lF64 = B.newLabel("cd.f");
    const lBool = B.newLabel("cd.b");
    const lStr = B.newLabel("cd.s");
    const lObj = B.newLabel("cd.o");
    const lDef = B.newLabel("cd.d");
    // SCR_EXC_F64=1, BOOL=2, STR=3, REF=4 (default), OBJ=5.
    B.terminate(
      `switch i32 ${kd}, label %${lDef} [ i32 1, label %${lF64} i32 2, label %${lBool} i32 3, label %${lStr} i32 5, label %${lObj} ]`,
    );
    B.startBlock(lF64);
    host.declare(`declare ptr @scr_dyn_new_num(double)`);
    {
      const xp = B.tmp();
      const x = B.tmp();
      const r = B.tmp();
      B.line(`${xp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 2`);
      B.line(`${x} = load double, ptr ${xp}`);
      B.line(`${r} = call ptr @scr_dyn_new_num(double ${x})`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lBool);
    host.declare(`declare ptr @scr_dyn_new_bool(i1 zeroext)`);
    {
      const xp = B.tmp();
      const raw = B.tmp();
      const x = B.tmp();
      const r = B.tmp();
      B.line(`${xp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 3`);
      B.line(`${raw} = load i8, ptr ${xp}`);
      B.line(`${x} = trunc i8 ${raw} to i1`);
      B.line(`${r} = call ptr @scr_dyn_new_bool(i1 ${x})`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lStr);
    host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
    {
      const pp = B.tmp();
      const p = B.tmp();
      const r = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 4`);
      B.line(`${p} = load ptr, ptr ${pp}`);
      B.line(`${r} = call ptr @scr_dyn_new_str(ptr ${p}) ; _new_str retains`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lObj);
    host.declare(`declare zeroext i1 @scr_error_is(ptr)`);
    {
      const pp = B.tmp();
      const p = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 4`);
      B.line(`${p} = load ptr, ptr ${pp}`);
      const isErr = B.tmp();
      B.line(`${isErr} = call zeroext i1 @scr_error_is(ptr ${p})`);
      const lErr = B.newLabel("cd.e");
      B.condBr(isErr, lErr, lDef);
      B.startBlock(lErr);
      // The identity-cached crossing (scr_json.c): one error instance,
      // one dyn node — the C walker's arm exactly.
      host.declare(`declare ptr @scr_dyn_from_error(ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_from_error(ptr ${p})`);
      B.terminate(`ret ptr ${r}`);
    }
    B.startBlock(lDef);
    // SCR_EXC_REF: a thrown dyn value passes back BY REFERENCE (identity
    // with every other holder — the dyn adapters discriminate); non-dyn
    // REF and non-Error objects keep the "[object Object]" approximation
    // — truthy, typeof "object", fields unreadable.
    host.declare(`declare ptr @scr_dyn_new_obj()`);
    host.declare(`declare ptr @scr_dyn_retain_v(ptr)`);
    {
      const rfp = B.tmp();
      const rf = B.tmp();
      B.line(`${rfp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 5`);
      B.line(`${rf} = load ptr, ptr ${rfp}`);
      const isDyn = B.tmp();
      B.line(`${isDyn} = icmp eq ptr ${rf}, @scr_dyn_retain_v`);
      const lRef = B.newLabel("cd.r");
      const lPlain = B.newLabel("cd.p");
      B.condBr(isDyn, lRef, lPlain);
      B.startBlock(lRef);
      const pp = B.tmp();
      const p = B.tmp();
      const r = B.tmp();
      B.line(`${pp} = getelementptr inbounds %ScrCaught, ptr %c, i64 0, i32 4`);
      B.line(`${p} = load ptr, ptr ${pp}`);
      B.line(`${r} = call ptr @scr_dyn_retain_v(ptr ${p})`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lPlain);
      const e = B.tmp();
      B.line(`${e} = call ptr @scr_dyn_new_obj()`);
      B.terminate(`ret ptr ${e}`);
    }
    this.defs.push(
      `define internal ptr @${name}(ptr %c) ${FN_ATTRS} { ; caught -> unknown (+1, fresh tree)`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── the keyed read (dynKeyGetHelper, ported) ──────────────────────── */

  /** `sc_dyn_key_get(ptr d, ptr k, i1 opt) -> ptr` — d[k] on a dyn value.
   * Result +1; throws on non-optional nullish receivers. */
  dynComputedKeyGetHelper(): string {
    const name = "sc_dyn_computed_key_get";
    if (this.helperMemo.has(name)) return name;
    this.helperMemo.set(name, name);
    const B = new BlockBuilder();
    const host = this.host;
    this.host.journalAllocated?.(name, "dyn.dynComputedKeyGetHelper", []);
    const stringHelper = this.dynKeyGetHelper();
    host.declare(`declare ptr @scr_dyn_property_key_value(ptr)`);
    host.declare(`declare ptr @scr_dyn_symbol_key_get(ptr, ptr, i1 zeroext)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    const key = B.tmp();
    B.line(`${key} = call ptr @scr_dyn_property_key_value(ptr %key)`);
    const missing = B.tmp();
    B.line(`${missing} = icmp eq ptr ${key}, null`);
    const fail = B.newLabel("kg.fail");
    const dispatch = B.newLabel("kg.dispatch");
    B.condBr(missing, fail, dispatch);
    B.startBlock(fail);
    B.terminate("ret ptr null");
    B.startBlock(dispatch);
    const kind = this.kindOf(B, key);
    const symbol = B.tmp();
    B.line(`${symbol} = icmp eq i32 ${kind}, ${DYN_KIND.SYMBOL}`);
    const sym = B.newLabel("kg.symbol");
    const str = B.newLabel("kg.string");
    B.condBr(symbol, sym, str);
    B.startBlock(sym);
    const sv = B.tmp();
    B.line(`${sv} = call ptr @scr_dyn_symbol_key_get(ptr %d, ptr ${key}, i1 %opt)`);
    B.line(`call void @scr_dyn_release(ptr ${key})`);
    B.terminate(`ret ptr ${sv}`);
    B.startBlock(str);
    const text = this.payloadOf(B, key, "ptr");
    const value = B.tmp();
    B.line(`${value} = call ptr @${stringHelper}(ptr %d, ptr ${text}, i1 %opt)`);
    B.line(`call void @scr_dyn_release(ptr ${key})`);
    B.terminate(`ret ptr ${value}`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %key, i1 zeroext %opt) ${FN_ATTRS} {`,
      B.render(),
      "}",
      "",
    );
    this.host.journalBuilt?.();
    return name;
  }

  dynKeyGetHelper(): string {
    const memoKey = "%dynKeyGet";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_key_get";
    this.dynBuilders.set(memoKey, name);
    this.host.journalAllocated?.(name, "dyn.dynKeyGetHelper", []);
    const host = this.host;
    const B = new BlockBuilder();
    const kd = this.kindOf(B, "%d");
    const kParts = this.strParts(B, "%k");
    const retainUndef = (): void => {
      const u = this.undef(B);
      const r = this.retainDyn(B, u);
      B.terminate(`ret ptr ${r}`);
    };
    // undefined/null receivers: opt answers undefined; otherwise throw
    // Node's TypeError with the key spliced in.
    {
      const isU = B.tmp();
      const isN = B.tmp();
      const unit = B.tmp();
      B.line(`${isU} = icmp eq i32 ${kd}, ${DYN_KIND.UNDEF}`);
      B.line(`${isN} = icmp eq i32 ${kd}, ${DYN_KIND.NULL}`);
      B.line(`${unit} = or i1 ${isU}, ${isN}`);
      const lUnit = B.newLabel("kg.u");
      const lNext = B.newLabel("kg.n");
      B.condBr(unit, lUnit, lNext);
      B.startBlock(lUnit);
      const lOpt = B.newLabel("kg.o");
      const lThrow = B.newLabel("kg.t");
      B.condBr("%opt", lOpt, lThrow);
      B.startBlock(lOpt);
      retainUndef();
      B.startBlock(lThrow);
      host.declare(`declare ptr @scr_str_new(ptr, ${host.sizeType})`);
      host.declare(`declare ptr @scr_str_concat(ptr, ptr)`);
      host.declare(`declare void @scr_str_release(ptr)`);
      host.declare(`declare void @scr_throw_error(i32, ptr)`);
      const baseU = "Cannot read properties of undefined (reading '";
      const baseN = "Cannot read properties of null (reading '";
      const base = B.tmp();
      B.line(`${base} = select i1 ${isU}, ptr ${host.cstr(baseU)}, ptr ${host.cstr(baseN)}`);
      const baseLen = B.tmp();
      B.line(
        `${baseLen} = select i1 ${isU}, ${host.sizeType} ${Buffer.byteLength(baseU)}, ${host.sizeType} ${Buffer.byteLength(baseN)}`,
      );
      const head = B.tmp();
      B.line(`${head} = call ptr @scr_str_new(ptr ${base}, ${host.sizeType} ${baseLen})`);
      const withKey = B.tmp();
      B.line(`${withKey} = call ptr @scr_str_concat(ptr ${head}, ptr %k)`);
      B.line(`call void @scr_str_release(ptr ${head})`);
      const tail = B.tmp();
      B.line(`${tail} = call ptr @scr_str_new(ptr ${host.cstr("')")}, ${host.sizeType} 2)`);
      const msg = B.tmp();
      B.line(`${msg} = call ptr @scr_str_concat(ptr ${withKey}, ptr ${tail})`);
      B.line(`call void @scr_str_release(ptr ${withKey})`);
      B.line(`call void @scr_str_release(ptr ${tail})`);
      B.line(`call void @scr_throw_error(i32 1, ptr ${msg}) ; SCR_ERR_TYPE; takes ownership`);
      B.terminate(`ret ptr null`);
      B.startBlock(lNext);
    }
    {
      const isSymbol = B.tmp();
      B.line(`${isSymbol} = icmp eq i32 ${kd}, ${DYN_KIND.SYMBOL}`);
      const lSymbol = B.newLabel("kg.sym");
      const lNext = B.newLabel("kg.n");
      B.condBr(isSymbol, lSymbol, lNext);
      B.startBlock(lSymbol);
      host.declare(`declare ptr @scr_dyn_symbol_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_symbol_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }
    // Typed stream capsules expose their one cached, refreshed dyn view to
    // ordinary property reads while the capsule itself keeps identity.
    {
      const isTyped = B.tmp();
      B.line(`${isTyped} = icmp eq i32 ${kd}, ${DYN_KIND.TYPED_REF}`);
      const lTyped = B.newLabel("kg.tr");
      const lNext = B.newLabel("kg.n");
      B.condBr(isTyped, lTyped, lNext);
      B.startBlock(lTyped);
      // Live arrays answer `length` and own elements from the native array;
      // rebuilding the snapshot per read would make index loops quadratic.
      host.declare(`declare ptr @scr_dyn_typed_ref_key_get(ptr, ptr)`);
      const fast = B.tmp();
      const hit = B.tmp();
      B.line(`${fast} = call ptr @scr_dyn_typed_ref_key_get(ptr %d, ptr %k)`);
      B.line(`${hit} = icmp ne ptr ${fast}, null`);
      const lFast = B.newLabel("kg.tr.fast");
      const lView = B.newLabel("kg.tr.view");
      B.condBr(hit, lFast, lView);
      B.startBlock(lFast);
      B.terminate(`ret ptr ${fast}`);
      B.startBlock(lView);
      host.declare(`declare ptr @scr_dyn_typed_ref_materialize(ptr)`);
      host.declare(`declare void @scr_dyn_release_v(ptr)`);
      const materialized = B.tmp();
      const r = B.tmp();
      B.line(`${materialized} = call ptr @scr_dyn_typed_ref_materialize(ptr %d)`);
      B.line(`${r} = call ptr @${name}(ptr ${materialized}, ptr %k, i1 %opt)`);
      B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }

    {
      const isProxy = B.tmp();
      B.line(`${isProxy} = icmp eq i32 ${kd}, ${DYN_KIND.PROXY}`);
      const lProxy = B.newLabel("kg.proxy");
      const lNext = B.newLabel("kg.n");
      B.condBr(isProxy, lProxy, lNext);
      B.startBlock(lProxy);
      host.declare(`declare ptr @scr_dyn_proxy_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_proxy_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }

    // OBJ: the own member or the inherited builtin Error constructor.
    {
      const isObj = B.tmp();
      B.line(`${isObj} = icmp eq i32 ${kd}, ${DYN_KIND.OBJ}`);
      const lObj = B.newLabel("kg.ob");
      const lNext = B.newLabel("kg.n");
      B.condBr(isObj, lObj, lNext);
      B.startBlock(lObj);
      host.declare(`declare ptr @scr_dyn_obj_read(ptr, ptr, ${host.sizeType})`);
      const r = B.tmp();
      B.line(
        `${r} = call ptr @scr_dyn_obj_read(ptr %d, ptr ${kParts.data}, ${host.sizeType} ${kParts.len})`,
      );
      // A program's non-constant key (`o[k]`, a Proxy get trap forwarding
      // `t[k]`) that misses answers the Object.prototype member the object
      // inherits, as a constant-key read does. Constant keys on an object
      // read through the site cache instead and never reach this block, and
      // only an undefined read pays the runtime call.
      const lRead = B.newLabel("kg.ob.read");
      const lInherit = B.newLabel("kg.ob.inherit");
      const lMiss = B.newLabel("kg.ob.miss");
      const present = B.tmp();
      B.line(`${present} = icmp ne ptr ${r}, null`);
      B.condBr(present, lRead, lMiss);
      B.startBlock(lRead);
      B.condBr(this.isUndefined(B, r), lInherit, lMiss);
      B.startBlock(lMiss);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lInherit);
      host.declare(`declare ptr @scr_dyn_computed_inherited_read(ptr, ptr, ptr)`);
      const inherited = B.tmp();
      B.line(`${inherited} = call ptr @scr_dyn_computed_inherited_read(ptr %d, ptr %k, ptr ${r})`);
      B.terminate(`ret ptr ${inherited}`);
      B.startBlock(lNext);
    }
    // HANDLE: the tag's modeled properties through the installed ops.
    {
      const isH = B.tmp();
      B.line(`${isH} = icmp eq i32 ${kd}, ${DYN_KIND.HANDLE}`);
      const lH = B.newLabel("kg.h");
      const lNext = B.newLabel("kg.n");
      B.condBr(isH, lH, lNext);
      B.startBlock(lH);
      host.declare(`declare ptr @scr_dyn_handle_key_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_handle_key_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }
    // PROMISE: Promise.prototype.then/catch/finally as function values;
    // every other key is undefined (promises have no own properties).
    {
      const isP = B.tmp();
      B.line(`${isP} = icmp eq i32 ${kd}, ${DYN_KIND.PROMISE}`);
      const lP = B.newLabel("kg.p");
      const lNext = B.newLabel("kg.n");
      B.condBr(isP, lP, lNext);
      B.startBlock(lP);
      host.declare(`declare ptr @scr_dyn_promise_key_get(ptr, ptr)`);
      const r = B.tmp();
      B.line(`${r} = call ptr @scr_dyn_promise_key_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${r}`);
      B.startBlock(lNext);
    }
    // The canonical-index parse, shared by BYTES/ARR/STR: digits only,
    // no leading zero. Leaves (digits, idx).
    const parseIndex = (): { digits: string; idx: string } => {
      const digitsSlot = B.slot();
      const idxSlot = B.slot();
      B.entryAllocas.push(`${digitsSlot} = alloca i1`, `${idxSlot} = alloca ${host.sizeType}`);
      B.line(`store i1 false, ptr ${digitsSlot}`);
      B.line(`store ${host.sizeType} 0, ptr ${idxSlot}`);
      // k->len > 0 && !(k->len > 1 && k->data[0] == '0')
      const nz = B.tmp();
      B.line(`${nz} = icmp ugt ${host.sizeType} ${kParts.len}, 0`);
      const lGo = B.newLabel("kg.ix");
      const lOut = B.newLabel("kg.io");
      B.condBr(nz, lGo, lOut);
      B.startBlock(lGo);
      const multi = B.tmp();
      B.line(`${multi} = icmp ugt ${host.sizeType} ${kParts.len}, 1`);
      const c0 = B.tmp();
      B.line(`${c0} = load i8, ptr ${kParts.data}`);
      const isZero = B.tmp();
      B.line(`${isZero} = icmp eq i8 ${c0}, 48`);
      const leading = B.tmp();
      B.line(`${leading} = and i1 ${multi}, ${isZero}`);
      const lParse = B.newLabel("kg.ip");
      B.condBr(leading, lOut, lParse);
      B.startBlock(lParse);
      B.line(`store i1 true, ptr ${digitsSlot}`);
      this.i64Loop(B, "kg.id", kParts.len, (i) => {
        const cp = B.tmp();
        const c = B.tmp();
        B.line(`${cp} = getelementptr inbounds i8, ptr ${kParts.data}, ${host.sizeType} ${i}`);
        B.line(`${c} = load i8, ptr ${cp}`);
        const lt0 = B.tmp();
        const gt9 = B.tmp();
        B.line(`${lt0} = icmp ult i8 ${c}, 48`);
        B.line(`${gt9} = icmp ugt i8 ${c}, 57`);
        const cur = B.tmp();
        B.line(`${cur} = load ${host.sizeType}, ptr ${idxSlot}`);
        const over = B.tmp();
        B.line(`${over} = icmp ugt ${host.sizeType} ${cur}, ${this.indexMaxDiv10}`);
        const bad0 = B.tmp();
        const bad = B.tmp();
        B.line(`${bad0} = or i1 ${lt0}, ${gt9}`);
        B.line(`${bad} = or i1 ${bad0}, ${over}`);
        const lBad = B.newLabel("kg.ib");
        const lStep = B.newLabel("kg.is");
        B.condBr(bad, lBad, lStep);
        B.startBlock(lBad);
        B.line(`store i1 false, ptr ${digitsSlot}`);
        B.br(lOut);
        B.startBlock(lStep);
        const ten = B.tmp();
        const digit = B.tmp();
        const digitSize = B.tmp();
        const nx = B.tmp();
        B.line(`${ten} = mul ${host.sizeType} ${cur}, 10`);
        B.line(`${digit} = sub i8 ${c}, 48`);
        B.line(`${digitSize} = zext i8 ${digit} to ${host.sizeType}`);
        B.line(`${nx} = add ${host.sizeType} ${ten}, ${digitSize}`);
        B.line(`store ${host.sizeType} ${nx}, ptr ${idxSlot}`);
      });
      B.br(lOut);
      B.startBlock(lOut);
      const digits = B.tmp();
      const idx = B.tmp();
      B.line(`${digits} = load i1, ptr ${digitsSlot}`);
      B.line(`${idx} = load ${host.sizeType}, ptr ${idxSlot}`);
      return { digits, idx };
    };
    const isLength = (): string => {
      host.declare(`declare i32 @memcmp(ptr, ptr, ${host.sizeType})`);
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca i1`);
      B.line(`store i1 false, ptr ${slot}`);
      const len6 = B.tmp();
      B.line(`${len6} = icmp eq ${host.sizeType} ${kParts.len}, 6`);
      const lCmp = B.newLabel("kg.l6");
      const lj = B.newLabel("kg.lj");
      B.condBr(len6, lCmp, lj);
      B.startBlock(lCmp);
      const c = B.tmp();
      const same = B.tmp();
      B.line(
        `${c} = call i32 @memcmp(ptr ${kParts.data}, ptr ${host.cstr("length")}, ${host.sizeType} 6)`,
      );
      B.line(`${same} = icmp eq i32 ${c}, 0`);
      B.line(`store i1 ${same}, ptr ${slot}`);
      B.br(lj);
      B.startBlock(lj);
      const out = B.tmp();
      B.line(`${out} = load i1, ptr ${slot}`);
      return out;
    };
    // Parse once up front (pure), branch per kind below — C parses per
    // branch, but the computation is effect-free and identical.
    const lenHit = isLength();
    const { digits, idx } = parseIndex();
    // BYTES: .length and canonical-index byte reads answer like Node.
    {
      const isB = B.tmp();
      B.line(`${isB} = icmp eq i32 ${kd}, ${DYN_KIND.BYTES}`);
      const lB = B.newLabel("kg.by");
      const lNext = B.newLabel("kg.n");
      B.condBr(isB, lB, lNext);
      B.startBlock(lB);
      host.declare(`declare ptr @scr_dyn_bytes_key_get(ptr, ptr)`);
      const result = B.tmp();
      B.line(`${result} = call ptr @scr_dyn_bytes_key_get(ptr %d, ptr %k)`);
      B.terminate(`ret ptr ${result}`);
      B.startBlock(lNext);
    }
    // FUNC: own props (defineProperties writes), then name/length.
    {
      const isF = B.tmp();
      B.line(`${isF} = icmp eq i32 ${kd}, ${DYN_KIND.FUNC}`);
      const lF = B.newLabel("kg.fn");
      const lNext = B.newLabel("kg.n");
      B.condBr(isF, lF, lNext);
      B.startBlock(lF);
      host.declare(`declare ptr @scr_dyn_fn_get(ptr, ptr, ${host.sizeType})`);
      const m = B.tmp();
      B.line(
        `${m} = call ptr @scr_dyn_fn_get(ptr %d, ptr ${kParts.data}, ${host.sizeType} ${kParts.len})`,
      );
      const has = B.tmp();
      B.line(`${has} = icmp ne ptr ${m}, null`);
      const lHit = B.newLabel("kg.fh");
      const lMiss = B.newLabel("kg.fm");
      B.condBr(has, lHit, lMiss);
      B.startBlock(lHit);
      B.terminate(`ret ptr ${m}`);
      B.startBlock(lMiss);
      retainUndef();
      B.startBlock(lNext);
    }
    // ARR / STR: length + canonical-index element/char reads.
    {
      const isA = B.tmp();
      const isS = B.tmp();
      const either = B.tmp();
      B.line(`${isA} = icmp eq i32 ${kd}, ${DYN_KIND.ARR}`);
      B.line(`${isS} = icmp eq i32 ${kd}, ${DYN_KIND.STR}`);
      B.line(`${either} = or i1 ${isA}, ${isS}`);
      const lAS = B.newLabel("kg.as");
      const lNext = B.newLabel("kg.n");
      B.condBr(either, lAS, lNext);
      B.startBlock(lAS);
      host.declare(`declare double @scr_str_utf16_len(ptr)`);
      host.declare(`declare ptr @scr_dyn_new_num(double)`);
      const lLen = B.newLabel("kg.al");
      const lIdx = B.newLabel("kg.ai");
      B.condBr(lenHit, lLen, lIdx);
      B.startBlock(lLen);
      {
        const lArr = B.newLabel("kg.aa");
        const lStr = B.newLabel("kg.asr");
        B.condBr(isA, lArr, lStr);
        B.startBlock(lArr);
        // The object model build keeps elements past the dense prefix in the
        // array's own property table, so the prefix field is no longer the
        // length. Every other program loads that field, byte for byte as
        // before: the load comes first so the temps it takes keep their
        // numbering.
        const n = host.jsObjectModel?.() ? this.arrLengthOf(B, "%d") : this.lenOf(B, "%d");
        const nd = B.tmp();
        const r = B.tmp();
        B.line(`${nd} = ${sizeToDouble(host.sizeType)} ${host.sizeType} ${n} to double`);
        B.line(`${r} = call ptr @scr_dyn_new_num(double ${nd})`);
        B.terminate(`ret ptr ${r}`);
        B.startBlock(lStr);
        const s = this.payloadOf(B, "%d", "ptr");
        const n2 = B.tmp();
        const r2 = B.tmp();
        B.line(`${n2} = call double @scr_str_utf16_len(ptr ${s})`);
        B.line(`${r2} = call ptr @scr_dyn_new_num(double ${n2})`);
        B.terminate(`ret ptr ${r2}`);
      }
      B.startBlock(lIdx);
      {
        const lTry = B.newLabel("kg.at");
        const lMiss = B.newLabel("kg.am");
        B.condBr(digits, lTry, lMiss);
        B.startBlock(lTry);
        const lArr = B.newLabel("kg.ae");
        const lStr = B.newLabel("kg.ac");
        B.condBr(isA, lArr, lStr);
        B.startBlock(lArr);
        const n = this.lenOf(B, "%d");
        const inR = B.tmp();
        B.line(`${inR} = icmp ult ${host.sizeType} ${idx}, ${n}`);
        const lHit = B.newLabel("kg.ah");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const items = this.itemsOf(B, "%d");
        const e = this.itemAt(B, items, idx);
        const r = this.retainDyn(B, e);
        B.terminate(`ret ptr ${r}`);
        B.startBlock(lStr);
        host.declare(`declare ptr @scr_str_char_at(ptr, double)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        host.declare(`declare void @scr_str_release(ptr)`);
        const s = this.payloadOf(B, "%d", "ptr");
        const n2 = B.tmp();
        B.line(`${n2} = call double @scr_str_utf16_len(ptr ${s})`);
        const idxD = B.tmp();
        B.line(`${idxD} = ${sizeToDouble(host.sizeType)} ${host.sizeType} ${idx} to double`);
        const inR2 = B.tmp();
        B.line(`${inR2} = fcmp olt double ${idxD}, ${n2}`);
        const lHit2 = B.newLabel("kg.ash");
        B.condBr(inR2, lHit2, lMiss);
        B.startBlock(lHit2);
        const ch = B.tmp();
        B.line(`${ch} = call ptr @scr_str_char_at(ptr ${s}, double ${idxD})`);
        const r2 = B.tmp();
        B.line(`${r2} = call ptr @scr_dyn_new_str(ptr ${ch})`);
        B.line(`call void @scr_str_release(ptr ${ch})`);
        B.terminate(`ret ptr ${r2}`);
        B.startBlock(lMiss);
        const lArrNamed = B.newLabel("kg.an");
        const lOther = B.newLabel("kg.ao");
        B.condBr(isA, lArrNamed, lOther);
        B.startBlock(lArrNamed);
        host.declare(`declare ptr @scr_dyn_arr_named_get(ptr, ptr)`);
        const named = B.tmp();
        B.line(`${named} = call ptr @scr_dyn_arr_named_get(ptr %d, ptr %k)`);
        B.terminate(`ret ptr ${named}`);
        B.startBlock(lOther);
        retainUndef();
      }
      B.startBlock(lNext);
    }
    retainUndef();
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ptr %k, i1 zeroext %opt) ${FN_ATTRS} { ; d[k] on dyn`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── destructuring RequireObjectCoercible (ported) ─────────────────── */

  dynDestrCheckHelper(): string {
    const memoKey = "%dynDestrCheck";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_destr_check";
    this.dynBuilders.set(memoKey, name);
    this.host.journalAllocated?.(name, "dyn.dynDestrCheckHelper", []);
    const host = this.host;
    host.declare(`declare void @scr_jb_init(ptr)`);
    host.declare(`declare ptr @scr_jb_finish(ptr)`);
    host.declare(`declare void @scr_jb_puts(ptr, ptr)`);
    host.declare(`declare void @scr_jb_put_str(ptr, ptr)`);
    host.declare(`declare void @scr_throw_error(i32, ptr)`);
    const B = new BlockBuilder();
    const kd = this.kindOf(B, "%d");
    const isU = B.tmp();
    const isN = B.tmp();
    const unit = B.tmp();
    B.line(`${isU} = icmp eq i32 ${kd}, ${DYN_KIND.UNDEF}`);
    B.line(`${isN} = icmp eq i32 ${kd}, ${DYN_KIND.NULL}`);
    B.line(`${unit} = or i1 ${isU}, ${isN}`);
    const lThrow = B.newLabel("ddc.t");
    const lOk = B.newLabel("ddc.o");
    B.condBr(unit, lThrow, lOk);
    B.startBlock(lOk);
    B.terminate(`ret void`);
    B.startBlock(lThrow);
    const buf = "%ddb";
    B.entryAllocas.push(`${buf} = alloca %ScrJsonBuf`);
    B.line(`call void @scr_jb_init(ptr ${buf})`);
    const hasProp = B.tmp();
    B.line(`${hasProp} = icmp ne ptr %firstProp, null`);
    const lProp = B.newLabel("ddc.p");
    const lBare = B.newLabel("ddc.b");
    const lTail = B.newLabel("ddc.e");
    B.condBr(hasProp, lProp, lBare);
    B.startBlock(lProp);
    this.puts(B, buf, "Cannot destructure property '");
    // %firstProp is an interned ScrStr: its byte length bounds the key, so
    // a quoted key holding an embedded NUL keeps every byte in the message.
    B.line(`call void @scr_jb_put_str(ptr ${buf}, ptr %firstProp)`);
    this.puts(B, buf, "' of '");
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr %spell)`);
    this.puts(B, buf, "' as it is ");
    B.br(lTail);
    B.startBlock(lBare);
    this.puts(B, buf, "Cannot destructure '");
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr %spell)`);
    this.puts(B, buf, "' as it is ");
    B.br(lTail);
    B.startBlock(lTail);
    const tail = B.tmp();
    B.line(`${tail} = select i1 ${isU}, ptr ${host.cstr("undefined.")}, ptr ${host.cstr("null.")}`);
    B.line(`call void @scr_jb_puts(ptr ${buf}, ptr ${tail})`);
    const msg = B.tmp();
    B.line(`${msg} = call ptr @scr_jb_finish(ptr ${buf})`);
    B.line(`call void @scr_throw_error(i32 1, ptr ${msg}) ; SCR_ERR_TYPE`);
    B.terminate(`ret void`);
    this.defs.push(
      `define internal void @${name}(ptr %d, ptr %spell, ptr %firstProp) ${FN_ATTRS} { ; destructuring RequireObjectCoercible`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── GetIterator + first-N steps (dynIterNHelper, ported) ──────────── */

  dynIterNHelper(): string {
    const memoKey = "%dynIterN";
    const existing = this.dynBuilders.get(memoKey);
    if (existing) return existing;
    const name = "sc_dyn_iter_n";
    this.dynBuilders.set(memoKey, name);
    this.host.journalAllocated?.(name, "dyn.dynIterNHelper", []);
    const host = this.host;
    host.declare(`declare ptr @scr_dyn_new_arr()`);
    host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
    host.declare(`declare ptr @scr_dyn_new_num(double)`);
    host.declare(`declare void @scr_str_release(ptr)`);
    const B = new BlockBuilder();
    const kd = this.kindOf(B, "%d");
    // Typed stream capsules iterate their cached, refreshed dyn view.
    {
      const isTyped = B.tmp();
      B.line(`${isTyped} = icmp eq i32 ${kd}, ${DYN_KIND.TYPED_REF}`);
      const lTyped = B.newLabel("din.tr");
      const lNext = B.newLabel("din.nt");
      B.condBr(isTyped, lTyped, lNext);
      B.startBlock(lTyped);
      // Compiled generators step through the iterator protocol.
      host.declare(`declare i1 @scr_dyn_iterates_by_protocol(ptr)`);
      host.declare(`declare ptr @scr_dyn_iter_take(ptr, ${host.sizeType}, ptr)`);
      const protocol = B.tmp();
      const lProtocol = B.newLabel("din.pr");
      const lView = B.newLabel("din.vw");
      B.line(`${protocol} = call i1 @scr_dyn_iterates_by_protocol(ptr %d)`);
      B.condBr(protocol, lProtocol, lView);
      B.startBlock(lProtocol);
      const stepped = B.tmp();
      B.line(
        `${stepped} = call ptr @scr_dyn_iter_take(ptr %d, ${host.sizeType} %n, ptr %spelling)`,
      );
      B.terminate(`ret ptr ${stepped}`);
      B.startBlock(lView);
      host.declare(`declare ptr @scr_dyn_typed_ref_materialize(ptr)`);
      host.declare(`declare void @scr_dyn_release_v(ptr)`);
      const materialized = B.tmp();
      const out = B.tmp();
      B.line(`${materialized} = call ptr @scr_dyn_typed_ref_materialize(ptr %d)`);
      B.line(`${out} = call ptr @${name}(ptr ${materialized}, ${host.sizeType} %n, ptr %spelling)`);
      B.line(`call void @scr_dyn_release_v(ptr ${materialized})`);
      B.terminate(`ret ptr ${out}`);
      B.startBlock(lNext);
    }

    const okA = B.tmp();
    const okS = B.tmp();
    const okB = B.tmp();
    const ok01 = B.tmp();
    const ok = B.tmp();
    if (host.jsObjectModel?.()) {
      // An array may keep elements past its dense prefix; the runtime's
      // array iterator reads those through the property table, so arrays
      // take it instead of this helper's item walk.
      B.line(`${okA} = icmp eq i32 0, 1 ; arrays iterate through the runtime`);
    } else {
      B.line(`${okA} = icmp eq i32 ${kd}, ${DYN_KIND.ARR}`);
    }
    B.line(`${okS} = icmp eq i32 ${kd}, ${DYN_KIND.STR}`);
    B.line(`${okB} = icmp eq i32 ${kd}, ${DYN_KIND.BYTES}`);
    B.line(`${ok01} = or i1 ${okA}, ${okS}`);
    B.line(`${ok} = or i1 ${ok01}, ${okB}`);
    const lGo = B.newLabel("din.g");
    const lThrow = B.newLabel("din.t");
    B.condBr(ok, lGo, lThrow);
    // Other iterables step through the iterator protocol; non-iterables
    // throw V8's exact not-iterable TypeError.
    B.startBlock(lThrow);
    host.declare(`declare ptr @scr_dyn_iter_take(ptr, ${host.sizeType}, ptr)`);
    const taken = B.tmp();
    B.line(`${taken} = call ptr @scr_dyn_iter_take(ptr %d, ${host.sizeType} %n, ptr %spelling)`);
    B.terminate(`ret ptr ${taken}`);
    B.startBlock(lGo);
    const out = B.tmp();
    B.line(`${out} = call ptr @scr_dyn_new_arr()`);
    this.i64Loop(B, "din", "%n", (i) => {
      const itemSlot = B.slot();
      B.entryAllocas.push(`${itemSlot} = alloca ptr`);
      const lArr = B.newLabel("din.ia");
      const lBy = B.newLabel("din.ib");
      const lStr = B.newLabel("din.is");
      const lPush = B.newLabel("din.ip");
      const lNotA = B.newLabel("din.na");
      B.condBr(okA, lArr, lNotA);
      B.startBlock(lNotA);
      B.condBr(okB, lBy, lStr);
      // ARR: item = i < len ? retain(items[i]) : retain(undefined)
      B.startBlock(lArr);
      {
        const n = this.lenOf(B, "%d");
        const inR = B.tmp();
        B.line(`${inR} = icmp ult ${host.sizeType} ${i}, ${n}`);
        const lHit = B.newLabel("din.ah");
        const lMiss = B.newLabel("din.am");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const items = this.itemsOf(B, "%d");
        const e = this.itemAt(B, items, i);
        const r = this.retainDyn(B, e);
        B.line(`store ptr ${r}, ptr ${itemSlot}`);
        B.br(lPush);
        B.startBlock(lMiss);
        const u = this.undef(B);
        const r2 = this.retainDyn(B, u);
        B.line(`store ptr ${r2}, ptr ${itemSlot}`);
        B.br(lPush);
      }
      // BYTES: by numeric element.
      B.startBlock(lBy);
      {
        const bts = this.payloadOf(B, "%d", "ptr");
        const blenp = B.tmp();
        const blen = B.tmp();
        B.line(
          `${blenp} = getelementptr inbounds i8, ptr ${bts}, i64 ${this.abiOffset(8, 4)} ; ->len`,
        );
        B.line(`${blen} = load ${host.sizeType}, ptr ${blenp}`);
        const inR = B.tmp();
        B.line(`${inR} = icmp ult ${host.sizeType} ${i}, ${blen}`);
        const lHit = B.newLabel("din.bh");
        const lMiss = B.newLabel("din.bm");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        host.declare(`declare double @scr_bytes_get(ptr, double)`);
        const index = B.tmp();
        const bd = B.tmp();
        const r = B.tmp();
        B.line(`${index} = ${sizeToDouble(host.sizeType)} ${host.sizeType} ${i} to double`);
        B.line(`${bd} = call double @scr_bytes_get(ptr ${bts}, double ${index})`);
        B.line(`${r} = call ptr @scr_dyn_new_num(double ${bd})`);
        B.line(`store ptr ${r}, ptr ${itemSlot}`);
        B.br(lPush);
        B.startBlock(lMiss);
        const u = this.undef(B);
        const r2 = this.retainDyn(B, u);
        B.line(`store ptr ${r2}, ptr ${itemSlot}`);
        B.br(lPush);
      }
      // STR: whole code POINTS (the string iterator, not charAt).
      B.startBlock(lStr);
      {
        host.declare(`declare double @scr_str_utf16_len(ptr)`);
        host.declare(`declare ptr @scr_str_cp_at(ptr, double)`);
        host.declare(`declare ptr @scr_dyn_new_str(ptr)`);
        const s = this.payloadOf(B, "%d", "ptr");
        const len = B.tmp();
        B.line(`${len} = call double @scr_str_utf16_len(ptr ${s})`);
        const atSlot = B.slot();
        const stepSlot = B.slot();
        B.entryAllocas.push(`${atSlot} = alloca double`, `${stepSlot} = alloca ${host.sizeType}`);
        B.line(`store double ${f64Lit(0)}, ptr ${atSlot}`);
        B.line(`store ${host.sizeType} 0, ptr ${stepSlot}`);
        const lc = B.newLabel("din.sc");
        const lb = B.newLabel("din.sb");
        const le = B.newLabel("din.se");
        B.br(lc);
        B.startBlock(lc);
        const st = B.tmp();
        const at = B.tmp();
        const c1 = B.tmp();
        const c2 = B.tmp();
        const cont = B.tmp();
        B.line(`${st} = load ${host.sizeType}, ptr ${stepSlot}`);
        B.line(`${at} = load double, ptr ${atSlot}`);
        B.line(`${c1} = icmp ult ${host.sizeType} ${st}, ${i}`);
        B.line(`${c2} = fcmp olt double ${at}, ${len}`);
        B.line(`${cont} = and i1 ${c1}, ${c2}`);
        B.condBr(cont, lb, le);
        B.startBlock(lb);
        const cp = B.tmp();
        const cpl = B.tmp();
        const at2 = B.tmp();
        B.line(`${cp} = call ptr @scr_str_cp_at(ptr ${s}, double ${at})`);
        B.line(`${cpl} = call double @scr_str_utf16_len(ptr ${cp})`);
        B.line(`${at2} = fadd double ${at}, ${cpl}`);
        B.line(`store double ${at2}, ptr ${atSlot}`);
        B.line(`call void @scr_str_release(ptr ${cp})`);
        const st2 = B.tmp();
        B.line(`${st2} = add ${host.sizeType} ${st}, 1`);
        B.line(`store ${host.sizeType} ${st2}, ptr ${stepSlot}`);
        B.br(lc);
        B.startBlock(le);
        const atF = B.tmp();
        B.line(`${atF} = load double, ptr ${atSlot}`);
        const inR = B.tmp();
        B.line(`${inR} = fcmp olt double ${atF}, ${len}`);
        const lHit = B.newLabel("din.sh");
        const lMiss = B.newLabel("din.sm");
        B.condBr(inR, lHit, lMiss);
        B.startBlock(lHit);
        const cp2 = B.tmp();
        const r = B.tmp();
        B.line(`${cp2} = call ptr @scr_str_cp_at(ptr ${s}, double ${atF})`);
        B.line(`${r} = call ptr @scr_dyn_new_str(ptr ${cp2})`);
        B.line(`call void @scr_str_release(ptr ${cp2})`);
        B.line(`store ptr ${r}, ptr ${itemSlot}`);
        B.br(lPush);
        B.startBlock(lMiss);
        const u = this.undef(B);
        const r2 = this.retainDyn(B, u);
        B.line(`store ptr ${r2}, ptr ${itemSlot}`);
        B.br(lPush);
      }
      B.startBlock(lPush);
      const item = B.tmp();
      B.line(`${item} = load ptr, ptr ${itemSlot}`);
      B.line(`call void @scr_dyn_arr_push(ptr ${out}, ptr ${item}) ; push takes ownership`);
    });
    B.terminate(`ret ptr ${out}`);
    this.defs.push(
      `define internal ptr @${name}(ptr %d, ${host.sizeType} %n, ptr %spelling) ${FN_ATTRS} { ; destructuring GetIterator + N steps`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /* ── the checked-dynamic function boundary (ported) ────────────────── */

  /** The dyn argument spelling of one static value: dyn passes through
   * (+1), funcs box anonymously, everything else rides toDyn. `expr` is
   * BORROWED in every arm. Emits into the given builder. */
  /** A live capsule of a record or array value (+1; the value is
   * borrowed), as `dynFrom` with `liveRef` builds it; null for other
   * types. Every typed value crossing into the dynamic tier this way keeps
   * its identity — a boxed closure's result and a settled promise payload
   * included, so `f()`/`await p` hand out the object the producer holds,
   * as Node does, not a snapshot. A TextEncoder, TextDecoder or
   * StringDecoder record is null too: it boxes as its own handle, which
   * holds the record by reference (toDynHelper). */
  private liveToDyn(B: BlockBuilder, t: IrType, expr: string): string | null {
    const host = this.host;
    const live = boxesAsLiveCapsule(
      t,
      (id) => host.recordsById.get(id),
      (id) => host.unionsById.get(id),
    );
    if (!live) return null;
    if (t.kind === "union") {
      const boxed = B.tmp();
      B.line(`${boxed} = call ptr @${host.liveDynUnionRefAdapter(t)}(ptr ${expr})`);
      return boxed;
    }
    if ((t.kind !== "record" && t.kind !== "array") || !streamTypedRefEligible(t)) return null;
    const key = typeKey(t);
    const adapter = host.liveDynRefAdapter(t);
    const rc = vAdapters(host, t);
    const boxed = B.tmp();
    B.line(
      `${boxed} = call ptr ${typedRefConstructor(host, t)}(ptr ${expr}, ptr ${rc.retain}, ptr ${rc.release}, ptr ${host.cstr(key)}, ${host.sizeType} ${Buffer.byteLength(key, "utf8")}, ptr @${adapter.snapshot}, ptr ${adapter.commit})`,
    );
    for (const line of bindLiveArrayOps(host, adapter, boxed)) B.line(line);
    return boxed;
  }

  /** A static value handed OUT by a container read (a record field a runtime
   * key selects) as a checked-dynamic value (+1; the value is BORROWED): a
   * record, an array or a union holding one boxes as a LIVE capsule of the
   * value itself, the way `dynFrom` with `liveRef` boxes it, so a write
   * through the result reaches the field; every other type converts by
   * value. Reading a keyed field is one object either way in JavaScript. */
  liveReadToDyn(B: BlockBuilder, t: IrType, expr: string): string {
    return this.liveToDyn(B, t, expr) ?? this.toDynExpr(B, t, expr);
  }

  private toDynExpr(B: BlockBuilder, t: IrType, expr: string): string {
    if (t.kind === "dyn") return this.retainDyn(B, expr);
    if (t.kind === "func") {
      const r = B.tmp();
      B.line(`${r} = ${this.unnamedFuncBoxCall(t, expr)}`);
      return r;
    }

    const r = B.tmp();
    B.line(`${r} = call ptr @${this.toDynHelper(t)}(${this.valTy(t)} ${expr})`);
    return r;
  }

  /** One argument of the checked-dynamic function adapter below, as the
   * dyn value the boxed callee receives. A record or array (or a union
   * holding one) crosses as a LIVE capsule of the argument, the way
   * `dynFrom liveRef` boxes it and as every other typed-to-dynamic
   * crossing in Node does: the callee's write through the untyped
   * argument reaches the caller's object, and the two are one object to
   * `===`. A snapshot here would make an array method's callback mutate a
   * copy of an element (`users.forEach((u) => u.age++)`). Every other
   * type keeps the to-dyn spelling. */
  private argumentToDyn(B: BlockBuilder, t: IrType, expr: string): string {
    return this.liveToDyn(B, t, expr) ?? this.toDynExpr(B, t, expr);
  }

  /** The call thunk for one closure signature: validate each dyn arg
   * into the declared param type, call through the closure, convert the
   * result back to a dyn value (+1). */
  dynFuncThunkHelper(t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = this.dynFuncThunks.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dfk_", key);
    this.dynFuncThunks.set(key, name);
    this.host.journalAllocated?.(name, "dyn.dynFuncThunkHelper", [t]);
    const host = this.host;
    const B = new BlockBuilder();
    const argNames: string[] = [];
    const typedRest = t.rest === true && t.restAbi === "typed";
    const packTail = (start: number): string => {
      host.declare(`declare ptr @scr_dyn_new_arr()`);
      host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
      const packed = B.tmp();
      B.line(`${packed} = call ptr @scr_dyn_new_arr()`);
      const riSlot = B.slot();
      B.entryAllocas.push(`${riSlot} = alloca ${host.sizeType}`);
      B.line(`store ${host.sizeType} ${start}, ptr ${riSlot}`);
      const lc = B.newLabel("dfk.rc");
      const lb = B.newLabel("dfk.rb");
      const le = B.newLabel("dfk.re");
      B.br(lc);
      B.startBlock(lc);
      const ri = B.tmp();
      const cont = B.tmp();
      B.line(`${ri} = load ${host.sizeType}, ptr ${riSlot}`);
      B.line(`${cont} = icmp ult ${host.sizeType} ${ri}, %argc`);
      B.condBr(cont, lb, le);
      B.startBlock(lb);
      const ap = B.tmp();
      const av = B.tmp();
      B.line(`${ap} = getelementptr inbounds ptr, ptr %args, ${host.sizeType} ${ri}`);
      B.line(`${av} = load ptr, ptr ${ap}`);
      const rv = this.retainDyn(B, av);
      B.line(`call void @scr_dyn_arr_push(ptr ${packed}, ptr ${rv})`);
      const ri2 = B.tmp();
      B.line(`${ri2} = add ${host.sizeType} ${ri}, 1`);
      B.line(`store ${host.sizeType} ${ri2}, ptr ${riSlot}`);
      B.br(lc);
      B.startBlock(le);
      return packed;
    };
    t.params.forEach((p, i) => {
      if (typedRest && i === t.params.length - 1) {
        const packed = packTail(i);
        const a = B.tmp();
        B.line(`${a} = call ${this.valTy(p)} @${this.dynCheckHelper(p)}(ptr ${packed}, ptr null)`);
        host.declare(`declare void @scr_dyn_release(ptr)`);
        B.line(`call void @scr_dyn_release(ptr ${packed})`);
        this.pendingBail(
          B,
          "dfk.rest",
          () => {
            t.params.slice(0, i).forEach((q, j) => {
              if (isRefCounted(q)) B.line(`call void ${releaseSym(host, q)}(ptr ${argNames[j]})`);
            });
          },
          "ptr null",
          p,
          a,
          true,
        );
        argNames.push(a);
        return;
      }
      // JS arity: a missing argument IS the undefined dyn value.
      const adSlot = B.slot();
      B.entryAllocas.push(`${adSlot} = alloca ptr`);
      const has = B.tmp();
      B.line(`${has} = icmp ult ${host.sizeType} ${i}, %argc`);
      const lHas = B.newLabel("dfk.h");
      const lMiss = B.newLabel("dfk.m");
      const lj = B.newLabel("dfk.j");
      B.condBr(has, lHas, lMiss);
      B.startBlock(lHas);
      const ap = B.tmp();
      const av = B.tmp();
      B.line(`${ap} = getelementptr inbounds ptr, ptr %args, ${host.sizeType} ${i}`);
      B.line(`${av} = load ptr, ptr ${ap}`);
      B.line(`store ptr ${av}, ptr ${adSlot}`);
      B.br(lj);
      B.startBlock(lMiss);
      const u = this.undef(B);
      B.line(`store ptr ${u}, ptr ${adSlot}`);
      B.br(lj);
      B.startBlock(lj);
      const ad = B.tmp();
      B.line(`${ad} = load ptr, ptr ${adSlot}`);
      if (p.kind === "dyn") {
        argNames.push(this.retainDyn(B, ad));
      } else {
        const pathSlot = B.slot();
        B.entryAllocas.push(`${pathSlot} = alloca %ScrDynPath`);
        const pp = B.tmp();
        const kp2 = B.tmp();
        const ip = B.tmp();
        B.line(`${pp} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 0`);
        B.line(`store ptr null, ptr ${pp}`);
        B.line(`${kp2} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 1`);
        B.line(`store ptr null, ptr ${kp2}`);
        B.line(`${ip} = getelementptr inbounds %ScrDynPath, ptr ${pathSlot}, i64 0, i32 2`);
        B.line(`store ${host.sizeType} ${i}, ptr ${ip}`);
        let a: string;
        if (p.kind === "record") {
          a = this.checkedRecordConversion(B, p, ad, pathSlot);
        } else {
          a = B.tmp();
          B.line(
            `${a} = call ${this.valTy(p)} @${this.dynCheckHelper(p)}(ptr ${ad}, ptr ${pathSlot})`,
          );
        }
        this.pendingBail(
          B,
          "dfk",
          () => {
            t.params.slice(0, i).forEach((q, j) => {
              if (isRefCounted(q)) B.line(`call void ${releaseSym(host, q)}(ptr ${argNames[j]})`);
            });
          },
          "ptr null",
          p,
          a,
          true,
        );
        // Declaration-typed boundary programs: an argument package code
        // passes keeps its identity (scr_dyn_decl_adopt).
        const capsule = this.host.declBoundary?.() === true ? this.liveToDyn(B, p, a) : null;
        if (capsule !== null) {
          host.declare(`declare void @scr_dyn_decl_adopt(ptr, ptr)`);
          host.declare(`declare void @scr_dyn_release(ptr)`);
          B.line(`call void @scr_dyn_decl_adopt(ptr ${ad}, ptr ${capsule})`);
          B.line(`call void @scr_dyn_release(ptr ${capsule})`);
          this.pendingBail(
            B,
            "dfk.adopt",
            () => {
              t.params.slice(0, i + 1).forEach((q, j) => {
                const name = j === i ? a : argNames[j];
                if (isRefCounted(q)) B.line(`call void ${releaseSym(host, q)}(ptr ${name})`);
              });
            },
            "ptr null",
          );
        }
        argNames.push(a);
      }
    });
    // VARIADIC (rest-marked) signatures: one extra trailing dyn-array
    // param carries the call's arguments — all of them for an
    // `argumentsAll` value, the surplus ones otherwise. A typed rest array
    // is one of `params`, so an `argumentsAll` value that has one carries
    // the hidden array after it.
    const rest = !t.rest
      ? null
      : typedRest
        ? t.argumentsAll === true
          ? packTail(0)
          : null
        : packTail(t.argumentsAll === true ? 0 : t.params.length);
    // The closure CONSUMES its params (+1 each moved in).
    const fnp = B.tmp();
    const fn = B.tmp();
    B.line(`${fnp} = getelementptr inbounds %ScrClosure, ptr %c, i64 0, i32 1`);
    B.line(`${fn} = load ptr, ptr ${fnp}`);
    const retTy = t.ret.kind === "void" ? "void" : this.valTy(t.ret);
    const callArgs = [
      `ptr %c`,
      ...t.params.map((p, i) => `${this.valTy(p)} ${argNames[i]}`),
      ...(rest !== null ? [`ptr ${rest}`] : []),
    ].join(", ");
    if (t.ret.kind === "void") {
      B.line(`call void ${fn}(${callArgs})`);
      this.pendingBail(B, "dfkr", () => {}, "ptr null");
      const u = this.undef(B);
      const r = this.retainDyn(B, u);
      B.terminate(`ret ptr ${r}`);
    } else if (t.ret.kind === "dyn") {
      const r = B.tmp();
      B.line(`${r} = call ptr ${fn}(${callArgs})`);
      this.pendingBail(B, "dfkr", () => {}, "ptr null", t.ret, r, true);
      B.terminate(`ret ptr ${r}`);
    } else {
      const r = B.tmp();
      B.line(`${r} = call ${retTy} ${fn}(${callArgs})`);
      this.pendingBail(B, "dfkr", () => {}, "ptr null", t.ret, r, true);
      // A record or array result crosses the way `dynFrom liveRef` boxes
      // one — a LIVE capsule of the closure's own object — so the caller's
      // `() => shared` through an untyped slot still answers `shared`
      // (`(r as Row) === shared`), as Node does. Everything else keeps the
      // to-dyn spelling (handles box by reference there already).
      const out = this.liveToDyn(B, t.ret, r) ?? this.toDynExpr(B, t.ret, r);
      if (isRefCounted(t.ret)) B.line(`call void ${releaseSym(host, t.ret)}(ptr ${r})`);
      B.terminate(`ret ptr ${out}`);
    }
    this.defs.push(
      `define internal ptr @${name}(ptr %c, ptr %args, ${host.sizeType} %argc) ${FN_ATTRS} { ; dyn call thunk for ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /** `sc_jt_<n>(ptr c, ptr args, size argc) -> ptr`, a function value's
   * jsval entry (ScrDynJsEntry) into a closure's jsval body `target`
   * (IrFunction.jsEntry, 64-bit targets): passes each argument word to the
   * body, a missing one as undefined and a dyn parameter's boxed, and
   * returns the body's result as an owned word. Like the closure's own
   * entry, the body consumes its arguments. With an exception pending the
   * result is undefined. */
  jsEntryThunk(target: string, params: readonly IrType[], ret: IrType): string {
    const existing = this.jsEntryThunks.get(target);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_jt_", target);
    this.jsEntryThunks.set(target, name);
    this.host.journalAllocated?.(name, "dyn.jsEntryThunk", [target, params, ret]);
    const host = this.host;
    const B = new BlockBuilder();
    const undefinedWord = `inttoptr (i64 ${JS_BITS.undefined} to ptr)`;
    const args = params.map((p, i) => {
      const slot = B.slot();
      B.entryAllocas.push(`${slot} = alloca ptr`);
      B.line(`store ptr ${undefinedWord}, ptr ${slot}`);
      const has = B.tmp();
      B.line(`${has} = icmp ult ${host.sizeType} ${i}, %argc`);
      const lHas = B.newLabel("jt.h");
      const lj = B.newLabel("jt.j");
      B.condBr(has, lHas, lj);
      B.startBlock(lHas);
      const ap = B.tmp();
      const av = B.tmp();
      B.line(`${ap} = getelementptr inbounds ptr, ptr %args, ${host.sizeType} ${i}`);
      B.line(`${av} = load ptr, ptr ${ap}`);
      B.line(`store ptr ${av}, ptr ${slot}`);
      B.br(lj);
      B.startBlock(lj);
      const word = B.tmp();
      B.line(`${word} = load ptr, ptr ${slot}`);
      const owned = B.tmp();
      if (p.kind === "jsval") {
        host.declare(`declare ptr @scr_js_retain(ptr)`);
        B.line(`${owned} = call ptr @scr_js_retain(ptr ${word})`);
      } else if (p.kind === "dyn") {
        host.declare(`declare ptr @scr_js_to_dyn_borrow(ptr)`);
        B.line(`${owned} = call ptr @scr_js_to_dyn_borrow(ptr ${word})`);
      } else {
        throw new InternalCompilerError(`llvm emitter bug: jsval entry parameter ${p.kind}`);
      }
      return `ptr ${owned}`;
    });
    const callArgs = [`ptr %c`, ...args].join(", ");
    if (ret.kind === "void") {
      B.line(`call void @${target}(${callArgs})`);
      this.pendingBail(B, "jtr", () => {}, `ptr ${undefinedWord}`);
      B.terminate(`ret ptr ${undefinedWord}`);
    } else {
      const r = B.tmp();
      B.line(`${r} = call ${this.valTy(ret)} @${target}(${callArgs})`);
      this.pendingBail(B, "jtr", () => {}, `ptr ${undefinedWord}`, ret, r, true);
      if (ret.kind === "jsval") {
        B.terminate(`ret ptr ${r}`);
      } else if (ret.kind === "f64") {
        const raw = B.tmp();
        const nan = B.tmp();
        const bits = B.tmp();
        const word = B.tmp();
        B.line(`${raw} = bitcast double ${r} to i64`);
        B.line(`${nan} = fcmp uno double ${r}, ${r}`);
        B.line(`${bits} = select i1 ${nan}, i64 ${JS_BITS.canonicalNan}, i64 ${raw}`);
        B.line(`${word} = inttoptr i64 ${bits} to ptr`);
        B.terminate(`ret ptr ${word}`);
      } else if (ret.kind === "bool") {
        const bits = B.tmp();
        const word = B.tmp();
        B.line(`${bits} = select i1 ${r}, i64 ${JS_BITS.true}, i64 ${JS_BITS.false}`);
        B.line(`${word} = inttoptr i64 ${bits} to ptr`);
        B.terminate(`ret ptr ${word}`);
      } else {
        // dyn, or a typed result boxed as the closure's own entry would.
        const d = ret.kind === "dyn" ? r : this.toDynExpr(B, ret, r);
        if (ret.kind !== "dyn" && isRefCounted(ret))
          B.line(`call void ${releaseSym(host, ret)}(ptr ${r})`);
        host.declare(`declare ptr @scr_js_from_dyn(ptr)`);
        const word = B.tmp();
        B.line(`${word} = call ptr @scr_js_from_dyn(ptr ${d})`);
        B.terminate(`ret ptr ${word}`);
      }
    }
    this.defs.push(
      `define internal ptr @${name}(ptr %c, ptr %args, ${host.sizeType} %argc) ${FN_ATTRS} { ; jsval entry into ${llvmCommentText(target)}`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  private closureNames: { symbol: string; count: number } | null | undefined;

  /** The module's closure-name lookup, `sc_closure_name(closure)`: a
   * binary search of a table of `{ ptr entry, ptr name }` rows for the
   * closure's entry point (an adapter's root's, ScrClosure.identity), null
   * when it has no row. Entry addresses are link-time values, so the
   * lookup's first call sorts the rows by address; every call then costs
   * the same few compares whether or not the closure has a name, however
   * many named functions the module has. The rows are distinct functions,
   * so no two keys are equal. Defined on first use; null when no named
   * function becomes a closure. */
  private closureNameTable(): { symbol: string; count: number } | null {
    if (this.closureNames !== undefined) return this.closureNames;
    this.closureNames = this.entryLookupTable(
      "sc_closure_names",
      "sc_closure_name",
      "closure-name",
      "the JavaScript name of a closure's function",
      (this.host.closureNames?.() ?? []).map((e) => ({
        entry: e.entry,
        value: this.host.cstr(e.name),
      })),
    );
    return this.closureNames;
  }

  private closureSources: { symbol: string; count: number } | null | undefined;

  /** The module's function-source lookup, `sc_closure_source(closure)`: the
   * closure-name lookup over the source text Function.prototype.toString
   * prints for the function (function-source-text.ts). The runtime asks for
   * a boxed function's text through it (scr_dyn_fn_source_install), so a
   * function whose closure the module boxes answers with its text however
   * that closure was boxed. Defined on first use; null when no function
   * keeps its text. */
  fnSourceTable(): { symbol: string; count: number } | null {
    if (this.closureSources !== undefined) return this.closureSources;
    this.closureSources = this.entryLookupTable(
      "sc_closure_sources",
      "sc_closure_source",
      "function-source",
      "the source text a closure's function prints",
      (this.host.closureSources?.() ?? []).map((e) => ({
        entry: e.entry,
        value: this.host.cstr(e.text),
      })),
    );
    return this.closureSources;
  }

  /** Whether the module keeps any function's source text (fnSourceTable). */
  fnSourceKept(): boolean {
    return (this.host.closureSources?.() ?? []).length > 0;
  }

  /** A binary search of `{ ptr entry, ptr value }` rows for a closure's
   * entry point (an adapter's root's, ScrClosure.identity), shared by the
   * closure-name and function-source lookups. Entry addresses are link-time
   * values, so the lookup's first call sorts the rows by address; every
   * call then costs the same few compares, however many rows the module
   * has. The rows are distinct functions, so no two keys are equal. Null
   * with no rows. */
  private entryLookupTable(
    table: string,
    symbol: string,
    what: string,
    description: string,
    entries: readonly { entry: string; value: string }[],
  ): { symbol: string; count: number } | null {
    if (entries.length === 0) return null;
    const host = this.host;
    const S = host.sizeType;
    const sorted = `${table}_sorted`;
    const count = entries.length;
    const rows = `[${count} x { ptr, ptr }]`;
    // The table and its run-once guard are module state: per thread where
    // the module's globals are, so no thread reads rows another is sorting.
    const storage = host.threadLocalState === true ? "thread_local " : "";
    host.declare(`declare void @qsort(ptr, ${S}, ${S}, ptr)`);
    this.defs.push(
      `@${table} = internal ${storage}global ${rows} [${entries
        .map((e) => `{ ptr, ptr } { ptr @${e.entry}, ptr ${e.value} }`)
        .join(", ")}]`,
      `@${sorted} = internal ${storage}global i1 false`,
      ``,
      `define internal i32 @${symbol}_order(ptr %a, ptr %b) ${FN_ATTRS} { ; orders two ${llvmCommentText(what)} rows by entry address`,
      `entry:`,
      `  %x = load ptr, ptr %a`,
      `  %y = load ptr, ptr %b`,
      `  %above = icmp ugt ptr %x, %y`,
      `  %below = icmp ult ptr %x, %y`,
      `  %up = zext i1 %above to i32`,
      `  %down = zext i1 %below to i32`,
      `  %order = sub i32 %up, %down`,
      `  ret i32 %order`,
      `}`,
      ``,
      `define internal void @${table}_sort() cold noinline ${FN_ATTRS} { ; sorts the ${llvmCommentText(what)} rows by entry address, once`,
      `entry:`,
      `  call void @qsort(ptr @${table}, ${S} ${count}, ${S} ptrtoint (ptr getelementptr ({ ptr, ptr }, ptr null, i32 1) to ${S}), ptr @${symbol}_order)`,
      `  store i1 true, ptr @${sorted}`,
      `  ret void`,
      `}`,
      ``,
      `define internal ptr @${symbol}(ptr %v) ${FN_ATTRS} { ; ${llvmCommentText(description)}`,
      `entry:`,
      `  %idp = getelementptr inbounds %ScrClosure, ptr %v, i64 0, i32 6`,
      `  %id = load ptr, ptr %idp`,
      `  %own = icmp eq ptr %id, null`,
      `  %root = select i1 %own, ptr %v, ptr %id`,
      `  %fnp = getelementptr inbounds %ScrClosure, ptr %root, i64 0, i32 1`,
      `  %fn = load ptr, ptr %fnp`,
      `  %ready = load i1, ptr @${sorted}`,
      `  br i1 %ready, label %loop, label %sort`,
      `sort:`,
      `  call void @${table}_sort()`,
      `  br label %loop`,
      // The last row at or below the entry is in [%lo, %lo + %n).
      `loop:`,
      `  %lo = phi ${S} [ 0, %entry ], [ 0, %sort ], [ %at, %loop ]`,
      `  %n = phi ${S} [ ${count}, %entry ], [ ${count}, %sort ], [ %rest, %loop ]`,
      `  %half = lshr ${S} %n, 1`,
      `  %mid = add ${S} %lo, %half`,
      `  %mp = getelementptr inbounds ${rows}, ptr @${table}, i64 0, ${S} %mid, i32 0`,
      `  %m = load ptr, ptr %mp`,
      `  %le = icmp ule ptr %m, %fn`,
      `  %at = select i1 %le, ${S} %mid, ${S} %lo`,
      `  %rest = sub ${S} %n, %half`,
      `  %more = icmp ugt ${S} %rest, 1`,
      `  br i1 %more, label %loop, label %test`,
      `test:`,
      `  %ep = getelementptr inbounds ${rows}, ptr @${table}, i64 0, ${S} %at, i32 0`,
      `  %e = load ptr, ptr %ep`,
      `  %hit = icmp eq ptr %e, %fn`,
      `  br i1 %hit, label %found, label %none`,
      `found:`,
      `  %np = getelementptr inbounds ${rows}, ptr @${table}, i64 0, ${S} %at, i32 1`,
      `  %name = load ptr, ptr %np`,
      `  ret ptr %name`,
      `none:`,
      `  ret ptr null`,
      `}`,
      ``,
    );
    return { symbol, count };
  }

  private readonly unnamedFuncBoxes = new Map<string, string>();

  /** `sc_dfu_<n>(ptr closure) -> ptr`: the box of a function value with no
   * static name (one inside a record, array or other value being
   * converted), named from the module's closure-name table. The plain box
   * when no named function becomes a closure. */
  unnamedFuncBoxHelper(t: IrType & { kind: "func" }): string | null {
    if ((this.host.closureNames?.() ?? []).length === 0) return null;
    const box = this.dynFuncBoxHelper(t);
    const key = typeKey(t);
    const existing = this.unnamedFuncBoxes.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dfu_", key);
    this.unnamedFuncBoxes.set(key, name);
    this.host.journalAllocated?.(name, "dyn.unnamedFuncBoxHelper", [t]);
    // The first box defines the table and its lookup.
    const table = this.closureNameTable()!;
    this.defs.push(
      `define internal ptr @${name}(ptr %v) ${FN_ATTRS} { ; box ${llvmCommentText(key)} into dyn with its own name`,
      `entry:`,
      `  %n = call ptr @${table.symbol}(ptr %v)`,
      `  %r = call ptr @${box}(ptr %v, ptr %n)`,
      `  ret ptr %r`,
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /** The call that boxes the function value `value` of type `t` without a
   * static name (unnamedFuncBoxHelper). */
  unnamedFuncBoxCall(t: IrType & { kind: "func" }, value: string): string {
    const named = this.unnamedFuncBoxHelper(t);
    return named === null
      ? `call ptr @${this.dynFuncBoxHelper(t)}(ptr ${value}, ptr null)`
      : `call ptr @${named}(ptr ${value})`;
  }

  /** The box builder dynFrom emits for one closure signature. */
  dynFuncBoxHelper(t: IrType & { kind: "func" }): string {
    const key = typeKey(t);
    const existing = this.dynFuncBoxes.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dfb_", key);
    this.dynFuncBoxes.set(key, name);
    this.host.journalAllocated?.(name, "dyn.dynFuncBoxHelper", [t]);
    const host = this.host;
    const thunk = this.dynFuncThunkHelper(t);
    host.declare(`declare ptr @scr_closure_retain_v(ptr)`);
    host.declare(`declare ptr @scr_dyn_new_func(ptr, ptr, i32, ptr, ptr)`);
    const sigLit = host.cstr(key);
    // A closure of this signature with a jsval body gets the function
    // value's jsval entry, however the value is boxed: the closure's
    // entry pointer names it.
    const entries =
      t.rest === true
        ? []
        : (host.jsEntryClosures?.() ?? []).filter(
            (c) =>
              c.params.length === t.params.length &&
              c.params.every((p, i) => typeKey(p) === typeKey(t.params[i]!)) &&
              typeKey(c.ret) === typeKey(t.ret),
          );
    const register: string[] = [];
    if (entries.length > 0) {
      host.declare(`declare void @scr_dyn_func_set_js(ptr, ptr, ptr)`);
      register.push(
        `  %fnp = getelementptr inbounds %ScrClosure, ptr %c, i64 0, i32 1`,
        `  %fn = load ptr, ptr %fnp`,
      );
      entries.forEach((c, i) => {
        const jsEntry = this.jsEntryThunk(c.body, c.bodyParams, c.bodyRet);
        register.push(
          `  %is${i} = icmp eq ptr %fn, @${c.closure}`,
          `  br i1 %is${i}, label %set${i}, label %next${i}`,
          `set${i}:`,
          `  call void @scr_dyn_func_set_js(ptr %r, ptr @${thunk}, ptr @${jsEntry})`,
          `  ret ptr %r`,
          `next${i}:`,
        );
      });
    }
    // A view of this signature that stands for a function an untyped
    // caller must reach (IrFunction.boxesSource) boxes as that function:
    // captures[0] of a view is the box of what it forwards to (viewSource).
    const views =
      t.rest === true
        ? []
        : (host.boxedViews?.() ?? []).filter(
            (view) =>
              view.params.length === t.params.length &&
              view.params.every((p, i) => typeKey(p) === typeKey(t.params[i]!)) &&
              typeKey(view.ret) === typeKey(t.ret),
          );
    const through: string[] = [];
    if (views.length > 0) {
      through.push(
        `  %vfnp = getelementptr inbounds %ScrClosure, ptr %v, i64 0, i32 1`,
        `  %vfn = load ptr, ptr %vfnp`,
      );
      views.forEach((view, i) => {
        const source = this.dynFuncBoxHelper(view.source);
        through.push(
          `  %view${i} = icmp eq ptr %vfn, @${view.closure}`,
          `  br i1 %view${i}, label %source${i}, label %own${i}`,
          `source${i}:`,
          `  %caps${i} = getelementptr %ScrClosure, ptr %v, i64 1 ; caps`,
          `  %box${i} = load ptr, ptr %caps${i}`,
          `  %slot${i} = getelementptr inbounds %ScrBox, ptr %box${i}, i64 0, i32 5`,
          `  %fn${i} = load ptr, ptr %slot${i}`,
          `  %boxed${i} = call ptr @${source}(ptr %fn${i}, ptr %fname)`,
          `  ret ptr %boxed${i}`,
          `own${i}:`,
        );
      });
    }
    this.defs.push(
      `define internal ptr @${name}(ptr %v, ptr %fname) ${FN_ATTRS} { ; box ${llvmCommentText(key)} into dyn`,
      `entry:`,
      ...through,
      `  %c = call ptr @scr_closure_retain_v(ptr %v)`,
      `  %r = call ptr @scr_dyn_new_func(ptr %c, ptr @${thunk}, i32 ${t.params.length - (t.restAbi === "typed" ? 1 : 0)}, ptr ${sigLit}, ptr %fname)`,
      ...register,
      `  ret ptr %r`,
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /** `sc_dml_<n>(ptr c, ptr message) -> i1`, the typed message entry of a
   * closure registered as a 'message' listener (ScrDynMessageListener):
   * builds the closure's parameter from the message's nodes and calls the
   * closure. It answers false, without calling it, when the message does
   * not have the parameter's exact layout, and the listener then runs
   * through its thunk on the decoded message, as before. Null when the
   * signature's parameter has no message reader (messageReadable). */
  messageListenerHelper(t: IrType & { kind: "func" }): string | null {
    const key = typeKey(t);
    const existing = this.messageListeners.get(key);
    if (existing !== undefined) return existing;
    const param = t.params[0];
    const supported =
      t.params.length === 1 &&
      t.rest !== true &&
      param !== undefined &&
      (t.ret.kind === "void" || t.ret.kind === "f64" || t.ret.kind === "bool") &&
      this.messageReadable(param, new Set());
    if (!supported) {
      // A signature without an entry still takes a number.
      this.messageListeners.set(key, null);
      this.host.journalAllocated?.("", "dyn.messageListenerHelper", [t]);
      this.host.journalBuilt?.();
      return null;
    }
    const name = this.host.contentSymbol("sc_dml_", key);
    this.messageListeners.set(key, name);
    this.host.journalAllocated?.(name, "dyn.messageListenerHelper", [t]);
    const B = new BlockBuilder();
    B.entryAllocas.push(`%fail = alloca i1`);
    B.line(`store i1 false, ptr %fail`);
    const value = B.tmp();
    B.line(
      `${value} = call ${this.valTy(param)} @${this.messageReaderHelper(param)}(ptr %m, ${this.host.sizeType} 0, ptr %fail)`,
    );
    const failed = B.tmp();
    B.line(`${failed} = load i1, ptr %fail`);
    const lMiss = B.newLabel("dml.miss");
    const lCall = B.newLabel("dml.call");
    B.condBr(failed, lMiss, lCall);
    B.startBlock(lMiss);
    B.terminate(`ret i1 false`);
    B.startBlock(lCall);
    // The closure consumes its parameter; a pending exception stays for
    // the emitter, as after the thunk.
    const fnp = B.tmp();
    const fn = B.tmp();
    B.line(`${fnp} = getelementptr inbounds %ScrClosure, ptr %c, i64 0, i32 1`);
    B.line(`${fn} = load ptr, ptr ${fnp}`);
    const args = `ptr %c, ${this.valTy(param)} ${value}`;
    if (t.ret.kind === "void") B.line(`call void ${fn}(${args})`);
    else B.line(`${B.tmp()} = call ${this.valTy(t.ret)} ${fn}(${args})`);
    B.terminate(`ret i1 true`);
    this.defs.push(
      `define internal zeroext i1 @${name}(ptr %c, ptr %m) ${FN_ATTRS} { ; message entry for ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /** Whether a message reader can build T: numbers, booleans and strings;
   * records of them with only declared fields, none of union type; and
   * boxed unions of those arms and null or undefined without a literal
   * discriminator, with at most one number, boolean and string arm. */
  private messageReadable(t: IrType, seen: Set<string>): boolean {
    switch (t.kind) {
      case "f64":
      case "bool":
      case "string":
        return true;
      case "record": {
        const shape = this.host.recordsById.get(t.shapeId);
        if (!shape || shape.tuple || shape.indexValue || shape.fields.length === 0) return false;
        if (seen.has(t.shapeId) || this.isRecursiveShape(t)) return false;
        seen.add(t.shapeId);
        const readable = shape.fields.every(
          (f) =>
            !f.name.startsWith("%") &&
            f.type.kind !== "union" &&
            llFieldType(f.type, this.host.inlineUnions.record(f.type)) !== INLINE_UNION_FIELD &&
            this.messageReadable(f.type, seen),
        );
        seen.delete(t.shapeId);
        return readable;
      }
      case "union": {
        const def = this.host.unionsById.get(t.unionId);
        // A discriminated union's checked conversion also tests the arm's
        // literal discriminator, which the readers do not.
        if (!def || def.discriminant || this.host.nullableUnions.has(t.unionId)) return false;
        const scalars = new Set<string>();
        for (const arm of def.arms) {
          if (arm.kind === "nullT" || arm.kind === "undefinedT") continue;
          if (arm.kind === "f64" || arm.kind === "bool" || arm.kind === "string") {
            if (scalars.has(arm.kind)) return false;
            scalars.add(arm.kind);
            continue;
          }
          if (arm.kind !== "record" || !this.messageReadable(arm, seen)) return false;
        }
        return true;
      }
      default:
        return false;
    }
  }

  /** `sc_dmr_<n>(ptr message, size node, ptr fail) -> T`: T (+1) built
   * from a message node, for a type messageReadable accepts. Sets *fail
   * and returns a dummy when the node does not have T's layout: the arm
   * the checked conversion would choose, a record's declared keys in
   * declaration order and no others. */
  private messageReaderHelper(t: IrType): string {
    const key = typeKey(t);
    const existing = this.messageReaders.get(key);
    if (existing) return existing;
    const name = this.host.contentSymbol("sc_dmr_", key);
    this.messageReaders.set(key, name);
    this.host.journalAllocated?.(name, "dyn.messageReaderHelper", [t]);
    const host = this.host;
    const S = host.sizeType;
    if (t.kind !== "record") host.declare(`declare i32 @scr_message_kind(ptr, ${S})`);
    const retTy = this.valTy(t);
    const dummy = retTy === "double" ? f64Lit(0) : retTy === "i1" ? "false" : "null";
    const B = new BlockBuilder();
    const lFail = B.newLabel("dmr.fail");
    // scr_message_fields tests a record's kind itself.
    const kind = B.tmp();
    if (t.kind !== "record") B.line(`${kind} = call i32 @scr_message_kind(ptr %m, ${S} %n)`);
    const requireKind = (want: number): void => {
      const ok = B.tmp();
      B.line(`${ok} = icmp eq i32 ${kind}, ${want}`);
      const lOk = B.newLabel("dmr.kind");
      B.condBr(ok, lOk, lFail);
      B.startBlock(lOk);
    };
    switch (t.kind) {
      case "f64":
      case "bool": {
        host.declare(`declare double @scr_message_number(ptr, ${S})`);
        requireKind(t.kind === "f64" ? MESSAGE_KIND.NUMBER : MESSAGE_KIND.BOOL);
        const n = B.tmp();
        B.line(`${n} = call double @scr_message_number(ptr %m, ${S} %n)`);
        if (t.kind === "f64") B.terminate(`ret double ${n}`);
        else {
          const b = B.tmp();
          B.line(`${b} = fcmp une double ${n}, ${f64Lit(0)}`);
          B.terminate(`ret i1 ${b}`);
        }
        break;
      }
      case "string": {
        host.declare(`declare ptr @scr_message_string(ptr, ${S})`);
        requireKind(MESSAGE_KIND.STRING);
        const str = B.tmp();
        B.line(`${str} = call ptr @scr_message_string(ptr %m, ${S} %n)`);
        B.terminate(`ret ptr ${str}`);
        break;
      }
      case "record": {
        const shape = host.recordsById.get(t.shapeId)!;
        const order = recordSourceFieldOrder(shape);
        const fields = new Map(shape.fields.map((f, i) => [f.name, { field: f, index: i }]));
        const base = host.nullableUnions.fieldBase(t.shapeId);
        const struct = mangleRecordStruct(t.shapeId);
        const names = this.recordNameTable(t.shapeId, shape);
        host.declare(`declare zeroext i1 @scr_message_fields(ptr, ${S}, ptr, ptr, ${S}, ptr)`);
        B.entryAllocas.push(`%kids = alloca [${order.length} x ${S}]`);
        const matched = B.tmp();
        B.line(
          `${matched} = call zeroext i1 @scr_message_fields(ptr %m, ${S} %n, ptr ${names.names}, ptr ${names.lens}, ${S} ${order.length}, ptr %kids)`,
        );
        const lBuild = B.newLabel("dmr.build");
        B.condBr(matched, lBuild, lFail);
        B.startBlock(lBuild);
        B.line(`%r0 = call ptr @${mangleRecordNew(t.shapeId)}()`);
        order.forEach((fieldName, i) => {
          const { field, index } = fields.get(fieldName)!;
          const kidp = B.tmp();
          const kid = B.tmp();
          B.line(
            `${kidp} = getelementptr inbounds [${order.length} x ${S}], ptr %kids, i64 0, i64 ${i}`,
          );
          B.line(`${kid} = load ${S}, ptr ${kidp}`);
          const v = B.tmp();
          B.line(
            `${v} = call ${this.valTy(field.type)} @${this.messageReaderHelper(field.type)}(ptr %m, ${S} ${kid}, ptr %fail)`,
          );
          const failed = B.tmp();
          B.line(`${failed} = load i1, ptr %fail`);
          const lDrop = B.newLabel("dmr.drop");
          const lStore = B.newLabel("dmr.store");
          B.condBr(failed, lDrop, lStore);
          B.startBlock(lDrop);
          B.line(`call void ${releaseSym(host, t)}(ptr %r0)`);
          B.terminate(`ret ptr null`);
          B.startBlock(lStore);
          const p = B.tmp();
          B.line(
            `${p} = getelementptr inbounds %${struct}, ptr %r0, i64 0, i32 ${index + base} ; .${llvmCommentText(fieldName)}`,
          );
          const fieldTy = llFieldType(field.type, host.inlineUnions.record(field.type));
          if (fieldTy === "i8") {
            const z = B.tmp();
            B.line(`${z} = zext i1 ${v} to i8`);
            B.line(`store i8 ${z}, ptr ${p}`);
          } else {
            B.line(`store ${fieldTy} ${v}, ptr ${p}`);
          }
        });
        B.terminate(`ret ptr %r0`);
        break;
      }
      case "union": {
        const def = host.unionsById.get(t.unionId)!;
        def.arms.forEach((arm, i) => {
          const lNext = B.newLabel("dmr.next");
          if (arm.kind === "nullT" || arm.kind === "undefinedT") {
            const hit = B.tmp();
            B.line(
              `${hit} = icmp eq i32 ${kind}, ${arm.kind === "nullT" ? MESSAGE_KIND.NULL : MESSAGE_KIND.UNDEFINED}`,
            );
            const lHit = B.newLabel("dmr.unit");
            B.condBr(hit, lHit, lNext);
            B.startBlock(lHit);
            B.terminate(`ret ptr ${host.unitInstanceRef(t.unionId, i)}`);
            B.startBlock(lNext);
            return;
          }
          if (arm.kind !== "record") {
            const want =
              arm.kind === "f64"
                ? MESSAGE_KIND.NUMBER
                : arm.kind === "bool"
                  ? MESSAGE_KIND.BOOL
                  : MESSAGE_KIND.STRING;
            const hit = B.tmp();
            B.line(`${hit} = icmp eq i32 ${kind}, ${want}`);
            const lHit = B.newLabel("dmr.arm");
            B.condBr(hit, lHit, lNext);
            B.startBlock(lHit);
          }
          // A record arm that does not match leaves *fail clear for the
          // next arm, like the checked conversion's next-arm match.
          const v = B.tmp();
          B.line(
            `${v} = call ${this.valTy(arm)} @${this.messageReaderHelper(arm)}(ptr %m, ${S} %n, ptr %fail)`,
          );
          if (arm.kind === "record") {
            const failed = B.tmp();
            B.line(`${failed} = load i1, ptr %fail`);
            const lHit = B.newLabel("dmr.arm");
            const lMiss = B.newLabel("dmr.miss");
            B.condBr(failed, lMiss, lHit);
            B.startBlock(lMiss);
            B.line(`store i1 false, ptr %fail`);
            B.br(lNext);
            B.startBlock(lHit);
          }
          const u = B.tmp();
          if (arm.kind === "f64") {
            host.declare(`declare ptr @scr_union_new_f64(i32, double)`);
            B.line(`${u} = call ptr @scr_union_new_f64(i32 ${i}, double ${v})`);
          } else if (arm.kind === "bool") {
            host.declare(`declare ptr @scr_union_new_bool(i32, i1 zeroext)`);
            B.line(`${u} = call ptr @scr_union_new_bool(i32 ${i}, i1 ${v})`);
          } else {
            const rc = vAdapters(host, arm);
            host.declare(`declare ptr @scr_union_new_ref(i32, ptr, ptr, ptr, ptr)`);
            B.line(
              `${u} = call ptr @scr_union_new_ref(i32 ${i}, ptr ${v}, ptr ${rc.retain}, ptr ${rc.release}, ptr ${traceArg(host, arm)})`,
            );
          }
          B.terminate(`ret ptr ${u}`);
          B.startBlock(lNext);
        });
        B.br(lFail);
        break;
      }
      default:
        throw new InternalCompilerError(`llvm emitter bug: message reader of ${key}`);
    }
    B.startBlock(lFail);
    B.line(`store i1 true, ptr %fail`);
    B.terminate(`ret ${retTy} ${dummy}`);
    this.defs.push(
      `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${name}(ptr %m, ${S} %n, ptr %fail) ${FN_ATTRS} { ; message reader for ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }

  /** The adapter closure body for one TARGET signature: caps[0] is an
   * untraced obj-box owning the dyn function value, and when `boundReceiver`
   * is true caps[1] owns the handle receiver pushed as ambient `this`. */
  dynFuncAdapterHelper(t: IrType & { kind: "func" }, boundReceiver = false): string {
    const key = typeKey(t);
    const cacheKey = boundReceiver ? `bound:${key}` : key;
    const existing = this.dynFuncAdapters.get(cacheKey);
    if (existing) return existing;
    const name = this.host.contentSymbol(boundReceiver ? "sc_dfab_" : "sc_dfa_", key);
    this.dynFuncAdapters.set(cacheKey, name);
    this.host.journalAllocated?.(name, "dyn.dynFuncAdapterHelper", boundReceiver ? [t, true] : [t]);
    const host = this.host;
    const B = new BlockBuilder();
    host.declare(`declare ptr @scr_box_get_ref(ptr)`);
    host.declare(`declare ptr @scr_dyn_call(ptr, ptr, ${host.sizeType}, ptr)`);
    host.declare(`declare void @scr_dyn_release(ptr)`);
    const retTy = t.ret.kind === "void" ? "void" : this.valTy(t.ret);
    const dummy =
      t.ret.kind === "void"
        ? "void"
        : retTy === "double"
          ? `double ${f64Lit(0)}`
          : retTy === "i1"
            ? "i1 false"
            : "ptr null";
    const capp = B.tmp();
    const box = B.tmp();
    B.line(`${capp} = getelementptr inbounds %ScrClosure, ptr %sc_env, i64 1 ; caps[0]`);
    B.line(`${box} = load ptr, ptr ${capp}`);
    const fnv = B.tmp();
    B.line(`${fnv} = call ptr @scr_box_get_ref(ptr ${box}) ; +1`);
    // The adapter OWNS its params (closure ABI); each converts to a dyn
    // argument (borrowed by the conversion) and releases.
    let argsPtr = "null";
    const argVals: string[] = [];
    const checkedRest = t.rest === true && t.restAbi === undefined;
    // Typed rest: one trailing native array in the closure ABI. The adapter
    // packs the fixed arguments, then spreads the array's elements into the
    // same dyn argument vector (each element converted), so the callee sees
    // the ordinary variadic call.
    const typedRest = t.rest === true && t.restAbi === "typed";
    let packed: string | null = null;
    if (checkedRest) {
      host.declare(`declare ptr @scr_dyn_apply(ptr, ptr, ptr)`);
      host.declare(`declare ptr @scr_dyn_new_arr()`);
      host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
      host.declare(`declare void @scr_dyn_arr_push_spread(ptr, ptr, ptr)`);
      packed = t.argumentsAll ? "%rest" : B.tmp();
      if (!t.argumentsAll) B.line(`${packed} = call ptr @scr_dyn_new_arr()`);
      t.params.forEach((p, i) => {
        if (!t.argumentsAll) {
          const v = this.argumentToDyn(B, p, `%a${i}`);
          B.line(`call void @scr_dyn_arr_push(ptr ${packed}, ptr ${v})`);
        }
        if (isRefCounted(p)) B.line(`call void ${releaseSym(host, p)}(ptr %a${i})`);
      });
      if (!t.argumentsAll) {
        B.line(
          `call void @scr_dyn_arr_push_spread(ptr ${packed}, ptr %rest, ptr ${host.cstr("")})`,
        );
        B.line(`call void @scr_dyn_release(ptr %rest)`);
      }
    } else if (typedRest) {
      host.declare(`declare ptr @scr_dyn_apply(ptr, ptr, ptr)`);
      host.declare(`declare ptr @scr_dyn_new_arr()`);
      host.declare(`declare void @scr_dyn_arr_push(ptr, ptr)`);
      host.declare(`declare void @scr_dyn_arr_push_spread(ptr, ptr, ptr)`);
      packed = B.tmp();
      B.line(`${packed} = call ptr @scr_dyn_new_arr()`);
      const restT = t.params.at(-1)!;
      t.params.slice(0, -1).forEach((p, i) => {
        const v = this.argumentToDyn(B, p, `%a${i}`);
        B.line(`call void @scr_dyn_arr_push(ptr ${packed}, ptr ${v})`);
        if (isRefCounted(p)) B.line(`call void ${releaseSym(host, p)}(ptr %a${i})`);
      });
      const restIdx = t.params.length - 1;
      const spread = this.toDynExpr(B, restT, `%a${restIdx}`);
      B.line(
        `call void @scr_dyn_arr_push_spread(ptr ${packed}, ptr ${spread}, ptr ${host.cstr("")})`,
      );
      B.line(`call void @scr_dyn_release(ptr ${spread})`);
      if (isRefCounted(restT)) B.line(`call void ${releaseSym(host, restT)}(ptr %a${restIdx})`);
    } else if (t.params.length > 0) {
      const arr = B.slot();
      B.entryAllocas.push(`${arr} = alloca [${t.params.length} x ptr]`);
      t.params.forEach((p, i) => {
        const v = this.argumentToDyn(B, p, `%a${i}`);
        argVals.push(v);
        const slotp = B.tmp();
        B.line(
          `${slotp} = getelementptr inbounds [${t.params.length} x ptr], ptr ${arr}, i64 0, ${host.sizeType} ${i}`,
        );
        B.line(`store ptr ${v}, ptr ${slotp}`);
        if (isRefCounted(p)) B.line(`call void ${releaseSym(host, p)}(ptr %a${i})`);
      });
      argsPtr = arr;
    }
    // The kind is FUNC by construction; `what` is unreachable — spelled
    // anyway (the C's "value").
    let recvVal: string | null = null;
    if (boundReceiver) {
      host.declare(`declare void @scr_dyn_this_push_dyn(ptr)`);
      host.declare(`declare void @scr_dyn_this_pop()`);
      const recvCapp = B.tmp();
      const recvBox = B.tmp();
      recvVal = B.tmp();
      B.line(`${recvCapp} = getelementptr inbounds ptr, ptr ${capp}, i64 1`);
      B.line(`${recvBox} = load ptr, ptr ${recvCapp}`);
      B.line(`${recvVal} = call ptr @scr_box_get_ref(ptr ${recvBox})`);
      B.line(`call void @scr_dyn_this_push_dyn(ptr ${recvVal})`);
    }
    const r = B.tmp();
    if (packed) {
      B.line(
        `${r} = call ptr @scr_dyn_apply(ptr ${fnv}, ptr ${packed}, ptr ${host.cstr("value")})`,
      );
      B.line(`call void @scr_dyn_release(ptr ${packed})`);
    } else
      B.line(
        `${r} = call ptr @scr_dyn_call(ptr ${fnv}, ptr ${argsPtr}, ${host.sizeType} ${t.params.length}, ptr ${host.cstr("value")})`,
      );
    if (recvVal !== null) {
      B.line(`call void @scr_dyn_this_pop()`);
      B.line(`call void @scr_dyn_release(ptr ${recvVal})`);
    }
    B.line(`call void @scr_dyn_release(ptr ${fnv})`);
    for (const v of argVals) B.line(`call void @scr_dyn_release(ptr ${v})`);
    this.pendingBail(B, "dfa", () => {}, dummy === "void" ? "void" : dummy, DYN, r, true);
    if (t.ret.kind === "void") {
      B.line(`call void @scr_dyn_release(ptr ${r})`);
      B.terminate(`ret void`);
    } else if (t.ret.kind === "dyn") {
      B.terminate(`ret ptr ${r}`);
    } else {
      // Validate the dyn result into the target's return type — a lying
      // wrapper throws the catchable TypeError here (path "$").
      const out = B.tmp();
      B.line(
        `${out} = call ${this.valTy(t.ret)} @${this.dynCheckHelper(t.ret)}(ptr ${r}, ptr null)`,
      );
      B.line(`call void @scr_dyn_release(ptr ${r})`);
      B.terminate(`ret ${this.valTy(t.ret)} ${out}`);
    }
    const params = [
      "ptr %sc_env",
      ...t.params.map((p, i) => `${this.valTy(p)} %a${i}`),
      ...(checkedRest ? ["ptr %rest"] : []),
    ].join(", ");
    this.defs.push(
      `define internal ${retTy === "i1" ? "zeroext i1" : retTy} @${name}(${params}) ${FN_ATTRS} { ; dyn fn adapter to ${llvmCommentText(key)}`,
      B.render(),
      `}`,
      ``,
    );
    this.host.journalBuilt?.();
    return name;
  }
}
