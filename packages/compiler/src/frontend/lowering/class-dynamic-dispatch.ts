import { primitiveConstructorOr } from "./lower-exprs.js";
import {
  TO_STRING_TAG_FIELD,
  registeredSymbolDescriptionOf,
  symbolIdentityValue,
  type ClassSymbolIdentity,
  wellKnownSymbolOfField,
} from "./symbol-fields.js";
import { InternalCompilerError } from "../../errors.js";
import { dynUndefinedExpr, helperLoc, nodeThrowExpr, numLit, varRef } from "../../ir/build.js";
import { classKeyHash, classValueSlot, classValueSlotBits } from "../../ir/class-key-index.js";
import { classCaseBranches, isClassCaseDispatch } from "../../ir/class-case.js";
import { constructedDynValue } from "./constructor-returns.js";
import { descendantClasses } from "./class-descendants.js";
import { classConstructHelper, classMethodsBuilder } from "./lower-node-island.js";
import { classDeclaresHasInstanceHook } from "./lower-classes.js";
import { eventTargetApiMembers, eventTargetInheritedMember } from "./lower-event-target.js";
import {
  DATE_PROTOTYPE_METHOD_NAMES,
  DATE_TIME_FIELD,
  dateInheritedMember,
  dateRootOf,
  programDeclaresDateClass,
} from "./builtins/date-classes.js";
import { dateValueMethod } from "./builtins/dates.js";
import { arrayClassView } from "./builtins/array-classes.js";
import {
  BOOL,
  DATE_T,
  DYN,
  F64,
  DYN_CLASS_PROPERTIES as PROPERTY_BAG,
  STRING,
  VOID,
  arrayOf,
  canConvertToDyn,
  canDynCheckTo,
  isClassOwnEnumerableFieldName,
  isDynTypedRefType,
  isUnitType,
  typeEquals,
  typeKey,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrParam,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { streamTypedRefEligible } from "../../ir/analysis.js";
import {
  everyExprChild,
  everyStmtChild,
  everyStmtList,
  mapExprChildren,
  mapStmtChildren,
  transformExpr,
  transformStmtList,
} from "../../ir/traverse.js";
import { PoisonError, type Lowerer } from "./lowerer.js";
import { isSloppyAt } from "./frozen-records.js";
import type { FunctionCensus } from "./function-census.js";
import {
  erasedGenericInstance,
  implicitDefaultInstance,
  type GenericFnInfo,
} from "./generic-functions.js";
import { type ParamShape } from "./call-signatures.js";
import {
  accessorCall,
  builtinSuppliesMethod,
  classValueRef,
  findGenericMethodOn,
  findGenericStaticOn,
  findImplementationOn,
  findMethodOn,
  findStaticOn,
  genericOverrideBelow,
  upcastTo,
  type ClassInfo,
} from "./lower-classes.js";
import {
  classPrototypeData,
  hasClassPrototypeData,
  prototypeReflectedFlag,
  prototypeViewable,
  prototypeViewStart,
  observedPrototypeMethod,
  reflectClassPrototype,
} from "./class-prototypes.js";
import { runtimeStaticDefines } from "./class-runtime-statics.js";
import {
  classStaticsRepresentable,
  insertClassStaticsInstall,
  staticTableFields,
  staticTableReadyGlobal,
} from "./class-static-tables.js";
import { perEvaluationPrivateNames } from "./private-brands.js";
import {
  errorPropertyRead,
  errorPropertyWrite,
  errorToStringCall,
  errorToStringMethod,
  refreshErrorPropertyDispatch,
  refreshErrorMethodDispatch,
} from "./error-methods.js";
import { GeneratorDynamicDispatch } from "./generator-dynamic-dispatch.js";
import {
  classMethodValue,
  reflectedClassStaticMethodValue,
  refreshClassMethodValueSelections,
} from "./class-method-values.js";
import { classStaticData } from "./class-static-data.js";
import { isJsSourceFile, locOf } from "../program.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import * as ts from "../ts7/adapter.js";
import { SYMBOL_T, type IrLibFn } from "../../ir/ir.js";
import { METHODS_INTACT_PREFIX, isClassCallback, methodsIntactMember } from "./class-callbacks.js";
import { CaughtValueDispatch } from "./caught-value-dispatch.js";
import { refreshDescriptorGuards } from "./class-descriptors.js";
import { ClassConstructionDispatch } from "./class-construction.js";
import { keyedHelperName } from "./stable-names.js";
import { DispatchSites } from "./dispatch-sites.js";
import { checkIncremental, FixpointWorklist } from "./fixpoint-worklist.js";
import {
  emitterRooted,
  lowerDynamicEmitterEmit,
  lowerDynamicEmitterOn,
} from "./lower-event-emitter.js";
import { protocolArm, protocolFieldArm } from "./class-protocol-dispatch.js";
import {
  STREAM_OPERATORS,
  STREAM_STATE_GETTERS,
  operatorSignalOptions,
  reduceSignalSetup,
} from "./lower-stream.js";
import { deletedPropertyNames, fixedFieldFamily } from "./js-class-fields.js";

/** A receiver for a `%dyn.class.property` helper, whose parameter is DYN. A
 * process stream's fd scalar boxes to the stream object Node hands the
 * dynamic operation; every other value already has the representation the
 * helper takes, and boxing it would mark class instances and records as
 * crossing into untyped code. */
function dynamicReceiver(value: IrExpr, loc: SrcLoc): IrExpr {
  return value.type.kind === "procStream" ? { kind: "dynFrom", value, type: DYN, loc } : value;
}

/** The receiver local of a call rewritten for a getter-only name. */
const GETTER_RECEIVER = "%dispatch.getter.receiver.";

const STREAM_METHODS = new Set([
  "on",
  "addListener",
  "once",
  "prependListener",
  "prependOnceListener",
  "off",
  "removeListener",
  "read",
  "pause",
  "resume",
  "isPaused",
  "destroy",
]);
const EMITTER_METHODS = new Set([
  "emit",
  "on",
  "addListener",
  "once",
  "prependListener",
  "prependOnceListener",
  "off",
  "removeListener",
]);
/** The rest of EventEmitter.prototype, answered through an untyped value
 * on emitters that are not streams (streams keep their own surface). */
const EMITTER_INTROSPECTION_METHODS = new Set([
  "listenerCount",
  "eventNames",
  "removeAllListeners",
  "listeners",
  "rawListeners",
  "setMaxListeners",
  "getMaxListeners",
]);
/** True when the class is or extends one of the runtime stream classes. */
function streamRooted(info: ClassInfo): boolean {
  for (let c: ClassInfo | null = info; c; c = c.base) {
    if (c.builtinStream !== undefined) return true;
  }
  return false;
}
/** The five instance hooks Node's stream machinery reads as ordinary own
 * properties when it calls them. */
const STREAM_HOOK_NAMES: ReadonlySet<string> = new Set([
  "_flush",
  "_final",
  "_transform",
  "_write",
  "_writev",
]);
const STREAM_BOOL_PROPERTIES = new Set([
  "readable",
  "readableEnded",
  "writable",
  "writableEnded",
  "writableFinished",
  "writableNeedDrain",
  "destroyed",
  "closed",
  "readableObjectMode",
  "writableObjectMode",
  "allowHalfOpen",
]);
const STREAM_NUM_PROPERTIES = new Set([
  "readableLength",
  "readableHighWaterMark",
  "writableLength",
  "writableHighWaterMark",
  "writableCorked",
]);
const streamProperty = (name: string): boolean =>
  STREAM_BOOL_PROPERTIES.has(name) ||
  STREAM_NUM_PROPERTIES.has(name) ||
  STREAM_STATE_GETTERS.has(name);
/** Whether a stream class of these sides has the stream property in Node
 * (`name in stream`): the readable ones on Readable and the classes that
 * extend it, the writable ones on Writable and the Duplex kinds,
 * writableAborted on Writable alone (Duplex copies a fixed list of
 * Writable's getters), allowHalfOpen on the Duplex kinds, and destroyed
 * and closed everywhere. */
const streamClassHasProperty = (sides: "r" | "w" | "rw", name: string): boolean =>
  name === "writableAborted"
    ? sides === "w"
    : name === "allowHalfOpen"
      ? sides === "rw"
      : name.startsWith("readable")
        ? sides !== "w"
        : name.startsWith("writable")
          ? sides !== "r"
          : true;

/** SCRIPTC_CHECK_VIEW_ACCESSORS=1 checks every checked-view accessor table the
 * pass installs: the class is boxed, each entry is a `get:` member with a
 * distinct name, and its helper is rooted. The tables are ignored by programs
 * today; the check keeps a later pruning pass from mistaking a malformed table
 * for a reachable one. */
const CHECK_VIEW_ACCESSORS = process.env["SCRIPTC_CHECK_VIEW_ACCESSORS"] === "1";

export function checkViewAccessorTable(
  className: string,
  boxed: boolean,
  entries: readonly { member: string; helper: string }[],
  helperExists: (name: string) => boolean,
): void {
  if (!boxed)
    throw new InternalCompilerError(`checked-view accessors for unboxed class ${className}`);
  const seen = new Set<string>();
  for (const { member, helper } of entries) {
    if (!member.startsWith("get:"))
      throw new InternalCompilerError(
        `checked-view accessor ${className}.${member} is not a getter`,
      );
    if (seen.has(member))
      throw new InternalCompilerError(`duplicate checked-view accessor ${className}.${member}`);
    seen.add(member);
    if (!helperExists(helper))
      throw new InternalCompilerError(`checked-view accessor ${helper} is not a lifted function`);
  }
}

/** `(instance) => string`, the string a class's inherited
 * Symbol.toStringTag getter answers, which the runtime reads for
 * Object.prototype.toString and util.inspect of an instance seen as
 * `unknown`. None for a class without a string getter, or whose own tag
 * field shadows it. */
function stringTagHelper(lowerer: Lowerer, info: ClassInfo, loc: SrcLoc): IrFunction | null {
  if (info.fields.has(TO_STRING_TAG_FIELD)) return null;
  const getter = findMethodOn(lowerer, info, "get:sym:toStringTag");
  if (!getter) return null;
  const type: IrType = { kind: "object", className: info.def.name };
  const owner = getter.declarer.def.name;
  const typed = getter.sig.ret.kind === "string";
  if (!typed && !lowerer.dynConvertible(getter.sig.ret)) return null;
  const call = accessorCall(
    lowerer,
    owner,
    "get:sym:toStringTag",
    lowerer.upcastTo(varRef("this", type, loc), owner),
    [],
    getter.sig.ret,
    loc,
  );
  return {
    name: `%class.stringTag:${info.def.name}`,
    params: [{ localId: "this", name: "this", type }],
    locals: [{ id: "this", name: "this", type, mutable: false }],
    returnType: STRING,
    body: [
      {
        kind: "return",
        value: typed
          ? call
          : {
              kind: "libCall",
              fn: "dyn.tagValue",
              args: [lowerer.coerceToExpected(call, DYN)],
              type: STRING,
              loc,
            },
        loc,
      },
    ],
    loc,
  };
}

/** The accessor members a checked view of `info` answers, nearest
 * declaration first: the names some `get` accessor at or above the class
 * declares, with the type its getter answers. A name whose nearest
 * declaration is a setter alone has no getter to run (a read of it answers
 * undefined, exactly as on the instance), and symbol-keyed and #private
 * members never cross a conversion, so both are left out. */
function viewAccessorsOf(lowerer: Lowerer, info: ClassInfo): { member: string; ret: IrType }[] {
  const out: { member: string; ret: IrType }[] = [];
  const declared = new Set<string>();
  for (let current: ClassInfo | null = info; current; current = current.base) {
    // A `get`/`set` pair is one accessor: within a class the getter decides.
    const getters = new Set<string>();
    const setters = new Set<string>();
    for (const member of current.methods.keys()) {
      if (member.startsWith("get:")) getters.add(member.slice("get:".length));
      else if (member.startsWith("set:")) setters.add(member.slice("set:".length));
    }
    for (const name of [...getters, ...setters]) {
      if (declared.has(name)) continue;
      declared.add(name);
      if (name.startsWith("sym:") || name.startsWith("#") || !getters.has(name)) continue;
      const member = `get:${name}`;
      // The abstract direct-call fence, as accessorCall applies it: a getter
      // with no implementation at or below the receiver has no value.
      const found = findMethodOn(lowerer, info, member);
      if (!found) continue;
      if (found.sig.abstract === true && !lowerer.overrideBelow(info, member)) continue;
      out.push({ member, ret: found.sig.ret });
    }
  }
  return out;
}

/** `(instance) => dyn`, the value one of an instance's accessor-backed
 * members answers. A checked view holds an instance's own data fields, so a
 * field that exists only behind a getter reads as undefined there; the
 * materializer installs this helper as the member's getter and a read of the
 * copied field runs it on the native instance. */
function viewAccessorHelper(
  lowerer: Lowerer,
  info: ClassInfo,
  member: string,
  ret: IrType,
  loc: SrcLoc,
): IrFunction {
  const type: IrType = { kind: "object", className: info.def.name };
  return {
    name: `%class.view:${info.def.name}:${member}`,
    params: [{ localId: "this", name: "this", type }],
    locals: [{ id: "this", name: "this", type, mutable: false }],
    returnType: DYN,
    body: [
      {
        kind: "return",
        value: lowerer.coerceToExpected(
          accessorCall(lowerer, info.def.name, member, varRef("this", type, loc), [], ret, loc),
          DYN,
        ),
        loc,
      },
    ],
    loc,
  };
}

function symbolMemberKey(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  loc: SrcLoc,
): IrExpr | null {
  if (name.startsWith("sym:"))
    return lowerer.coerceToExpected(
      {
        kind: "libCall",
        fn: "sym.wellKnown",
        args: [{ kind: "strLit", value: name.slice(4), type: STRING, loc }],
        type: SYMBOL_T,
        loc,
      },
      DYN,
    );
  if (info.symbolFields !== undefined) {
    for (const [symbol, member] of info.symbolFields) {
      if (member !== name) continue;
      const value = symbolIdentityValue(lowerer, symbol, loc);
      if (value) return lowerer.coerceToExpected(value, DYN);
    }
  }
  if (info.symbolMethods !== undefined) {
    for (const [symbol, member] of info.symbolMethods) {
      if (member !== name) continue;
      const value = symbolIdentityValue(lowerer, symbol, loc);
      if (value) return lowerer.coerceToExpected(value, DYN);
    }
  }
  return null;
}

type Invoke = Extract<IrExpr, { kind: "dynInvoke" }>;
interface Dispatch {
  source: Invoke;
  fn: IrFunction;
  callback: IrFunction;
  classes: Set<string>;
}

type ToPrimitiveHint = "default" | "number" | "string";
type ConversionMethod = "valueOf" | "toString" | "sym:toPrimitive";
const CONVERSION_CALL_PREFIX = "%conversionCall.";
type Hoisted = { stmts: IrStmt[]; value: IrExpr };
const TO_PRIMITIVE_PREFIX = "%dyn.class.toPrimitive.";

/** Operations that convert their dynamic operands with ToPrimitive: `+`
 * and `==` take the default hint, the arithmetic, bitwise, relational and
 * numeric conversions the number hint, and the string conversions the
 * string hint. */
const DEFAULT_HINT_CALLS = new Set<IrLibFn>(["dyn.abstractEq", "dyn.add"]);
const NUMBER_HINT_CALLS = new Set<IrLibFn>([
  "dyn.arithmetic",
  "dyn.bigintConstructor",
  "dyn.bitwise",
  "dyn.compare",
  "dyn.numberConstructor",
  "dyn.toNumberCoerce",
  "dyn.toNumeric",
  "dyn.negate",
]);
const STRING_HINT_CALLS = new Set<IrLibFn>(["dyn.stringConstructor", "dyn.toStringCoerce"]);
/** Operations whose second operand is a property key, converted with the
 * string hint when the receiver admits a key: `in` needs an object,
 * propertyIsEnumerable converts before checking its receiver, and the
 * others need a receiver other than null and undefined. */
const KEY_CALLS = new Map<IrLibFn, "object" | "any" | "value">([
  ["dyn.hasKeyComputed", "object"],
  ["dyn.propertyIsEnumerableComputed", "any"],
  ["dyn.hasOwnComputed", "value"],
  ["dyn.keyDeleteComputed", "value"],
  ["dyn.reflectDeleteProperty", "object"],
  ["dyn.keySetComputed", "value"],
]);

export function toPrimitiveHint(expr: IrExpr): ToPrimitiveHint | null {
  if (expr.kind === "toString") return expr.operand.type.kind === "dyn" ? "string" : null;
  if (expr.kind === "dynKeyGet") return expr.key.type.kind === "dyn" ? "string" : null;
  if (expr.kind !== "libCall") return null;
  if (DEFAULT_HINT_CALLS.has(expr.fn)) return "default";
  if (NUMBER_HINT_CALLS.has(expr.fn)) return "number";
  if (STRING_HINT_CALLS.has(expr.fn) || KEY_CALLS.has(expr.fn)) return "string";
  return null;
}

/** An operand that needs no conversion: already passed through a
 * conversion helper (loose equality converts conditionally), or boxed from
 * a statically primitive value. */
function isConversion(expr: IrExpr): boolean {
  if (expr.kind === "ternary") return isConversion(expr.then);
  if (expr.kind === "dynFrom") return PRIMITIVE_KINDS.has(expr.value.type.kind);
  return expr.kind === "call" && expr.callee.startsWith(TO_PRIMITIVE_PREFIX);
}

const PRIMITIVE_KINDS = new Set<string>([
  "f64",
  "string",
  "bool",
  "bigint",
  "symbol",
  "undefinedT",
  "nullT",
]);

/** A declared conversion method, own or inherited. */
function conversionMethod(lowerer: Lowerer, info: ClassInfo, method: ConversionMethod): boolean {
  if (info.fields.has(method)) return false;
  // An abstract declaration emits no prototype member: the conversion calls
  // the implementation above it, or the default when no class has one.
  const found = findImplementationOn(lowerer, info, method);
  return !!found && !found.declarer.builtinError;
}

function isPrimitive(value: IrExpr, loc: SrcLoc): IrExpr {
  return (["number", "string", "boolean", "undefined", "null", "bigint", "symbol"] as const)
    .map((test): IrExpr => ({ kind: "dynTest", test, value, type: BOOL, loc }))
    .reduce((a, b) => ({ kind: "logical", op: "||", left: a, right: b, type: BOOL, loc }));
}

interface PropertyReceiver {
  info: ClassInfo;
  capsule: ClassInfo;
  key: string;
  /** A class declared `extends Array`: its instances are native arrays,
   * which reach dynamic code as arrays rather than class capsules
   * (DynamicClassDispatch.arrayReceivers). */
  array?: true;
}

/** Whether a class declared `extends Array` answers the string key `name`
 * itself: a public field, or a method or accessor with a body. An abstract
 * re-declaration emits no prototype member, so the key reaches the Array
 * member above it, as in Node; a private or compiler-owned name is no
 * property of the instance. */
function arrayClassAnswers(lowerer: Lowerer, info: ClassInfo, name: string): boolean {
  if (!isClassOwnEnumerableFieldName(name)) return false;
  // The class's member table spells an accessor as get:<key> / set:<key>, so
  // a string key that begins with one of those prefixes names no property of
  // the instance: it must not match the accessor's internal entry (a private
  // getter's key included).
  if (name.startsWith("get:") || name.startsWith("set:")) return false;
  if (info.fields.has(name)) return true;
  return [name, `get:${name}`, `set:${name}`].some((member) => {
    const found = findMethodOn(lowerer, info, member);
    return found !== null && found !== undefined && found.sig.abstract !== true;
  });
}

/** `statements` with each class field write marked as sloppy-mode code
 * (a write to a frozen instance is skipped, frozen-records.ts). */
function markSloppyFieldWrites(statements: IrStmt[]): IrStmt[] {
  return transformStmtList(statements, {
    expr: (expr) => expr,
    stmt: (statement) =>
      statement.kind === "fieldSet" ? { ...statement, sloppy: true as const } : statement,
  });
}

interface PropertyDispatch {
  name: string;
  write: boolean;
  fn: IrFunction;
  classes: Set<string>;
  reflect?: boolean;
  /** A write whose sites are in sloppy-mode code: a field write to a frozen
   * Array subclass instance is then skipped instead of throwing. */
  sloppy?: boolean;
  /** The helper's fallthrough statements as created, and the same access
   * applied to the receiver itself: what the fallthrough reduces to for a
   * value that is neither a class capsule nor a function, whose bag is the
   * value. */
  plain?: { tail: readonly IrStmt[]; access: IrStmt[] };
  /** The static receiver types of the sites this helper answers, once per
   * type key. A class branch is emitted only for a class one of them can
   * hold. */
  receiverTypes?: Map<string, IrType>;
  /** Some site's receiver is typed only at run time, so every class branch
   * stays. */
  receiverOpen?: boolean;
}

export function classInstanceOf(
  lowerer: Lowerer,
  value: IrExpr,
  info: ClassInfo,
  loc: SrcLoc,
  classValue?: IrExpr,
): IrExpr {
  const name = `%dyn.class.${classValue ? "valueInstanceof" : "instanceof"}:${info.def.name}`;
  lowerer.shareHelper(name);
  const params = [
    { localId: "value", name: "value", type: DYN },
    ...(classValue ? [{ localId: "class", name: "class", type: classValue.type }] : []),
  ];
  if (lowerer.liftedFnNamed(name) === undefined) {
    const candidate = varRef("candidate", DYN, loc);
    const prototype = classPrototypeData(
      lowerer,
      info,
      loc,
      classValue ? varRef("class", classValue.type, loc) : undefined,
    );
    const body: IrStmt[] = prototype
      ? [
          // In a program that declares a class extending Date, a Date can
          // meet a class test (`date instanceof Moment`): its prototype
          // chain holds no class prototype.
          ...(programDeclaresDateClass(lowerer)
            ? [
                {
                  kind: "if" as const,
                  cond: {
                    kind: "libCall" as const,
                    fn: "dyn.nativeDateHandleIs" as const,
                    args: [varRef("value", DYN, loc)],
                    type: BOOL,
                    loc,
                  },
                  then: [
                    {
                      kind: "return" as const,
                      value: { kind: "boolLit" as const, value: false, type: BOOL, loc },
                      loc,
                    },
                  ],
                  else_: null,
                  loc,
                },
              ]
            : []),
          { kind: "varDecl", localId: "candidate", init: varRef("value", DYN, loc), loc },
          {
            kind: "while",
            cond: {
              kind: "ternary",
              cond: { kind: "dynTest", test: "nullish", value: candidate, type: BOOL, loc },
              then: { kind: "boolLit", value: false, type: BOOL, loc },
              else_: { kind: "dynTest", test: "object", value: candidate, type: BOOL, loc },
              type: BOOL,
              loc,
            },
            body: [
              {
                kind: "assign",
                localId: "candidate",
                value: {
                  kind: "libCall",
                  fn: "dyn.classTestPrototype",
                  args: [candidate],
                  type: DYN,
                  loc,
                  prototypeIdentityOnly: true,
                },
                loc,
              },
              {
                kind: "if",
                cond: { kind: "dynScalarEq", left: candidate, right: prototype, type: BOOL, loc },
                then: [
                  { kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
                ],
                else_: null,
                loc,
              },
            ],
            loc,
          },
        ]
      : [];
    body.push({ kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc });
    lowerer.liftedFns.push({
      name,
      params,
      returnType: BOOL,
      locals: [
        ...params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
        ...(prototype ? [{ id: "candidate", name: "candidate", type: DYN, mutable: true }] : []),
      ],
      body,
      loc,
    });
  }
  return {
    kind: "call",
    callee: name,
    args: [value, ...(classValue ? [classValue] : [])],
    type: BOOL,
    loc,
  };
}

/** `value` is the parameter itself, possibly through js.fromDyn. */
function returnsParam(value: IrExpr, param: string): boolean {
  if (value.kind === "varRef") return value.localId === param;
  return (
    value.kind === "libCall" &&
    value.fn === "js.fromDyn" &&
    value.args.length === 1 &&
    value.args[0]!.kind === "varRef" &&
    value.args[0]!.localId === param
  );
}

/** The kind a class-table branch requires of `param`: a capsule-key test
 * (alone or guarding a conjunction) needs a capsule, a class-key test a
 * function value; null for any other condition. */
function branchKind(cond: IrExpr, param: string): "classCapsule" | "funcKind" | null {
  if (
    cond.kind === "libCall" &&
    (cond.fn === "dyn.typedRefIs" ||
      cond.fn === "dyn.typedRefKeyIs" ||
      cond.fn === "dyn.classIs") &&
    cond.args[0]?.kind === "varRef" &&
    cond.args[0].localId === param
  ) {
    if (cond.fn === "dyn.classIs") return "funcKind";
    const key = cond.args[1];
    return key?.kind === "strLit" && key.value.startsWith("object:") ? "classCapsule" : null;
  }
  if (cond.kind === "ternary" && cond.else_.kind === "boolLit" && cond.else_.value === false)
    return branchKind(cond.cond, param);
  if (cond.kind === "logical" && cond.op === "&&") return branchKind(cond.left, param);
  return null;
}

/** The fewest distinct classes a run can dispatch on. Indexing costs a key
 * load, a multiply and a compare tree whatever the table's size, while the
 * chain costs a key test per class it skips: measured per read over tables
 * read in rotation, indexing is 1.2 ns a read ahead at 20 classes, 4.1 ns at
 * 40, 8.3 ns at 60 and 15 to 48 ns at 200. The crossover is far below this
 * threshold, so what it decides is which tables change at all. Whole
 * programs whose largest table holds fewer than this many classes measured
 * within noise; the ones that gained (a nested decode -36.5%, 200-class reads
 * -47%) gained through tables above it, and every smaller table keeps the
 * chain it had. */
const MIN_CLASS_DISPATCH_CASES = 64;

/** The fewest distinct classes a run of class-value branches dispatches on
 * (`dyn.classIs` tests: `x instanceof C`, `new C()` and a static member of
 * an untyped constructor `C`). The receiver of such a table is most often
 * not a compiled class at all (`value instanceof RegExp` in JavaScript that
 * takes the constructor from a variable), and then every branch of the chain
 * is a call that fails: the index answers "no class" from the value's tag
 * and skips them all, so it pays from the first few classes on. Measured
 * over 1.2 million tests of class instances against class values taken in
 * rotation from a list of all the program's classes: 229 ms to 197 ms at 8
 * classes, 251 to 232 at 16, 381 to 229 at 64, 1,193 to 282 at 300 and
 * 3,804 to 452 at 1,000; a table of 6 keeps its chain and its time. */
const MIN_CLASS_VALUE_DISPATCH_CASES = 8;

/** The exact key test of one class branch: the receiver local, the key, and
 * the builtin that folds a receiver of that kind to the key's switch case
 * (`dyn.classHash` for a capsule tested with `dyn.typedRefIs`,
 * `dyn.classValueHash` for a class value tested with `dyn.classIs`). */
interface ClassKeyTest {
  value: IrExpr;
  receiver: string;
  key: string;
  index: "dyn.classHash" | "dyn.classValueHash";
}

/** A class branch as a run holds it. `returns`: the branch's last statement
 * returns, so the class it selects leaves the helper. A branch that can
 * complete (a keyed read's symbol-key prelude: `if (class) if (symbol key)
 * ...`) continues into the statements after the run, as the unselected
 * branches do. */
interface ClassBranch extends ClassKeyTest {
  returns: boolean;
}

/** A class table's branch whose condition tests one class's type key on a
 * receiver local, or null for a statement of another form. */
function classBranch(stmt: IrStmt): ClassBranch | null {
  if (stmt.kind !== "if" || stmt.else_ !== null) return null;
  const test = classKeyTest(stmt.cond);
  if (test === null) return null;
  if (assignsLocal(stmt.then, test.receiver)) return null;
  if (leavesSwitch(stmt.then)) return null;
  return { ...test, returns: stmt.then[stmt.then.length - 1]?.kind === "return" };
}

/** Whether the branch would `break` the switch its body moves into: an
 * unlabeled break that no loop or switch inside the body binds. A labeled
 * break and an unlabeled one already bound inside the body keep their
 * targets. */
function leavesSwitch(statements: readonly IrStmt[]): boolean {
  let found = false;
  const scan = (body: readonly IrStmt[], bound: number): void => {
    for (const stmt of body) {
      if (found) return;
      switch (stmt.kind) {
        case "break":
          if (stmt.label === undefined && bound === 0) found = true;
          break;
        case "while":
        case "doWhile":
        case "for":
        case "forOf":
          scan(stmt.body, bound + 1);
          break;
        case "switch":
          for (const { body: caseBody } of stmt.cases) scan(caseBody, bound + 1);
          break;
        case "if":
          scan(stmt.then, bound);
          if (stmt.else_) scan(stmt.else_, bound);
          break;
        case "block":
          scan(stmt.body, bound);
          break;
        case "tryCatch":
          scan(stmt.tryBody, bound);
          if (stmt.catchBody) scan(stmt.catchBody, bound);
          if (stmt.finallyBody) scan(stmt.finallyBody, bound);
          break;
        default:
          break;
      }
    }
  };
  scan(statements, 0);
  return found;
}

/** The receiver local and interned type key of `dyn.typedRefIs(v, "object:C")`,
 * or of the branch-conditional form `test ? instanceOf(v, C) : false`. The
 * key must be ASCII: the dispatch indexes on the key's length and last four
 * bytes, which for ASCII are the key text's own. */
function classKeyTest(cond: IrExpr): ClassKeyTest | null {
  if (cond.kind === "ternary" && cond.else_.kind === "boolLit" && cond.else_.value === false)
    return classKeyTest(cond.cond);
  if (cond.kind !== "libCall" || cond.args.length !== 2) return null;
  // A capsule's key (an instance of the class) or a class value's key (the
  // constructor itself): the two kinds of table never share a run.
  const index: ClassKeyTest["index"] | null =
    cond.fn === "dyn.typedRefIs"
      ? "dyn.classHash"
      : cond.fn === "dyn.classIs"
        ? "dyn.classValueHash"
        : null;
  if (index === null) return null;
  const [value, key] = cond.args;
  if (value?.kind !== "varRef" || key?.kind !== "strLit") return null;
  const prefix = index === "dyn.classHash" ? "object:" : "classval:";
  if (!key.value.startsWith(prefix) || !/^[\x20-\x7e]*$/.test(key.value)) return null;
  return { value, receiver: value.localId, key: key.value, index };
}

/** Whether the branch writes its receiver local, which would make the
 * dispatch read a value the branch tests do not. */
function assignsLocal(statements: readonly IrStmt[], localId: string): boolean {
  let found = false;
  everyStmtList(statements as IrStmt[], {
    stmt: (stmt) => {
      if (
        (stmt.kind === "assign" || stmt.kind === "varDecl" || stmt.kind === "forOf") &&
        stmt.localId === localId
      )
        found = true;
      return !found;
    },
    expr: () => !found,
  });
  return found;
}

/** The class branches of a generated table, whether its body lists them or
 * reaches them through the indexed dispatch indexBranchRuns builds. The
 * passes that read a table's branches run after it: the switch selects a
 * branch by its class's key and the branch keeps its own key guard, so a
 * reader treats the branches as the chain they were lowered from. */
function classTableBranches(body: readonly IrStmt[]): readonly IrStmt[] {
  if (!body.some((stmt) => isClassDispatch(stmt) || isClassCaseDispatch(stmt))) return body;
  const branches: IrStmt[] = [];
  for (const stmt of body) {
    if (isClassCaseDispatch(stmt)) branches.push(...classCaseBranches(stmt));
    else if (isClassDispatch(stmt)) {
      // A case of branches that can complete ends with a `break`.
      for (const { body: caseBody } of stmt.cases)
        for (const branch of caseBody) if (branch.kind !== "break") branches.push(branch);
    } else branches.push(stmt);
  }
  return branches;
}

/** The switch indexBranchRuns builds over a table's branches. */
function isClassDispatch(stmt: IrStmt): stmt is IrStmt & { kind: "switch" } {
  return (
    stmt.kind === "switch" &&
    stmt.disc.kind === "libCall" &&
    (stmt.disc.fn === "dyn.classHash" || stmt.disc.fn === "dyn.classValueHash")
  );
}

/** The fewest distinct classes a run of returning capsule branches selects
 * among for caseBranchRuns to replace it with a table, after the run's head
 * (CLASS_DISPATCH_HEAD), which stays in the chain. */
const MIN_CLASS_CASE_KEYS = 6;

/** A branch caseBranchRuns can move into a case: `if (dyn.typedRefIs(r,
 * "object:C")) ...` on a receiver local `r`, whose statements never write
 * `r` and hold no `break` the switch would bind. Its exact key test is the
 * one the table's selector makes. `returns` records that the branch's
 * statements leave it (a return or a throw), so a later branch of the same
 * key can never run. */
function caseBranch(stmt: IrStmt): { receiver: string; key: string; returns: boolean } | null {
  if (stmt.kind !== "if" || stmt.else_ !== null) return null;
  const cond = stmt.cond;
  if (cond.kind !== "libCall" || cond.fn !== "dyn.typedRefIs" || cond.args.length !== 2)
    return null;
  const [value, key] = cond.args;
  if (value?.kind !== "varRef" || key?.kind !== "strLit") return null;
  if (!key.value.startsWith("object:") || !/^[\x20-\x7e]*$/.test(key.value)) return null;
  if (key.value.includes("\n") || classKeyHash(key.value) < 0) return null;
  if (assignsLocal(stmt.then, value.localId) || leavesSwitch(stmt.then)) return null;
  const last = stmt.then[stmt.then.length - 1]?.kind;
  return {
    receiver: value.localId,
    key: key.value,
    returns: last === "return" || last === "throw",
  };
}

/** A statement list's text without source positions, which decides when
 * two classes' branches are the same statements. */
function statementsText(statements: readonly IrStmt[]): string {
  return JSON.stringify(statements, (field, value: unknown) =>
    field === "loc" ? undefined : value,
  );
}

/** Replace each run of consecutive capsule branches on one receiver
 * (caseBranch), after the run's first CLASS_DISPATCH_HEAD branches, with a
 * switch on `dyn.classCase(receiver, table)` when the rest tests at least
 * MIN_CLASS_CASE_KEYS distinct classes. The table names each class's key
 * once with the case that holds its branch's statements; the selector
 * answers the case of the class whose exact key test passes (the backend
 * switches on the key's hash and compares the key pointer once,
 * backend/llvm/lib-dispatch.ts), so the cases need no guards of their own.
 * Classes of the same key never pass different tests, so a later branch of
 * a key whose earlier branch returns or throws is unreachable and leaves;
 * branches whose statements are the same share a case. A case ends with a
 * `break`, so a branch that can complete continues after the switch, as it
 * continued after the run's tests; a run ends before a repeated key whose
 * earlier branch can complete, which the chain would run a second time.
 * Any other value (0) takes the statements after the run, as the chain's
 * failing tests did. The head runs first, as before, so a class it selects
 * never computes the index. */
export function caseBranchRuns(body: IrStmt[]): IrStmt[] {
  let rebuilt: IrStmt[] | null = null;
  let i = 0;
  while (i < body.length) {
    const start = i;
    const first = caseBranch(body[i]!);
    if (first === null) {
      rebuilt?.push(body[i]!);
      i++;
      continue;
    }
    const run: { key: string; stmt: IrStmt & { kind: "if" }; returns: boolean }[] = [];
    const runReturns = new Map<string, boolean>();
    let branch: ReturnType<typeof caseBranch> = first;
    while (branch !== null && branch.receiver === first.receiver) {
      const earlier = runReturns.get(branch.key);
      // The chain tries a repeated key a second time, after the earlier
      // branch (and any branch between) has completed; the table cannot.
      if (earlier === false) break;
      if (earlier === undefined) runReturns.set(branch.key, branch.returns);
      run.push({
        key: branch.key,
        stmt: body[i] as IrStmt & { kind: "if" },
        returns: branch.returns,
      });
      i++;
      branch = i < body.length ? caseBranch(body[i]!) : null;
    }
    const head = Math.min(CLASS_DISPATCH_HEAD, run.length);
    const rest = run.slice(head);
    const keys = new Set(rest.map((entry) => entry.key));
    if (keys.size < MIN_CLASS_CASE_KEYS) {
      if (rebuilt) for (const entry of run) rebuilt.push(entry.stmt);
      continue;
    }
    rebuilt ??= body.slice(0, start);
    for (const entry of run.slice(0, head)) rebuilt.push(entry.stmt);
    // A key the head tests never reaches the switch; a repeated key's later
    // branch is unreachable in the chain too.
    const seen = new Set(run.slice(0, head).map((entry) => entry.key));
    const caseOf = new Map<string, number>();
    const lines: string[] = [];
    const cases: { test: IrExpr; body: IrStmt[] }[] = [];
    const loc = rest[0]!.stmt.loc;
    for (const entry of rest) {
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      const text = statementsText(entry.stmt.then);
      let number = caseOf.get(text);
      if (number === undefined) {
        number = cases.length + 1;
        caseOf.set(text, number);
        // The block keeps the branch's locals its own, as its `if` did: a
        // switch's cases share one scope.
        cases.push({
          test: numLit(number, entry.stmt.loc),
          body: [
            { kind: "block", body: entry.stmt.then, loc: entry.stmt.loc },
            { kind: "break", loc: entry.stmt.loc },
          ],
        });
      }
      lines.push(`${number} ${entry.key}`);
    }
    const receiver = (rest[0]!.stmt.cond as IrExpr & { kind: "libCall" }).args[0]!;
    rebuilt.push({
      kind: "switch",
      disc: {
        kind: "libCall",
        fn: "dyn.classCase",
        args: [receiver, { kind: "strLit", value: lines.join("\n"), type: STRING, loc }],
        type: F64,
        loc,
      },
      cases,
      loc,
    });
  }
  return rebuilt ?? body;
}

/** One class branch of a run: the receiver local it tests, the key it tests
 * for, and the statement itself. */
interface ClassRunBranch extends ClassBranch {
  stmt: IrStmt;
}

/** The run's leading branches that stay in the chain ahead of the switch.
 * Indexing costs a key load, a multiply and a walk of the compare tree before
 * the matching branch's own guard runs, so a class the table tests early is
 * cheaper in the chain: a read that hits one of them never computes the
 * index. Keeping the first two measured the difference: one effect program
 * whose tables are large but read near their front ran 3.3% slower with every
 * branch in the switch (757.0 ms against 735.5 ms over 30 interleaved rounds)
 * and at the baseline time with two peeled (737.5 ms), while a 200-class read,
 * where the hit sits deep, keeps its gain. */
const CLASS_DISPATCH_HEAD = 2;

/** Replace each run of consecutive class branches on one receiver (at least
 * MIN_CLASS_DISPATCH_CASES distinct classes) with a switch that selects the
 * receiver's class. The branches move into the switch's cases unchanged and
 * in order, branches whose keys hash together in one case; a key shared
 * with a class outside the table selects that case, whose guards are false,
 * and the switch's fallthrough reaches the remaining guards and the
 * statements after the run exactly as the chain would. The run's first
 * CLASS_DISPATCH_HEAD branches stay in the chain ahead of the switch: they
 * run in order before it, and a class they select returns as it always did,
 * so the switch only sees the receiver once those tests have failed.
 *
 * Two kinds of run have no such head and are indexed whole, and each of
 * their cases ends with a `break`: no later case can hold a branch of the
 * same class (equal keys share a case), so the guards the chain would
 * still walk are all false. A run of class-value branches (`dyn.classIs`)
 * is reached mostly by values that are no compiled class: the index sends
 * them past every branch at once, or, when such a value's key folds to an
 * occupied slot, past the table after that slot's guards. A run of
 * branches that can complete is one whose selected class continues after
 * the run. Runs of returning capsule branches keep the fallthrough they
 * were built with. */
function indexBranchRuns(body: IrStmt[]): IrStmt[] {
  let rebuilt: IrStmt[] | null = null;
  let i = 0;
  while (i < body.length) {
    const start = i;
    const first = classBranch(body[i]!);
    if (first === null) {
      rebuilt?.push(body[i]!);
      i++;
      continue;
    }
    const run: ClassRunBranch[] = [];
    let branch: ReturnType<typeof classBranch> = first;
    while (
      branch !== null &&
      branch.receiver === first.receiver &&
      branch.index === first.index &&
      branch.returns === first.returns
    ) {
      run.push({ ...branch, stmt: body[i]! });
      i++;
      branch = i < body.length ? classBranch(body[i]!) : null;
    }
    const keys = [...new Set(run.map((branch) => branch.key))];
    const values = first.index === "dyn.classValueHash";
    if (keys.length < (values ? MIN_CLASS_VALUE_DISPATCH_CASES : MIN_CLASS_DISPATCH_CASES)) {
      if (rebuilt) for (const branch of run) rebuilt.push(branch.stmt);
      continue;
    }
    rebuilt ??= body.slice(0, start);
    const head = values || !first.returns ? 0 : Math.min(CLASS_DISPATCH_HEAD, run.length - 1);
    for (const branch of run.slice(0, head)) rebuilt.push(branch.stmt);
    rebuilt.push(classDispatch(run.slice(head)));
  }
  return rebuilt ?? body;
}

/** The switch that selects one of the run's branches, keyed by the class
 * hash the emitted code computes from the receiver's key. A table of class
 * values is keyed by a slot instead: the hash's high bits in a range about
 * twice the table's size, which makes the switch a jump table, so a class
 * value reaches its branch in one indexed jump however many classes the
 * table holds. */
function classDispatch(run: readonly ClassRunBranch[]): IrStmt {
  const first = run[0]!;
  const loc = first.stmt.loc;
  const values = first.index === "dyn.classValueHash";
  const bits = values ? classValueSlotBits(new Set(run.map((branch) => branch.key)).size) : 0;
  const branches = new Map<number, IrStmt[]>();
  for (const branch of run) {
    const hash = values ? classValueSlot(branch.key, bits) : classKeyHash(branch.key);
    const ofHash = branches.get(hash);
    if (ofHash) ofHash.push(branch.stmt);
    else branches.set(hash, [branch.stmt]);
  }
  const receiver = varRef(first.receiver, first.value.type, loc);
  return {
    kind: "switch",
    disc: {
      kind: "libCall",
      fn: first.index,
      args: values ? [receiver, numLit(bits, loc)] : [receiver],
      type: F64,
      loc,
    },
    // A case of returning capsule branches falls through to the cases
    // after it, as those tables were built; every other case ends with a
    // `break`. No later case holds a branch of the same class (equal keys
    // share a case), so a value the case's own guards reject, such as a
    // builtin constructor whose key folds to an occupied slot, is done with
    // the table there instead of walking the guards behind it.
    cases: [...branches].map(([hash, body]) => ({
      test: numLit(hash, loc),
      body: first.returns && !values ? body : [...body, { kind: "break", loc }],
    })),
    loc,
  };
}

const READ_PROPERTIES = "%dyn.class.readProperties";
const READ_PROPERTIES_OR_EMPTY = "%dyn.class.readPropertiesOrEmpty";

function isEmptyBag(value: IrExpr): boolean {
  return value.kind === "dynObjLit" && value.fields?.length === 0;
}

/** The property-bag dispatch's class branches without their lazy stores:
 * `if (bag === undefined) bag = init` becomes `return init` (not stored), or
 * nothing for an empty bag unless `orEmpty` asks for a fresh empty object. */
function readOnlyBagBody(body: IrStmt[], orEmpty = false): IrStmt[] {
  for (const branch of body) {
    if (branch.kind !== "if") continue;
    const absent = branch.then[0];
    const store = absent?.kind === "if" ? absent.then[0] : undefined;
    if (
      absent?.kind !== "if" ||
      absent.cond.kind !== "dynTest" ||
      absent.cond.test !== "undefined" ||
      absent.then.length !== 1 ||
      store?.kind !== "fieldSet" ||
      store.field !== PROPERTY_BAG
    )
      continue;
    if (isEmptyBag(store.value) && !orEmpty) branch.then.shift();
    else absent.then = [{ kind: "return", value: store.value, loc: store.loc }];
  }
  return body;
}

/** `value` with the class branch's checked receiver (`p.0` as a dynamic
 * value, possibly cast to the branch's class) replaced by `receiver`, the
 * typed receiver of a per-class helper. */
function withTypedReceiver(value: IrExpr, receiver: IrExpr): IrExpr {
  const checked = (e: IrExpr): boolean =>
    e.kind === "dynCheck" && e.value.kind === "varRef" && e.value.localId === "p.0";
  return transformExpr(value, {
    stmt: (stmt) => stmt,
    expr: (expr) =>
      (expr.kind === "downcast" &&
        checked(expr.value) &&
        expr.type.kind === "object" &&
        receiver.type.kind === "object" &&
        expr.type.className === receiver.type.className) ||
      checked(expr)
        ? receiver
        : expr,
  });
}

/** Re-adds the classes of `set` after the first `from` in a fixed order:
 * the program's classes by name, then the classes the runtime implements by
 * name. The dispatch helpers add each class's branch in front of the
 * earlier ones, so a runtime class's branch, which answers its methods for
 * instances of the program's subclasses too, is tested before the
 * subclasses' own branches. */
function sortAdded(lowerer: Lowerer, set: Set<string>, from: number): void {
  const runtime = (name: string): boolean => {
    const info = lowerer.classes.get(name);
    return !!(
      info &&
      (info.def.runtime || info.builtinEmitter || info.builtinStream || info.builtinError)
    );
  };
  const added = [...set]
    .slice(from)
    .sort(
      (left, right) =>
        Number(runtime(left)) - Number(runtime(right)) ||
        (left < right ? -1 : left > right ? 1 : 0),
    );
  for (const name of added) set.delete(name);
  for (const name of added) set.add(name);
}

/** The receivers of one property-receiver list (propertyReceivers) by the
 * names that can make them answer a member, as positions in the list. A
 * receiver whose root answers names of its own (an emitter, a stream, an
 * EventTarget or a Date) is in `rooted` instead. */
interface ReceiverIndex {
  plans: readonly PropertyReceiver[];
  /** By a method or generic method its base chain declares. */
  methods: Map<string, number[]>;
  /** By a method, generic method or accessor its base chain declares (an
   * accessor under its key and under its property name), or a field it has. */
  members: Map<string, number[]>;
  rooted: number[];
}

function receiverIndex(lowerer: Lowerer, plans: readonly PropertyReceiver[]): ReceiverIndex {
  const methods = new Map<string, number[]>();
  const members = new Map<string, number[]>();
  const rooted: number[] = [];
  const add = (table: Map<string, number[]>, name: string, position: number): void => {
    const positions = table.get(name);
    if (positions === undefined) table.set(name, [position]);
    else if (positions[positions.length - 1] !== position) positions.push(position);
  };
  plans.forEach(({ info }, position) => {
    if (
      emitterRooted(lowerer, info) ||
      info.builtinStream !== undefined ||
      eventTargetApiMembers(info) !== null ||
      dateRootOf(info) !== null
    ) {
      rooted.push(position);
      return;
    }
    for (let c: ClassInfo | null = info; c; c = c.base) {
      for (const name of c.methods.keys()) {
        add(methods, name, position);
        // A `get:`/`set:` key is an accessor of the property after the
        // prefix, or a method whose quoted name has that prefix; the test
        // looks up both.
        add(members, name, position);
        if (name.startsWith("get:") || name.startsWith("set:"))
          add(members, name.slice(4), position);
      }
      if (c.genericMethods)
        for (const name of c.genericMethods.keys()) {
          add(methods, name, position);
          add(members, name, position);
        }
    }
    for (const name of info.fields.keys()) add(members, name, position);
  });
  for (const table of [methods, members])
    for (const positions of table.values()) positions.sort((a, b) => a - b);
  return { plans, methods, members, rooted };
}

/** The ascending union of two ascending position lists. */
function mergePositions(left: readonly number[], right: readonly number[]): number[] {
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    const next =
      j >= right.length || (i < left.length && left[i]! <= right[j]!) ? left[i++]! : right[j++]!;
    if (out[out.length - 1] !== next) out.push(next);
  }
  return out;
}

/** SCRIPTC_CHECK_DISPATCH_CANDIDATES=1 checks every indexed receiver selection
 * against a test of every receiver. */
const CHECK_CANDIDATES = process.env["SCRIPTC_CHECK_DISPATCH_CANDIDATES"] === "1";

/** Inherited names a class table repeats before it is worth sharing them with
 * a base class's table: below this, the per-read delegation call costs more
 * than the branches it saves. */
const INHERITED_NAMES_TO_SHARE = 32;

export function classPropertiesHelper(lowerer: Lowerer, loc: SrcLoc, readOnly = false): IrFunction {
  const name = readOnly ? READ_PROPERTIES : "%dyn.class.properties";
  lowerer.shareHelper(name);
  const existing = lowerer.liftedFnNamed(name);
  if (existing) return existing;
  const helper: IrFunction = {
    name,
    params: [{ localId: "p.0", name: "value", type: DYN }],
    returnType: DYN,
    locals: [{ id: "p.0", name: "value", type: DYN, mutable: false }],
    body: [
      {
        kind: "return",
        value: readOnly
          ? {
              kind: "call",
              callee: classPropertiesHelper(lowerer, loc).name,
              args: [varRef("p.0", DYN, loc)],
              type: DYN,
              loc,
            }
          : varRef("p.0", DYN, loc),
        loc,
      },
    ],
    loc,
  };
  lowerer.liftedFns.push(helper);
  return helper;
}

/** A for-in presence recheck asks the live property table first, avoiding
 * value conversion or a dispatch branch for every possible member name.
 * Declared fields of a compiled class live in its native layout rather
 * than that table, so a miss rechecks the instance itself. */
export function classForInHasKey(
  lowerer: Lowerer,
  value: IrExpr,
  key: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const name = "%dyn.class.forInHasKey";
  lowerer.shareHelper(name);
  lowerer.shareHelper("%dyn.class.forInBagHas");
  if (lowerer.liftedFnNamed(name) === undefined) {
    // The read-only table: a recheck never creates an instance's table, which
    // is undefined while the instance has no own dynamic properties.
    const bagHas = "%dyn.class.forInBagHas";
    const bag = varRef("bag", DYN, loc);
    lowerer.liftedFns.push({
      name: bagHas,
      params: [
        { localId: "bag", name: "bag", type: DYN },
        { localId: "key", name: "key", type: STRING },
      ],
      returnType: BOOL,
      locals: [
        { id: "bag", name: "bag", type: DYN, mutable: false },
        { id: "key", name: "key", type: STRING, mutable: false },
      ],
      body: [
        {
          kind: "if",
          cond: { kind: "dynTest", test: "undefined", value: bag, type: BOOL, loc },
          then: [
            { kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
          ],
          else_: null,
          loc,
        },
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: "dyn.hasKey",
            args: [bag, varRef("key", STRING, loc)],
            type: BOOL,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
    lowerer.liftedFns.push({
      name,
      params: [
        { localId: "value", name: "value", type: DYN },
        { localId: "key", name: "key", type: STRING },
      ],
      returnType: BOOL,
      locals: [
        { id: "value", name: "value", type: DYN, mutable: false },
        { id: "key", name: "key", type: STRING, mutable: false },
      ],
      body: [
        {
          kind: "return",
          value: {
            kind: "logical",
            op: "||",
            left: {
              kind: "call",
              callee: bagHas,
              args: [
                {
                  kind: "call",
                  callee: classPropertiesHelper(lowerer, loc, true).name,
                  args: [varRef("value", DYN, loc)],
                  type: DYN,
                  loc,
                },
                varRef("key", STRING, loc),
              ],
              type: BOOL,
              loc,
            },
            right: {
              kind: "libCall",
              fn: "dyn.hasKey",
              args: [varRef("value", DYN, loc), varRef("key", STRING, loc)],
              type: BOOL,
              loc,
            },
            type: BOOL,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: name, args: [value, key], type: BOOL, loc };
}

/** Box class instances at their exact class. `%dyn.class.normalize` turns a
 * capsule of a class with subclasses into a capsule of the instance's own
 * class before any member table reads it, so every such box was followed
 * by a second capsule. Each conversion of a value whose static class has a
 * normalization branch now selects the exact class at the conversion, with
 * the same tests in the same order (%dyn.class.boxExact:C), and the
 * normalization of the resulting capsule falls through. Only JavaScript
 * class hierarchies, whose instances live in untyped code, take the exact
 * box. */
export function boxClassInstancesExactly(
  lowerer: Lowerer,
  functions: IrFunction[],
  census: FunctionCensus,
): void {
  const normalize = lowerer.liftedFnNamed("%dyn.class.normalize");
  if (!normalize) return;
  // Static class → its constructible descendants in normalization order.
  const branches = new Map<string, string[]>();
  for (const stmt of classTableBranches(normalize.body)) {
    if (stmt.kind !== "if" || stmt.cond.kind !== "libCall" || stmt.cond.fn !== "dyn.typedRefIs")
      continue;
    const key = stmt.cond.args[1];
    if (key?.kind !== "strLit" || !key.value.startsWith("object:")) continue;
    const children: string[] = [];
    for (const inner of stmt.then) {
      if (inner.kind !== "if" || inner.cond.kind !== "instanceOf") continue;
      children.push(inner.cond.className);
    }
    // TypeScript hierarchies keep their static-class capsules: their boxes
    // are rarer, and an exact box would emit each subclass's checked view.
    const className = key.value.slice("object:".length);
    const decl = lowerer.classes.get(className)?.decl;
    if (!decl || !isJsSourceFile(ts.getSourceFileOfNode(decl))) continue;
    if (children.length) branches.set(className, children);
  }
  if (branches.size === 0) return;
  const loc = normalize.loc;
  const helpers = new Map<string, string>();
  const helperFor = (className: string): string => {
    const known = helpers.get(className);
    if (known !== undefined) return known;
    const name = `%dyn.class.boxExact:${className}`;
    helpers.set(className, name);
    const type: IrType = { kind: "object", className };
    const value = varRef("value", type, loc);
    functions.push({
      name,
      params: [{ localId: "value", name: "value", type }],
      returnType: DYN,
      locals: [{ id: "value", name: "value", type, mutable: false }],
      body: [
        ...branches.get(className)!.map((child): IrStmt => ({
          kind: "if",
          cond: { kind: "instanceOf", value, className: child, type: BOOL, loc },
          then: [
            {
              kind: "return",
              value: {
                kind: "dynFrom",
                value: {
                  kind: "downcast",
                  value,
                  type: { kind: "object", className: child },
                  loc,
                },
                type: DYN,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        })),
        { kind: "return", value: { kind: "dynFrom", value, type: DYN, loc }, loc },
      ],
      loc,
    });
    return name;
  };
  const rewrite = (fn: IrFunction): void => {
    fn.body = transformStmtList(fn.body, {
      stmt: (statement) => statement,
      expr: (expression) =>
        expression.kind === "dynFrom" &&
        expression.value.type.kind === "object" &&
        branches.has(expression.value.type.className)
          ? {
              kind: "call",
              callee: helperFor(expression.value.type.className),
              args: [expression.value],
              type: DYN,
              loc: expression.loc,
            }
          : expression,
    });
  };
  for (const fn of [...functions]) {
    if (fn === normalize || fn.name.startsWith("%dyn.class.boxExact:")) continue;
    // The rewrite only replaces `dynFrom` expressions.
    if (!census.hasExpr(fn, "dynFrom")) continue;
    rewrite(fn);
  }
}

/** Record field creation after the dispatch worklist closes, including writes
 * in generated member tables. Native values stay in their slots; the bag
 * owns only their property presence, attributes, and insertion position. */
export function trackClassFieldCreation(
  lowerer: Lowerer,
  functions: IrFunction[],
  census: FunctionCensus,
): void {
  if (![...lowerer.classes.values()].some((info) => info.def.tracksOwnFields)) return;
  const loc = functions[0]!.loc;
  const name = "%dyn.class.fieldCreated";
  const key = varRef("key", DYN, loc);
  // One helper per class: the instance's bag is its own hidden field, so a
  // creation reads it directly instead of boxing the instance and testing
  // it against every class's capsule (%dyn.class.properties), which runs
  // only to create the bag, once per instance.
  const perClass = new Map<string, string>();
  const helperFor = (className: string): string => {
    const known = perClass.get(className);
    if (known !== undefined) return known;
    const helperName = `${name}:${className}`;
    perClass.set(className, helperName);
    const self = varRef("this", { kind: "object", className }, loc);
    const bagRef = varRef("bag", DYN, loc);
    functions.push({
      name: helperName,
      params: [
        { localId: "this", name: "this", type: { kind: "object", className } },
        { localId: "key", name: "key", type: DYN },
      ],
      returnType: VOID,
      locals: [
        { id: "this", name: "this", type: { kind: "object", className }, mutable: false },
        { id: "key", name: "key", type: DYN, mutable: false },
        { id: "bag", name: "bag", type: DYN, mutable: true },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "bag",
          init: { kind: "fieldGet", obj: self, className, field: PROPERTY_BAG, type: DYN, loc },
          loc,
        },
        {
          kind: "if",
          cond: { kind: "dynTest", test: "undefined", value: bagRef, type: BOOL, loc },
          then: initializeBag(lowerer, className, self, loc),
          else_: null,
          loc,
        },
        ...defineIfAbsent(lowerer, bagRef, key, loc),
      ],
      loc,
    });
    return helperName;
  };
  // String-keyed fields take the runtime's direct insert for an ordinary
  // bag; the general path stays for any other bag and for symbol keys.
  const stringHelperFor = (className: string): string => {
    const known = perClass.get(`str:${className}`);
    if (known !== undefined) return known;
    const general = helperFor(className);
    const helperName = `${name}.string:${className}`;
    perClass.set(`str:${className}`, helperName);
    const type: IrType = { kind: "object", className };
    const self = varRef("this", type, loc);
    const bagRef = varRef("bag", DYN, loc);
    const field = varRef("field", STRING, loc);
    functions.push({
      name: helperName,
      params: [
        { localId: "this", name: "this", type },
        { localId: "field", name: "field", type: STRING },
      ],
      returnType: VOID,
      locals: [
        { id: "this", name: "this", type, mutable: false },
        { id: "field", name: "field", type: STRING, mutable: false },
        { id: "bag", name: "bag", type: DYN, mutable: true },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "bag",
          init: { kind: "fieldGet", obj: self, className, field: PROPERTY_BAG, type: DYN, loc },
          loc,
        },
        {
          kind: "if",
          cond: { kind: "dynTest", test: "undefined", value: bagRef, type: BOOL, loc },
          then: initializeBag(lowerer, className, self, loc),
          else_: null,
          loc,
        },
        {
          kind: "if",
          cond: {
            kind: "libCall",
            fn: "dyn.bagCreateField",
            args: [bagRef, field],
            type: BOOL,
            loc,
          },
          then: [{ kind: "return", value: null, loc }],
          else_: null,
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "call",
            callee: general,
            args: [self, lowerer.coerceToExpected(field, DYN)],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
    return helperName;
  };
  const created = (receiver: IrExpr, className: string, field: string, loc: SrcLoc): IrStmt => {
    const symbolKey = symbolMemberKey(lowerer, lowerer.classes.get(className)!, field, loc);
    if (symbolKey === null) {
      return {
        kind: "exprStmt",
        expr: {
          kind: "call",
          callee: stringHelperFor(className),
          args: [
            receiver.type.kind === "object" && receiver.type.className !== className
              ? { kind: "upcast", value: receiver, type: { kind: "object", className }, loc }
              : receiver,
            { kind: "strLit", value: field, type: STRING, loc },
          ],
          type: VOID,
          loc,
        },
        loc,
      };
    }
    return createdGeneral(receiver, className, field, loc);
  };
  const createdGeneral = (
    receiver: IrExpr,
    className: string,
    field: string,
    loc: SrcLoc,
  ): IrStmt => ({
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: helperFor(className),
      args: [
        receiver.type.kind === "object" && receiver.type.className !== className
          ? { kind: "upcast", value: receiver, type: { kind: "object", className }, loc }
          : receiver,
        symbolMemberKey(lowerer, lowerer.classes.get(className)!, field, loc) ??
          lowerer.coerceToExpected({ kind: "strLit", value: field, type: STRING, loc }, DYN),
      ],
      type: VOID,
      loc,
    },
    loc,
  });
  const tracked = (className: string, field: string): boolean =>
    !!lowerer.classes.get(className)?.def.tracksOwnFields &&
    (isClassOwnEnumerableFieldName(field) ||
      symbolMemberKey(lowerer, lowerer.classes.get(className)!, field, loc) !== null);
  for (const fn of functions) {
    // Only a field write or update can be instrumented.
    if (!census.hasStmt(fn, "fieldSet") && !census.hasExpr(fn, "fieldIncDec")) continue;
    // The transform revisits the replacement it returns. An instrumented
    // write is recognized by its receiver, a temporary created here.
    const receivers = new Set<string>();
    const instrumented = (obj: IrExpr): boolean =>
      obj.kind === "varRef" && receivers.has(obj.localId);
    const local = (type: IrType, loc: SrcLoc): Extract<IrExpr, { kind: "varRef" }> => {
      const id = `%fieldCreated.${fn.locals.length}`;
      fn.locals.push({ id, name: id, type, mutable: false });
      return { kind: "varRef", localId: id, type, loc };
    };
    fn.body = transformStmtList(fn.body, {
      stmt: (statement) => {
        if (
          statement.kind !== "fieldSet" ||
          instrumented(statement.obj) ||
          !tracked(statement.className, statement.field)
        )
          return statement;
        const receiver = local(statement.obj.type, statement.loc);
        receivers.add(receiver.localId);
        const store: Extract<IrStmt, { kind: "fieldSet" }> = { ...statement, obj: receiver };
        return {
          kind: "block",
          body: [
            { kind: "varDecl", localId: receiver.localId, init: statement.obj, loc: statement.loc },
            store,
            created(receiver, statement.className, statement.field, statement.loc),
          ],
          loc: statement.loc,
        };
      },
      expr: (expression) => {
        if (
          expression.kind !== "fieldIncDec" ||
          instrumented(expression.obj) ||
          !tracked(expression.className, expression.field)
        )
          return expression;
        const receiver = local(expression.obj.type, expression.loc),
          result = local(expression.type, expression.loc);
        receivers.add(receiver.localId);
        const update: Extract<IrExpr, { kind: "fieldIncDec" }> = { ...expression, obj: receiver };
        return {
          kind: "seqExpr",
          stmts: [
            {
              kind: "varDecl",
              localId: receiver.localId,
              init: expression.obj,
              loc: expression.loc,
            },
            { kind: "varDecl", localId: result.localId, init: update, loc: expression.loc },
            created(receiver, expression.className, expression.field, expression.loc),
          ],
          result,
          type: expression.type,
          loc: expression.loc,
        };
      },
    });
  }
}

/** `bag = <the class's new bag>`, stored in the instance's hidden field:
 * the class's own initializer when recorded, else the class-table
 * dispatch, which creates it. */
function initializeBag(lowerer: Lowerer, className: string, self: IrExpr, loc: SrcLoc): IrStmt[] {
  const init = lowerer.classBagInitializers?.get(className);
  if (init === undefined) {
    return [
      {
        kind: "assign",
        localId: "bag",
        value: {
          kind: "call",
          callee: classPropertiesHelper(lowerer, loc).name,
          args: [lowerer.coerceToExpected(self, DYN)],
          type: DYN,
          loc,
        },
        loc,
      },
    ];
  }
  return [
    {
      kind: "fieldSet",
      obj: self,
      className,
      field: PROPERTY_BAG,
      value: structuredClone(init),
      loc,
    },
    {
      kind: "assign",
      localId: "bag",
      value: { kind: "fieldGet", obj: self, className, field: PROPERTY_BAG, type: DYN, loc },
      loc,
    },
  ];
}

/** `value` as JSON without its source locations. */
function withoutLocations(value: IrExpr): string {
  return JSON.stringify(value, (key, field: unknown) => (key === "loc" ? undefined : field));
}

/** Whether `value` reads local `id`. */
function mentionsLocal(value: IrExpr, id: string): boolean {
  return JSON.stringify(value).includes(`"localId":${JSON.stringify(id)}`);
}

/** `if (!hasOwn(bag, key)) defineProperty(bag, key, <undefined data field>)`:
 * a field's creation in its instance's property bag. */
function defineIfAbsent(lowerer: Lowerer, bag: IrExpr, key: IrExpr, loc: SrcLoc): IrStmt[] {
  return [
    {
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: { kind: "libCall", fn: "dyn.hasOwnComputed", args: [bag, key], type: BOOL, loc },
        type: BOOL,
        loc,
      },
      then: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.defineProperty",
            args: [
              bag,
              lowerer.coerceToExpected(key, DYN),
              {
                kind: "dynObjLit",
                fields: [
                  {
                    key: { kind: "strLit", value: "value", type: STRING, loc },
                    value: dynUndefinedExpr(loc),
                  },
                  ...["writable", "enumerable", "configurable"].map((key) => ({
                    key: { kind: "strLit" as const, value: key, type: STRING, loc },
                    value: lowerer.coerceToExpected(
                      { kind: "boolLit", value: true, type: BOOL, loc },
                      DYN,
                    ),
                  })),
                ],
                type: DYN,
                loc,
              },
            ],
            type: DYN,
            loc,
          },
          loc,
        },
      ],
      else_: null,
      loc,
    },
  ];
}

/** A key table's string key parameter. The dispatch helpers name their key
 * `p.key` whatever its type, so a member body that reads the helper's key
 * instead of the table's fails IR validation. */
const TABLE_KEY = "p.name";

/** The operation a computed dispatch helper's per-class key tables answer:
 * everything about the helper that a table's members and fallthrough depend
 * on, and nothing else. Helpers of one operation share a class's table.
 *
 * - `write`, `reflect` and `probe` select the member bodies: a read, a
 *   write, Reflect.get, Reflect.set, `in`, hasOwnProperty or
 *   propertyIsEnumerable.
 * - `numericKey` selects the names: a helper whose key is a number looks up
 *   only the names a number can spell.
 * - `sloppyWrite` is the strictness of the helper's sites. An untyped write
 *   is sloppy by its source range (IrModule.sloppyDynWrites), and a shared
 *   helper takes the range of one of its users
 *   (settleSharedHelperLocations), so a table may only be shared by helpers
 *   whose sites agree; the dispatch helpers are split the same way.
 *
 * How the key arrives (a string, an untyped value, a number to format) and
 * whether the read is optional do not reach a table: the helper passes the
 * key's string, and an optional read differs only in the helper's own
 * statements. */
function computedTableOperation(shape: {
  write: boolean;
  reflect: boolean;
  probe: "in" | "own" | "enumerable" | undefined;
  numericKey: boolean;
  sloppyWrite: boolean;
}): string {
  const base = shape.probe ?? (shape.write ? "set" : "get");
  return [
    shape.reflect ? `reflect.${base}` : base,
    ...(shape.sloppyWrite ? ["sloppy"] : []),
    ...(shape.numericKey ? ["index"] : []),
  ].join(":");
}

/** The name prefix of every helper this pass generates for untyped code's
 * use of class instances: keyed tables, member dispatch, checked casts. */
export const DISPATCH_HELPER_PREFIX = "%dyn.class.";

/** The name prefix of a class's checked cast helper (`%dyn.class.cast:C`):
 * the one function that checks a dynamic value into class `C`, which every
 * such check in the program calls. */
export const CHECKED_CAST_PREFIX = `${DISPATCH_HELPER_PREFIX}cast:`;

/** Calls on native class capsules keep the instance's compiled methods. The
 * reachable-body fixed point discovers both the boxed classes and method
 * names before generating checked native dispatch; ordinary dyn receivers
 * continue through their existing runtime implementation. */
/** `key = ToPropertyKey(key)` when `target` is a function (a class value):
 * the first statement of a helper whose static-field refusals compare the
 * key. */
function staticKeyConversion(target: IrExpr, key: IrExpr, loc: SrcLoc): IrStmt {
  if (key.kind !== "varRef")
    throw new InternalCompilerError("static key conversion needs a local key");
  return {
    kind: "if",
    cond: { kind: "dynTest", test: "function", value: target, type: BOOL, loc },
    then: [
      {
        kind: "assign",
        localId: key.localId,
        value: { kind: "libCall", fn: "dyn.propertyKey", args: [key], type: DYN, loc },
        loc,
      },
    ],
    else_: null,
    loc,
  };
}

function isStaticKeyConversion(statement: IrStmt | undefined): boolean {
  return (
    statement?.kind === "if" &&
    statement.then.length === 1 &&
    statement.then[0]!.kind === "assign" &&
    statement.then[0]!.value.kind === "libCall" &&
    statement.then[0]!.value.fn === "dyn.propertyKey"
  );
}

/** The deletes a listed static field can meet: each runs the static delete
 * guard first once a table is installed. */
const STATIC_DELETE_CALLS = new Set<IrLibFn>([
  "dyn.keyDelete",
  "dyn.keyDeleteComputed",
  "dyn.reflectDeleteProperty",
]);

/** The copies and definitions that can write a listed static field from a
 * source object: each runs a static source guard first once a table is
 * installed. */
const STATIC_SOURCE_CALLS = new Set<IrLibFn>(["dyn.assign", "dyn.assignAll", "dyn.defineProps"]);

/** A native static write the table sync already rewrote: its first
 * statement declares the sync's temporary. */
function isStaticTableSync(node: IrStmt): boolean {
  return (
    node.kind === "block" &&
    node.body[0]?.kind === "varDecl" &&
    node.body[0].localId.startsWith("%staticTableWrite.")
  );
}

/** A native static increment the table sync already rewrote. */
function isStaticTableSyncExpr(node: IrExpr): boolean {
  return (
    node.kind === "seqExpr" &&
    node.stmts.some(
      (statement) =>
        statement.kind === "varDecl" && statement.localId.startsWith("%staticTableWrite."),
    )
  );
}

/** Whether `value`, a class value boxed as `keyClass`, holds exactly the
 * class `actual`. The boxed type only bounds the class: a slot typed with a
 * base class can hold any of its subclasses. */
/** The class object, for an identity comparison. Not a read of the class
 * binding: the object exists before the binding is initialized, and a
 * location that spans a later reference would make the initialization
 * walker throw on that binding while an earlier class's statics are
 * installed. A point location covers no reference, so the comparison
 * loads the object and does not check the binding. An uninitialized
 * class cannot be the class being installed. */
function classObjectRef(className: string, loc: SrcLoc): IrExpr {
  return {
    kind: "classRef",
    className,
    type: { kind: "classval", className },
    loc: { file: loc.file, start: loc.start, end: loc.start },
  };
}

function classValueIdentity(value: IrExpr, keyClass: string, actual: string, loc: SrcLoc): IrExpr {
  const keyType: IrType = { kind: "classval", className: keyClass };
  return {
    kind: "logical",
    op: "&&",
    left: {
      kind: "libCall",
      fn: "dyn.classIs",
      args: [value, { kind: "strLit", value: typeKey(keyType), type: STRING, loc }],
      type: BOOL,
      loc,
    },
    right: {
      kind: "bin",
      op: "===",
      left: { kind: "dynCheck", value, type: keyType, loc },
      right: classObjectRef(actual, loc),
      type: BOOL,
      loc,
    },
    type: BOOL,
    loc,
  };
}

/** A static-field branch of a generated helper, in the flat form its pass
 * builds: `if (ready && classValueIdentity(value, keyClass, actual) && test)`
 * for a refusal (fenceStaticFieldKeys), `if (test && classValueIdentity(...))`
 * for a computed-key write (branchComputedStaticWrites). `ready` says which. */
export interface StaticFieldBranch {
  value: IrExpr;
  keyClass: string;
  actual: string;
  ready: boolean;
}

/** Runs of static-field branches shorter than this keep their flat form. */
const MIN_GROUPED_STATIC_FIELD_BRANCHES = 8;

/** The parts of a listed static-field branch as it stands: its `test` and
 * `ready` operands. Null when another pass reshaped it, which then keeps
 * its flat form. */
function staticFieldBranchParts(
  stmt: IrStmt,
  branch: StaticFieldBranch,
): { test: IrExpr; ready: IrExpr | null; then: IrStmt[] } | null {
  if (stmt.kind !== "if" || stmt.else_ !== null) return null;
  const cond = stmt.cond;
  if (cond.kind !== "logical" || cond.op !== "&&") return null;
  const identity = (expr: IrExpr): boolean =>
    expr.kind === "logical" &&
    expr.op === "&&" &&
    expr.left.kind === "libCall" &&
    expr.left.fn === "dyn.classIs" &&
    expr.left.args[0] === branch.value &&
    expr.right.kind === "bin" &&
    expr.right.op === "===" &&
    expr.right.left.kind === "dynCheck" &&
    expr.right.left.value === branch.value &&
    expr.right.left.type.kind === "classval" &&
    expr.right.left.type.className === branch.keyClass &&
    expr.right.right.kind === "classRef" &&
    expr.right.right.className === branch.actual;
  if (!branch.ready)
    return identity(cond.right) ? { test: cond.left, ready: null, then: stmt.then } : null;
  const guard = cond.left;
  if (guard.kind !== "logical" || guard.op !== "&&" || !identity(guard.right)) return null;
  return { test: cond.right, ready: guard.left, then: stmt.then };
}

/** `body` with each run of consecutive static-field branches (`branches`
 * lists them) regrouped by the class value they test:
 *
 *     if (classIs(value, K)) {
 *       const held = value as K;            // one check per boxed class
 *       if (held === A && ready) { if (test) ...; if (test) ...; }
 *     }
 *
 * The flat run repeats the class test, the checked conversion and its
 * reference counting in every branch: one per (boxed class, held class,
 * field), which for a class family with inherited static fields is
 * thousands of branches in one helper. Regrouping keeps every branch's
 * `test` and body, in the same relative order within each held class. A
 * class value has one boxed class (its exact type key) and holds one class,
 * so branches of two groups never both match, and the class test, the
 * checked conversion and `ready` have no observable effect: the first
 * branch whose condition holds is the same one, reached after the same
 * observable `test`s. `local` names a boxed class's checked value, which
 * `declare` adds to the helper. */
export function groupStaticFieldBranches(
  body: IrStmt[],
  branches: ReadonlyMap<IrStmt, StaticFieldBranch>,
  local: () => string,
  declare: (id: string, type: IrType) => void,
): IrStmt[] {
  const parts = (stmt: IrStmt) => {
    const branch = branches.get(stmt);
    const found = branch === undefined ? null : staticFieldBranchParts(stmt, branch);
    return branch === undefined || found === null ? null : { branch, ...found };
  };
  let rebuilt: IrStmt[] | null = null;
  let i = 0;
  while (i < body.length) {
    const run: NonNullable<ReturnType<typeof parts>>[] = [];
    const start = i;
    for (
      let next = parts(body[i]!);
      next !== null;
      next = i < body.length ? parts(body[i]!) : null
    ) {
      run.push(next);
      i++;
    }
    if (run.length === 0) {
      rebuilt?.push(body[i]!);
      i++;
      continue;
    }
    if (run.length < MIN_GROUPED_STATIC_FIELD_BRANCHES) {
      rebuilt?.push(...body.slice(start, i));
      continue;
    }
    rebuilt ??= body.slice(0, start);
    const groups = new Map<
      string,
      { value: IrExpr; loc: SrcLoc; held: Map<string, { ready: IrExpr | null; tests: IrStmt[] }> }
    >();
    for (const { branch, test, ready, then } of run) {
      const loc = body[start]!.loc;
      let group = groups.get(branch.keyClass);
      if (!group)
        groups.set(branch.keyClass, (group = { value: branch.value, loc, held: new Map() }));
      let held = group.held.get(branch.actual);
      if (!held) group.held.set(branch.actual, (held = { ready, tests: [] }));
      held.tests.push({ kind: "if", cond: test, then, else_: null, loc: test.loc });
    }
    for (const [keyClass, { value, loc, held }] of groups) {
      const keyType: IrType = { kind: "classval", className: keyClass };
      const id = local();
      declare(id, keyType);
      rebuilt.push({
        kind: "if",
        // The inline kind test first: `dyn.classIs` is a runtime call, and
        // the flat run only reached it after a branch's key test matched,
        // so a value that is no function (most of what a computed-key
        // helper sees) must not pay one call per boxed class.
        cond: {
          kind: "logical",
          op: "&&",
          left: { kind: "dynTest", test: "funcKind", value, type: BOOL, loc },
          right: {
            kind: "libCall",
            fn: "dyn.classIs",
            args: [value, { kind: "strLit", value: typeKey(keyType), type: STRING, loc }],
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "varDecl",
            localId: id,
            init: { kind: "dynCheck", value, type: keyType, loc },
            loc,
          },
          ...[...held].map(([actual, { ready, tests }]): IrStmt => {
            const identity: IrExpr = {
              kind: "bin",
              op: "===",
              left: varRef(id, keyType, loc),
              right: classObjectRef(actual, loc),
              type: BOOL,
              loc,
            };
            return {
              kind: "if",
              cond:
                ready === null
                  ? identity
                  : { kind: "logical", op: "&&", left: identity, right: ready, type: BOOL, loc },
              then: tests,
              else_: null,
              loc,
            };
          }),
        ],
        else_: null,
        loc,
      });
    }
  }
  return rebuilt ?? body;
}

/** The superclasses `isSubclassOf` (lower-classes.ts) recognizes for `info`:
 * each class up its `base` chain, and each generic family of every class on
 * that chain. */
function superclassNames(info: ClassInfo): string[] {
  const names: string[] = [];
  for (let c: ClassInfo | null = info; c !== null; c = c.base) {
    if (c.def.name !== info.def.name) names.push(c.def.name);
    for (let family = c.genericInstance?.family; family; family = family.base ?? undefined)
      names.push(family.def.name);
  }
  return names;
}

/** A static field a class value can write: one per class the value can hold
 * on which `name` is a static field of a class whose table is installed.
 * `own` says the class itself declares it. */
interface StaticWriteTarget {
  actual: string;
  own: boolean;
  globalId: string;
  type: IrType;
  field: string;
}

/** The lookups a fixpoint wave's dispatch queries share. They are derived
 * from `boxedConstructors` and `staticTablesInstalled`, so they are rebuilt
 * when either set grows; within a wave every query is a map lookup instead
 * of a walk over every class. */
interface DispatchIndex {
  boxed: number;
  tables: number;
  /** For each boxed class, the installed classes strictly below it, in
   * `staticTablesInstalled` order. */
  descendants: Map<string, string[]>;
  /** For each static field name, the boxed classes whose instances can reach
   * a class with an installed field of that name. */
  writeKeys: Map<string, Set<string>>;
  /** The property names some boxed class resolves to a static declaration,
   * plus `prototype`. */
  readNames: Set<string>;
  /** `staticWriteTargets` answers within this wave. */
  targets: Map<string, StaticWriteTarget[]>;
}

export class ClassDynamicDispatch {
  constructor(private readonly asyncFree = false) {}

  /** The static-field branches this pass put in its helpers' bodies, which
   * finalize regroups (groupStaticFieldBranches) and then forgets. A branch
   * another pass copied is no longer listed and keeps its flat form. */
  private readonly staticFieldBranches = new Map<IrStmt, StaticFieldBranch>();
  /** The branches fenceStaticFieldKeys adds: they read only the helper's
   * `target` and `key` parameters, so a long run of them can move into a
   * chunk function unchanged (splitStaticFieldBranches). */
  private readonly fenceBranches = new Set<IrStmt>();

  private readonly generatorDispatch = new GeneratorDynamicDispatch();
  private readonly caughtDispatch = new CaughtValueDispatch();
  private readonly constructionDispatch = new ClassConstructionDispatch();
  /** What each function's body holds for this pass and its sub-passes. */
  readonly sites = new DispatchSites();
  /** The bodies this pass has still to discover and rewrite. Re-scanning a
   * body's sites and rebuilding a rewritten body for every function on every
   * fixpoint iteration made the pass superlinear in the module size. */
  private readonly worklist = new FixpointWorklist(this.sites);
  /** Property names a delete can remove (null: any name), for the field
   * creation tracking decision. */
  private deletedNames: Set<string> | null | undefined;
  private readonly boxed = new Set<string>();
  /** The classes an open runtime consumer can observe as instances, with
   * their descendants: only these need checked-view accessor tables. */
  private readonly viewReadClasses = new Set<string>();
  /** Some open consumer argument's static type cannot name the class it
   * holds, so every boxed class keeps its accessor table. */
  private viewReadAll = false;
  /** The type keys the view-read demand walk already visited. */
  private readonly viewReadTypesSeen = new Set<string>();
  /** The classes a prototype-reflection call can reach, with descendants. */
  private readonly reflectClasses = new Set<string>();
  /** A reflection argument's static type cannot name the class it holds. */
  private reflectAll = false;
  private readonly reflectTypesSeen = new Set<string>();
  /** The classes a no-replacer JSON.stringify observes: only their `toJSON`
   * accessor is demanded (the hook is looked up before any field read). */
  private readonly toJsonClasses = new Set<string>();
  private toJsonAll = false;
  private readonly toJsonTypesSeen = new Set<string>();
  /** Reverse subclass links for the view-read closure, built once. */
  private viewReadChildren: Map<string, string[]> | null = null;
  private readonly viewReadDescendants = new Map<string, string[]>();
  /** The class count the demand walks last ran with. Lowering adds classes
   * between waves (a generic specialization first instantiated in a getter
   * body it lowered), and a walk that ran before one existed recorded the
   * base's demand only: the new class would keep no demand its base has. */
  private demandClasses = -1;
  /** The element types (typeKey) of the arrays the program makes dynamic
   * values. An instance of a class declared `extends Array` is such an
   * array, so the classes over these elements answer dynamic member access
   * (arrayReceivers). */
  private readonly boxedArrayElems = new Set<string>();
  /** The classes whose instances the program makes dynamic values, as this
   * pass found them (dynamic-class-report.ts reads them). */
  boxedClasses(): ReadonlySet<string> {
    return this.boxed;
  }
  /** The class values whose static property table this pass installed. */
  private readonly staticTablesInstalled = new Set<string>();
  /** The wave's shared indexes (see DispatchIndex). */
  private dispatchIndex: DispatchIndex | null = null;
  /** The boxed/installed sizes a computed-write dispatch was last scanned
   * with: a wave that added no class has nothing new for it. */
  private readonly computedScans = new Map<object, string>();

  /** The wave's shared indexes, rebuilt when the boxed or installed classes
   * grew since they were built. */
  private waveIndex(lowerer: Lowerer): DispatchIndex {
    const boxed = this.boxedConstructors.size;
    const tables = this.staticTablesInstalled.size;
    const current = this.dispatchIndex;
    if (current !== null && current.boxed === boxed && current.tables === tables) return current;
    // One pass over the installed classes collects each boxed class's
    // installed descendants in staticTablesInstalled order, the order the
    // per-query subclass walk produced.
    const descendants = new Map<string, string[]>();
    const boxedAncestors = new Map<string, string[]>();
    const declaredFields = new Map<string, string[]>();
    for (const actual of this.staticTablesInstalled) {
      const info = lowerer.classes.get(actual);
      const ancestors = new Set<string>();
      if (info !== undefined)
        for (let c: ClassInfo | null = info; c !== null; c = c.base) {
          ancestors.add(c.def.name);
          for (let family = c.genericInstance?.family; family; family = family.base ?? undefined)
            ancestors.add(family.def.name);
        }
      ancestors.delete(actual);
      const below: string[] = [];
      for (const name of ancestors) if (this.boxedConstructors.has(name)) below.push(name);
      boxedAncestors.set(actual, below);
      for (const name of below) {
        let list = descendants.get(name);
        if (list === undefined) descendants.set(name, (list = []));
        list.push(actual);
      }
      declaredFields.set(
        actual,
        info === undefined ? [] : info.staticFields.map((field) => field.name),
      );
    }
    // A write reaches a static field only by that field's name, so the names
    // installed classes declare are the only keys a query can match; for
    // each, the boxed classes whose descendants can resolve it.
    const fieldNames = new Set<string>();
    for (const names of declaredFields.values()) for (const name of names) fieldNames.add(name);
    const writeKeys = new Map<string, Set<string>>();
    for (const name of fieldNames) {
      const keys = new Set<string>();
      for (const actual of this.staticTablesInstalled) {
        const info = lowerer.classes.get(actual);
        if (info === undefined) continue;
        const found = findStaticOn(lowerer, info, name);
        if (
          found === null ||
          found.field === undefined ||
          !this.staticTablesInstalled.has(found.declarer.def.name)
        )
          continue;
        if (this.boxedConstructors.has(actual)) keys.add(actual);
        for (const key of boxedAncestors.get(actual) ?? []) keys.add(key);
      }
      writeKeys.set(name, keys);
    }
    // A read can answer from any static declaration a boxed class resolves,
    // and from `prototype`; any other name reaches no branch at all.
    const readNames = new Set<string>(["prototype"]);
    for (const key of this.boxedConstructors)
      for (let c: ClassInfo | null = lowerer.classes.get(key) ?? null; c !== null; c = c.base) {
        for (const name of c.declaredStatics ?? []) readNames.add(name);
        for (const field of c.staticFields) readNames.add(field.name);
        for (const name of c.staticMethods?.keys() ?? []) {
          readNames.add(name);
          if (name.startsWith("get:") || name.startsWith("set:")) readNames.add(name.slice(4));
        }
        for (const name of c.genericStatics?.keys() ?? []) readNames.add(name);
      }
    const index: DispatchIndex = {
      boxed,
      tables,
      descendants,
      writeKeys,
      readNames,
      targets: new Map(),
    };
    this.dispatchIndex = index;
    return index;
  }

  /** The static-field writes a value boxed as `keyClass` can receive for
   * `name`: one per class the value can hold (`keyClass` or a descendant
   * whose table is installed) on which `name` is a static field of a class
   * whose table is installed. `own` says the class itself declares it. */
  private staticWriteTargets(
    lowerer: Lowerer,
    keyClass: string,
    name: string,
  ): StaticWriteTarget[] {
    const index = this.waveIndex(lowerer);
    const memoKey = `${keyClass}\0${name}`;
    const cached = index.targets.get(memoKey);
    if (cached !== undefined) return cached;
    const keyInfo = lowerer.classes.get(keyClass);
    if (!keyInfo || runtimeStaticDefines(lowerer, keyInfo, name)) {
      index.targets.set(memoKey, []);
      return [];
    }
    if (findGenericStaticOn(lowerer, keyInfo, name)) {
      index.targets.set(memoKey, []);
      return [];
    }
    const actuals = [keyClass, ...(index.descendants.get(keyClass) ?? [])];
    const targets: StaticWriteTarget[] = [];
    for (const actual of actuals) {
      const info = lowerer.classes.get(actual);
      if (!info || !this.staticTablesInstalled.has(actual)) continue;
      const found = findStaticOn(lowerer, info, name);
      const field = found?.field;
      if (!found || !field || !this.staticTablesInstalled.has(found.declarer.def.name)) continue;
      targets.push({
        actual,
        own: found.declarer === info,
        globalId: field.globalId,
        type: field.type,
        field: name,
      });
    }
    index.targets.set(memoKey, targets);
    return targets;
  }

  /** The statements of a static-field write through a class value. For the
   * class's own field: the value is checked against the field's type, the
   * table write (`tableWrite`, which throws for a non-writable property)
   * runs, and only then does the native storage take the value, so a write
   * the property refuses leaves the class's state as it was. For an
   * inherited field: a run-time refusal, because through a subclass Node
   * defines an OWN property on the subclass and leaves the base's field
   * alone, while the subclass's compiled code reads the inherited field
   * from the base's storage. */
  private staticWriteStatements(
    lowerer: Lowerer,
    fn: IrFunction,
    target: StaticWriteTarget,
    stored: IrExpr,
    tableWrite: IrStmt[],
    loc: SrcLoc,
  ): IrStmt[] {
    if (!target.own) {
      const info = lowerer.classes.get(target.actual)!;
      return [
        {
          kind: "runtimeFence",
          code: "SC1090",
          message: `assigning the inherited static '${target.field}' through the subclass '${info.def.jsName ?? info.def.name}' as a dynamic value is not supported yet (JavaScript creates an own property on the subclass, which the subclass's compiled reads do not see)`,
          loc,
        },
      ];
    }
    const checked = `%staticTableWrite.${this.staticTableTemps++}`;
    fn.locals.push({ id: checked, name: checked, type: target.type, mutable: false });
    // One block led by the temporary: the table sync recognizes it as a
    // write that already stores to the table.
    return [
      {
        kind: "block",
        body: [
          {
            kind: "varDecl",
            localId: checked,
            init: { kind: "dynCheck", value: stored, type: target.type, loc },
            loc,
          },
          ...tableWrite,
          {
            kind: "assign",
            localId: target.globalId,
            value: varRef(checked, target.type, loc),
            loc,
          },
        ],
        loc,
      },
    ];
  }

  /** The table store of a static-field write: the class value's property
   * table takes `stored` under `name`. */
  private staticTableStore(value: IrExpr, name: IrExpr, stored: IrExpr, loc: SrcLoc): IrStmt {
    return {
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: "dyn.keySet",
        args: [
          { kind: "call", callee: this.propertyBag!.name, args: [value], type: DYN, loc },
          name,
          stored,
        ],
        type: VOID,
        loc,
      },
      loc,
    };
  }

  /** Numbers the temporaries the static-table writes declare. */
  private staticTableTemps = 0;

  /** The (helper, boxed class, held class, field) branches of the
   * computed-key writes already emitted. */
  private readonly computedStaticWrites = new Set<string>();

  /** A computed-key write (`C[key] = v`, `Reflect.set(C, key, v)`) through a
   * class value lands in the class's property table. When the key names a
   * static field the table lists, the class's native storage takes the
   * value first (or the write is refused for an inherited field), so the
   * compiled code that reads the field sees what reflection sees. */
  private branchComputedStaticWrites(lowerer: Lowerer): boolean {
    if (this.staticTablesInstalled.size === 0) return false;
    // The field names the installed tables list, built once and only when a
    // dispatch actually has a wave to scan.
    let names: Set<string> | null = null;
    const index = this.waveIndex(lowerer);
    let changed = false;
    for (const dispatch of this.computed.values()) {
      const fn = dispatch.fn;
      if (!fn.params.some((param) => param.localId === "p.1")) continue;
      if (fn.params.some((param) => param.localId === "p.index")) continue;
      // The branches a computed write can grow depend only on the boxed and
      // installed classes; a wave that added none has nothing new to add.
      const scan = `${index.boxed}:${index.tables}`;
      if (this.computedScans.get(dispatch) === scan) continue;
      this.computedScans.set(dispatch, scan);
      if (names === null) {
        names = new Set<string>();
        for (const className of this.staticTablesInstalled) {
          const info = lowerer.classes.get(className);
          if (info) for (const field of staticTableFields(lowerer, info)) names.add(field.name);
        }
      }
      const reflect = fn.params.some((param) => param.localId === "p.reflectReceiver");
      const loc = fn.loc;
      const value = varRef("p.0", DYN, loc);
      const stored = varRef("p.1", DYN, loc);
      const keyRead = varRef(dispatch.keyLocal, STRING, loc);
      // The branches go in after the statement that computes the key's string,
      // if any: one copy of the body for the wave instead of one per branch.
      const branches: IrStmt[] = [];
      for (const keyClass of this.boxedConstructors)
        for (const name of names) {
          if (index.writeKeys.get(name)?.has(keyClass) !== true) continue;
          for (const target of this.staticWriteTargets(lowerer, keyClass, name)) {
            const id = `${fn.name}\0${keyClass}\0${target.actual}\0${name}`;
            if (this.computedStaticWrites.has(id)) continue;
            this.computedStaticWrites.add(id);
            // The branch runs the whole write and returns: the table store
            // first, then the native storage.
            const stmts: IrStmt[] = reflect
              ? (() => {
                  const ok = `%staticTableWrite.${this.staticTableTemps++}`;
                  fn.locals.push({ id: ok, name: ok, type: BOOL, mutable: true });
                  return [
                    ...this.staticWriteStatements(
                      lowerer,
                      fn,
                      target,
                      stored,
                      [
                        {
                          kind: "varDecl",
                          localId: ok,
                          init: {
                            kind: "libCall",
                            fn: "dyn.reflectSet",
                            args: [
                              {
                                kind: "call",
                                callee: this.propertyBag!.name,
                                args: [value],
                                type: DYN,
                                loc,
                              },
                              lowerer.coerceToExpected(keyRead, DYN),
                              stored,
                              varRef("p.reflectReceiver", DYN, loc),
                            ],
                            type: BOOL,
                            loc,
                          },
                          loc,
                        },
                        // A refused store returns false and leaves the
                        // native storage alone.
                        {
                          kind: "if",
                          cond: {
                            kind: "unary",
                            op: "!",
                            operand: varRef(ok, BOOL, loc),
                            type: BOOL,
                            loc,
                          },
                          then: [{ kind: "return", value: varRef(ok, BOOL, loc), loc }],
                          else_: null,
                          loc,
                        },
                      ],
                      loc,
                    ),
                    { kind: "return", value: varRef(ok, BOOL, loc), loc },
                  ];
                })()
              : [
                  ...this.staticWriteStatements(
                    lowerer,
                    fn,
                    target,
                    stored,
                    [this.staticTableStore(value, keyRead, stored, loc)],
                    loc,
                  ),
                  { kind: "return", value: null, loc },
                ];
            const then: IrStmt[] = reflect
              ? [
                  {
                    kind: "if",
                    cond: {
                      kind: "dynScalarEq",
                      left: varRef("p.reflectReceiver", DYN, loc),
                      right: value,
                      type: BOOL,
                      loc,
                    },
                    then: stmts,
                    // A receiver other than the class stores on the
                    // receiver in Node, which this write does not model.
                    else_: [
                      {
                        kind: "runtimeFence",
                        code: "SC1090",
                        message: `'Reflect.set' of the static '${name}' with a receiver other than the class is not supported yet`,
                        loc,
                      },
                    ],
                    loc,
                  },
                ]
              : stmts;
            const branch: IrStmt = {
              kind: "if",
              cond: {
                kind: "logical",
                op: "&&",
                left: {
                  kind: "strEq",
                  negated: false,
                  left: keyRead,
                  right: { kind: "strLit", value: name, type: STRING, loc },
                  type: BOOL,
                  loc,
                },
                right: classValueIdentity(value, keyClass, target.actual, loc),
                type: BOOL,
                loc,
              },
              then,
              else_: null,
              loc,
            };
            this.staticFieldBranches.set(branch, {
              value,
              keyClass,
              actual: target.actual,
              ready: false,
            });
            branches.push(branch);
            changed = true;
          }
        }
      if (branches.length > 0) {
        const at =
          fn.body.findIndex(
            (statement) => statement.kind === "varDecl" && statement.localId === dispatch.keyLocal,
          ) + 1;
        // Successive insertions at the same index left the branches in reverse
        // order; keep that order in one pass over the body.
        fn.body = [...fn.body.slice(0, at), ...branches.reverse(), ...fn.body.slice(at)];
      }
    }
    return changed;
  }

  /** `Object.defineProperty` on a class value redefines a property of its
   * table. For a static field the table lists, the class's compiled code
   * keeps reading the field's native storage, which a redefinition (a new
   * value, a non-writable or accessor property, an own property on a
   * subclass) would leave behind: those are refused at run time before the
   * table changes. */
  private branchStaticDescriptorWrites(lowerer: Lowerer): boolean {
    let changed = false;
    if (this.descriptorHelper)
      changed =
        this.fenceStaticFieldKeys(
          lowerer,
          this.descriptorHelper,
          (field, owner) =>
            `redefining the static field '${field}' of '${owner}' with 'Object.defineProperty' is not supported yet (the class's compiled code reads the field's own storage)`,
        ) || changed;
    if (this.staticDeleteHelper)
      changed =
        this.fenceStaticFieldKeys(
          lowerer,
          this.staticDeleteHelper,
          (field, owner) =>
            `deleting the static field '${field}' of '${owner}' is not supported yet (the class's compiled code keeps reading the field's own storage)`,
        ) || changed;
    // Object.assign and Object.defineProperties act on the source's (the
    // descriptor map's) own enumerable keys.
    // A null or undefined source has no keys: Object.assign skips it, and
    // Object.defineProperties throws its own TypeError for it afterwards.
    const sourceHas = (field: string, loc: SrcLoc): IrExpr => ({
      kind: "logical",
      op: "&&",
      left: {
        kind: "dynTest",
        test: "nullish",
        negated: true,
        value: varRef("source", DYN, loc),
        type: BOOL,
        loc,
      },
      right: {
        kind: "libCall",
        fn: "dyn.propertyIsEnumerable",
        args: [varRef("source", DYN, loc), { kind: "strLit", value: field, type: STRING, loc }],
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    });
    for (const [fn, guard] of this.staticSourceGuards)
      changed =
        this.fenceStaticFieldKeys(
          lowerer,
          guard,
          (field, owner) =>
            `${fn === "dyn.defineProps" ? "redefining" : "assigning"} the static field '${field}' of '${owner}' with '${fn === "dyn.defineProps" ? "Object.defineProperties" : "Object.assign"}' is not supported yet (the class's compiled code reads the field's own storage)`,
          sourceHas,
        ) || changed;
    return changed;
  }

  /** Guards that run ahead of Object.assign and Object.defineProperties once a
   * static table is installed (parameters `target` and `source`): a source
   * that would write or redefine a listed static field is refused there. */
  private readonly staticSourceGuards = new Map<IrLibFn, IrFunction>();

  /** Runs the Object.assign guard over each source of a run-time list. */
  private staticSourceList: IrFunction | null = null;

  private staticSourceListGuard(lowerer: Lowerer, guard: string, loc: SrcLoc): IrFunction {
    if (this.staticSourceList) return this.staticSourceList;
    const listType: IrType = { kind: "array", elem: DYN };
    this.staticSourceList = {
      name: "%dyn.class.staticAssignAll",
      params: [
        { localId: "target", name: "target", type: DYN },
        { localId: "sources", name: "sources", type: DYN },
      ],
      returnType: VOID,
      locals: [
        { id: "target", name: "target", type: DYN, mutable: false },
        { id: "sources", name: "sources", type: DYN, mutable: false },
        { id: "list", name: "list", type: listType, mutable: false },
        { id: "source", name: "source", type: DYN, mutable: false },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "list",
          init: { kind: "dynCheck", value: varRef("sources", DYN, loc), type: listType, loc },
          loc,
        },
        {
          kind: "forOf",
          localId: "source",
          iterable: varRef("list", listType, loc),
          body: [
            {
              kind: "exprStmt",
              expr: {
                kind: "call",
                callee: guard,
                args: [varRef("target", DYN, loc), varRef("source", DYN, loc)],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
        { kind: "return", value: null, loc },
      ],
      loc,
    };
    this.generated.add(this.staticSourceList);
    lowerer.liftedFns.push(this.staticSourceList);
    return this.staticSourceList;
  }

  private staticSourceGuard(lowerer: Lowerer, call: IrLibFn, loc: SrcLoc): IrFunction {
    // Object.assign's two forms share one guard.
    const fn: IrLibFn = call === "dyn.assignAll" ? "dyn.assign" : call;
    const known = this.staticSourceGuards.get(fn);
    if (known) return known;
    const params = ["target", "source"].map((name) => ({ localId: name, name, type: DYN }));
    const guard: IrFunction = {
      name:
        fn === "dyn.defineProps" ? "%dyn.class.staticDefineProperties" : "%dyn.class.staticAssign",
      params,
      returnType: VOID,
      locals: params.map((param) => ({
        id: param.localId,
        name: param.name,
        type: DYN,
        mutable: false,
      })),
      body: [{ kind: "return", value: null, loc }],
      loc,
    };
    this.staticSourceGuards.set(fn, guard);
    this.generated.add(guard);
    lowerer.liftedFns.push(guard);
    return guard;
  }

  /** Refuses, at the head of `helper` (parameters `target` and `key`), an
   * operation on a static field an installed table lists: one branch per
   * class object the target can hold and field visible on it. */
  private fenceStaticFieldKeys(
    lowerer: Lowerer,
    helper: IrFunction,
    message: (field: string, owner: string) => string,
    matches?: (field: string, loc: SrcLoc) => IrExpr,
  ): boolean {
    if (this.staticTablesInstalled.size === 0) return false;
    let changed = false;
    const loc = helper.loc;
    const target = varRef("target", DYN, loc);
    const key = varRef("key", DYN, loc);
    const keyIs = (field: string, at: SrcLoc): IrExpr => ({
      kind: "dynScalarEq",
      left: key,
      right: lowerer.coerceToExpected({ kind: "strLit", value: field, type: STRING, loc: at }, DYN),
      type: BOOL,
      loc: at,
    });
    const match = matches ?? keyIs;
    // The wave index already holds each boxed class's installed descendants in
    // installation order (the per-pair subclass walk's answer), so a helper
    // visits its own classes instead of every installed table.
    const index = this.waveIndex(lowerer);
    // After the key's conversion, which leads the helper's body; the branches
    // are spliced in together at the end (one shift of the body, not one per
    // branch, and successive insertions at this index reversed their order).
    const at = isStaticKeyConversion(helper.body[0]) ? 1 : 0;
    const added: IrStmt[] = [];
    for (const keyClass of this.boxedConstructors)
      for (const actual of [keyClass, ...(index.descendants.get(keyClass) ?? [])]) {
        const info = lowerer.classes.get(actual);
        if (!info || !this.staticTablesInstalled.has(actual)) continue;
        for (let owner: ClassInfo | null = info; owner; owner = owner.base) {
          if (!this.staticTablesInstalled.has(owner.def.name)) continue;
          for (const field of staticTableFields(lowerer, owner)) {
            const id = `${helper.name}\0${keyClass}\0${actual}\0${field.name}`;
            if (this.computedStaticWrites.has(id)) continue;
            this.computedStaticWrites.add(id);
            const branch: IrStmt = {
              kind: "if",
              cond: {
                kind: "logical",
                op: "&&",
                // The target test runs first: the key test may read the
                // source, which only a write onto this class may observe.
                left: {
                  kind: "logical",
                  op: "&&",
                  // The installer defines the table's own entries through
                  // the defineProperty helper before the table is ready.
                  left: varRef(staticTableReadyGlobal(info), BOOL, loc),
                  right: classValueIdentity(target, keyClass, actual, loc),
                  type: BOOL,
                  loc,
                },
                right: match(field.name, loc),
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "runtimeFence",
                  code: "SC1090",
                  message: message(field.name, info.def.jsName ?? info.def.name),
                  loc,
                },
              ],
              else_: null,
              loc,
            };
            this.staticFieldBranches.set(branch, { value: target, keyClass, actual, ready: true });
            this.fenceBranches.add(branch);
            added.push(branch);
            changed = true;
          }
        }
      }
    if (added.length > 0) {
      // The batch is one branch per class and static field, so a large program
      // reaches tens of thousands of entries: spreading them into splice()
      // passes them as call arguments and overflows the engine's argument
      // limit. Assemble the body instead, in the order successive insertions
      // at this index left.
      const body: IrStmt[] = [];
      for (let index = 0; index < at && index < helper.body.length; index++)
        body.push(helper.body[index]!);
      for (let index = added.length - 1; index >= 0; index--) body.push(added[index]!);
      for (let index = at; index < helper.body.length; index++) body.push(helper.body[index]!);
      helper.body = body;
    }
    return changed;
  }

  /** Runs ahead of every property delete once a static table is installed
   * (syncStaticTableWrites): a delete of a listed static field is refused
   * there, because the table entry would go while the class's compiled
   * code kept reading the field's native storage. */
  private staticDeleteHelper: IrFunction | null = null;

  private staticDeleteGuard(lowerer: Lowerer, loc: SrcLoc): IrFunction {
    if (this.staticDeleteHelper) return this.staticDeleteHelper;
    const params = ["target", "key"].map((name) => ({ localId: name, name, type: DYN }));
    this.staticDeleteHelper = {
      name: "%dyn.class.staticDelete",
      params,
      returnType: VOID,
      locals: params.map((param) => ({
        id: param.localId,
        name: param.name,
        type: DYN,
        mutable: false,
      })),
      body: [{ kind: "return", value: null, loc }],
      loc,
    };
    this.generated.add(this.staticDeleteHelper);
    lowerer.liftedFns.push(this.staticDeleteHelper);
    return this.staticDeleteHelper;
  }

  /** Native writes to a field an installed table lists, by global id. */
  private staticTableGlobals(
    lowerer: Lowerer,
  ): Map<string, { info: ClassInfo; name: string; type: IrType }> {
    const globals = new Map<string, { info: ClassInfo; name: string; type: IrType }>();
    for (const className of this.staticTablesInstalled) {
      const info = lowerer.classes.get(className);
      if (!info) continue;
      for (const field of staticTableFields(lowerer, info)) {
        const type = info.staticFields.find(
          (candidate) => candidate.globalId === field.globalId,
        )?.type;
        if (type) globals.set(field.globalId, { info, name: field.name, type });
      }
    }
    return globals;
  }

  /** Per function, the body whose native static writes already update the
   * tables and the number of installed tables it was synced for. */
  private readonly syncedBodies = new Map<IrFunction, { body: IrStmt[]; version: number }>();

  /** Keeps each installed table's data properties equal to the native
   * storage. The table holds a static field as an own data property, as
   * Node's class object does, but the class's compiled code reads and writes
   * the field's native global: every native write to a listed field also
   * stores the new value in the table, once the table is installed (the
   * class statement's static initializers run before it). */
  private syncStaticTableWrites(lowerer: Lowerer, functions: readonly IrFunction[]): boolean {
    if (this.staticTablesInstalled.size === 0) return false;
    const globals = this.staticTableGlobals(lowerer);
    if (globals.size === 0) return false;
    const version = this.staticTablesInstalled.size;
    let changed = false;
    if (!this.propertyBag) {
      this.propertyBag = classPropertiesHelper(lowerer, functions[0]!.loc);
      this.generated.add(this.propertyBag);
      changed = true;
    }
    for (const fn of functions) {
      const synced = this.syncedBodies.get(fn);
      if (synced?.body === fn.body && synced.version === version) continue;
      const writes = (body: IrStmt[]): boolean => {
        let found = false;
        const stmt = (node: IrStmt): boolean => {
          if (found) return false;
          if (isStaticTableSync(node)) return true;
          if (node.kind === "assign" && globals.has(node.localId)) found = true;
          return !found && everyStmtChild(node, expr, stmt);
        };
        const expr = (node: IrExpr): boolean => {
          if (found) return false;
          if (isStaticTableSyncExpr(node)) return true;
          if (node.kind === "incDec" && globals.has(node.localId)) found = true;
          if (
            node.kind === "libCall" &&
            (STATIC_DELETE_CALLS.has(node.fn) || STATIC_SOURCE_CALLS.has(node.fn))
          )
            found = true;
          return !found && everyExprChild(node, expr, stmt);
        };
        body.every(stmt);
        return found;
      };
      if (!writes(fn.body)) {
        this.syncedBodies.set(fn, { body: fn.body, version });
        continue;
      }
      const tableStore = (globalId: string, stored: IrExpr, loc: SrcLoc): IrStmt => {
        const { info, name } = globals.get(globalId)!;
        return {
          kind: "if",
          cond: varRef(staticTableReadyGlobal(info), BOOL, loc),
          then: [
            this.staticTableStore(
              lowerer.coerceToExpected(classValueRef(lowerer, info, info.decl!), DYN),
              { kind: "strLit", value: name, type: STRING, loc },
              lowerer.coerceToExpected(stored, DYN),
              loc,
            ),
          ],
          else_: null,
          loc,
        };
      };
      const temp = (type: IrType, mutable = false): string => {
        const id = `%staticTableWrite.${this.staticTableTemps++}`;
        fn.locals.push({ id, name: id, type, mutable });
        return id;
      };
      // The new value goes to the table first: a property the program made
      // non-writable throws there, before the native storage changes.
      const stmt = (node: IrStmt): IrStmt => {
        if (isStaticTableSync(node)) return node;
        const mapped = mapStmtChildren(node, expr, stmt);
        if (mapped.kind !== "assign" || !globals.has(mapped.localId)) return mapped;
        const { type } = globals.get(mapped.localId)!;
        const next = temp(type);
        const loc = mapped.loc;
        return {
          kind: "block",
          body: [
            { kind: "varDecl", localId: next, init: mapped.value, loc },
            tableStore(mapped.localId, varRef(next, type, loc), loc),
            { ...mapped, value: varRef(next, type, loc) },
          ],
          loc,
        };
      };
      const expr = (node: IrExpr): IrExpr => {
        if (isStaticTableSyncExpr(node)) return node;
        const mapped = mapExprChildren(node, expr, stmt);
        if (mapped.kind === "libCall" && STATIC_SOURCE_CALLS.has(mapped.fn)) {
          // The target and every source, evaluated in order, pass the guard
          // before the copy or the definition runs.
          const loc = mapped.loc;
          const [target, sources] = mapped.args;
          const guard = this.staticSourceGuard(lowerer, mapped.fn, loc).name;
          const targetLocal = temp(target!.type);
          const targetRead = (): IrExpr =>
            lowerer.coerceToExpected(varRef(targetLocal, target!.type, loc), DYN);
          const stmts: IrStmt[] = [{ kind: "varDecl", localId: targetLocal, init: target!, loc }];
          const check = (source: IrExpr): IrStmt => ({
            kind: "exprStmt",
            expr: {
              kind: "call",
              callee: guard,
              args: [targetRead(), lowerer.coerceToExpected(source, DYN)],
              type: VOID,
              loc,
            },
            loc,
          });
          let sourcesArg: IrExpr;
          if (mapped.fn === "dyn.assignAll" && sources!.kind === "dynArrLit") {
            const elems = sources!.elems.map((elem) => {
              const local = temp(elem.type);
              stmts.push({ kind: "varDecl", localId: local, init: elem, loc });
              return varRef(local, elem.type, loc);
            });
            for (const elem of elems) stmts.push(check(elem));
            sourcesArg = { ...sources!, elems };
          } else if (mapped.fn === "dyn.assignAll") {
            // A source list built at run time (Object.assign as a value,
            // with its rest array): each source passes the guard in turn.
            const local = temp(sources!.type);
            stmts.push({ kind: "varDecl", localId: local, init: sources!, loc });
            stmts.push({
              kind: "exprStmt",
              expr: {
                kind: "call",
                callee: this.staticSourceListGuard(lowerer, guard, loc).name,
                args: [
                  targetRead(),
                  lowerer.coerceToExpected(varRef(local, sources!.type, loc), DYN),
                ],
                type: VOID,
                loc,
              },
              loc,
            });
            sourcesArg = varRef(local, sources!.type, loc);
          } else {
            const local = temp(sources!.type);
            stmts.push({ kind: "varDecl", localId: local, init: sources!, loc });
            stmts.push(check(varRef(local, sources!.type, loc)));
            sourcesArg = varRef(local, sources!.type, loc);
          }
          return {
            kind: "seqExpr",
            stmts,
            result: {
              ...mapped,
              args: [varRef(targetLocal, target!.type, loc), sourcesArg, ...mapped.args.slice(2)],
            },
            type: mapped.type,
            loc,
          };
        }
        if (mapped.kind === "libCall" && STATIC_DELETE_CALLS.has(mapped.fn)) {
          // The delete's target and key, evaluated once, pass the guard first.
          const loc = mapped.loc;
          const [target, key, ...rest] = mapped.args;
          const targetLocal = temp(target!.type);
          const keyLocal = temp(key!.type);
          const targetRead = varRef(targetLocal, target!.type, loc);
          // A key of any other kind converts with ToPropertyKey once, here,
          // when the target is a function (a class value): the guard and the
          // delete then see the same key, and its conversion runs once.
          const keyInit: IrExpr =
            key!.type.kind === "dyn"
              ? {
                  kind: "ternary",
                  cond: {
                    kind: "dynTest",
                    test: "function",
                    value: lowerer.coerceToExpected(targetRead, DYN),
                    type: BOOL,
                    loc,
                  },
                  then: { kind: "libCall", fn: "dyn.propertyKey", args: [key!], type: DYN, loc },
                  else_: key!,
                  type: DYN,
                  loc,
                }
              : key!;
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: targetLocal, init: target!, loc },
              { kind: "varDecl", localId: keyLocal, init: keyInit, loc },
              {
                kind: "exprStmt",
                expr: {
                  kind: "call",
                  callee: this.staticDeleteGuard(lowerer, loc).name,
                  args: [
                    lowerer.coerceToExpected(varRef(targetLocal, target!.type, loc), DYN),
                    lowerer.coerceToExpected(varRef(keyLocal, key!.type, loc), DYN),
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              },
            ],
            result: {
              ...mapped,
              args: [
                varRef(targetLocal, target!.type, loc),
                varRef(keyLocal, key!.type, loc),
                ...rest,
              ],
            },
            type: mapped.type,
            loc,
          };
        }
        if (mapped.kind !== "incDec" || !globals.has(mapped.localId)) return mapped;
        const { type } = globals.get(mapped.localId)!;
        const loc = mapped.loc;
        const { info, name } = globals.get(mapped.localId)!;
        if (type.kind !== "f64") {
          // A non-number update has no store to run ahead of the native one.
          const result = temp(type);
          return {
            kind: "seqExpr",
            stmts: [
              {
                kind: "if",
                cond: varRef(staticTableReadyGlobal(info), BOOL, loc),
                then: [
                  {
                    kind: "runtimeFence",
                    code: "SC1090",
                    message: `'${mapped.op}${mapped.op}' on the non-number static field '${name}' of a class whose statics are reflected is not supported yet`,
                    loc,
                  },
                ],
                else_: null,
                loc,
              },
              { kind: "varDecl", localId: result, init: mapped, loc },
            ],
            result: varRef(result, type, loc),
            type,
            loc,
          };
        }
        const old = temp(type);
        const next = temp(type);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: old, init: varRef(mapped.localId, type, loc), loc },
            {
              kind: "varDecl",
              localId: next,
              init: {
                kind: "bin",
                op: mapped.op,
                left: varRef(old, type, loc),
                right: { kind: "numLit", value: 1, type: F64, loc },
                type,
                loc,
              },
              loc,
            },
            tableStore(mapped.localId, varRef(next, type, loc), loc),
            { kind: "assign", localId: mapped.localId, value: varRef(next, type, loc), loc },
          ],
          result: varRef(mapped.prefix ? next : old, type, loc),
          type,
          loc,
        };
      };
      fn.body = fn.body.map(stmt);
      this.syncedBodies.set(fn, { body: fn.body, version });
      this.sites.forget(fn);
      changed = true;
    }
    return changed;
  }

  /** Installs the static property table of every class value the program
   * boxes (class-static-tables.ts): a keyed read through `any`, Reflect and
   * the descriptor APIs answer from it. The table links to the base's and a
   * slot typed with a class can hold any program descendant, so the program
   * ancestors and descendants of each boxed class get one too. */
  private installStaticTables(lowerer: Lowerer, functions: readonly IrFunction[]): boolean {
    if (this.boxedConstructors.size === 0) return false;
    const candidates = new Map<string, ClassInfo>();
    const add = (info: ClassInfo | null): void => {
      if (info) candidates.set(info.def.name, info);
    };
    // A boxed class's descendants are found by walking a reverse map of the
    // chain `isSubclassOf` follows (each class's bases and generic families)
    // instead of testing every class in the program against every boxed
    // class, which grew with the product of the two.
    const children = new Map<string, string[]>();
    const order = new Map<string, number>();
    for (const other of lowerer.classes.values()) {
      order.set(other.def.name, order.size);
      for (const parent of superclassNames(other)) {
        let list = children.get(parent);
        if (list === undefined) children.set(parent, (list = []));
        list.push(other.def.name);
      }
    }
    const descendants = (className: string): string[] =>
      // The scan this replaces visited classes in declaration order.
      descendantClasses(children, className).sort(
        (left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0),
      );
    for (const name of this.boxedConstructors) {
      const info = lowerer.classes.get(name);
      if (!info) continue;
      add(info);
      for (let base = info.base; base; base = base.base) add(base);
      for (const otherName of descendants(info.def.name)) {
        const other = lowerer.classes.get(otherName);
        // A slot typed with the boxed class can only hold a descendant this
        // build retains (classCanBeConstructed). A descendant whose
        // constructor the reachable graph dropped has no instance and no
        // class value to reflect on, and installing its table would name its
        // class value — pulling its declaration-time code into a library
        // graph that does not reach it.
        if (other !== undefined && lowerer.classCanBeConstructed(other)) add(other);
      }
    }
    // Ancestors install first: a table links to its base's, so the base's
    // members are there when an inherited name resolves through it.
    const depth = (info: ClassInfo): number => {
      let n = 0;
      for (let base = info.base; base; base = base.base) n++;
      return n;
    };
    let changed = false;
    for (const info of [...candidates.values()].sort((left, right) => depth(left) - depth(right))) {
      if (this.staticTablesInstalled.has(info.def.name)) continue;
      // A base this pass did not install (an ineligible one, whose fence
      // stays) leaves the chain incomplete: this class keeps its fence.
      let ready = true;
      for (let base = info.base; base; base = base.base)
        if (!this.staticTablesInstalled.has(base.def.name)) ready = false;
      if (!ready || !classStaticsRepresentable(lowerer, info)) continue;
      if (!insertClassStaticsInstall(lowerer, info, functions)) continue;
      this.staticTablesInstalled.add(info.def.name);
      changed = true;
    }
    return changed;
  }
  /** Whether a class value boxed into the checked-dynamic tree was
   * registered with the Node island runtime (method table + constructor
   * helper), once per class. */
  private readonly islandRegistered = new Set<string>();

  /** Registers every class value the program boxes with the Node island
   * runtime (nodeIsland.classMethodsOf): island code that receives the class
   * value constructs it through the registered constructor helper, and its
   * instances answer the class's methods (NI-6). Programs without islands
   * keep their IR. */
  private installIslandClassRegistration(
    lowerer: Lowerer,
    functions: readonly IrFunction[],
  ): boolean {
    if (!lowerer.hasNodeIslands() || this.boxedConstructors.size === 0) return false;
    let changed = false;
    for (const name of this.boxedConstructors) {
      if (this.islandRegistered.has(name)) continue;
      const info = lowerer.classes.get(name);
      if (!info || !info.decl || info.def.runtime || info.generic || info.localClass) continue;
      // A class EXPRESSION registers like a declaration: `const A = class {
      // ... }` (the form bundlers write for a class) boxes the expression's
      // class value, and the helper names it through the class's IR name. An
      // anonymous expression has no name node, so the class itself is the
      // blame for a refused member table.
      const blame: ts.Node = info.decl.name ?? info.decl;
      /* An island representative gets the bridge's own Symbol.hasInstance,
       * so a hook the class (or an ancestor) defines would be silently
       * replaced and island `instanceof` would answer by the class
       * hierarchy where the hook would deny, or where it would throw.
       * Refuse the crossing by name rather than swap the hook. */
      if (classDeclaresHasInstanceHook(info))
        lowerer.noLowering(
          "a class with a Symbol.hasInstance hook that crosses into a Node island",
          info.decl,
          "island instanceof answers by the class hierarchy alone, so the hook would be silently replaced",
        );
      const loc = locOf(info.decl);
      let builder: IrExpr | null = null;
      let ctor: IrExpr | null = null;
      try {
        builder = classMethodsBuilder(lowerer, info.decl, blame, loc);
        ctor = classConstructHelper(lowerer, info.decl, loc);
      } catch (error) {
        if (!(error instanceof PoisonError)) throw error;
        continue;
      }
      if (ctor === null) continue;
      if (
        !insertIslandClassRegistration(
          lowerer,
          info,
          functions,
          builder ?? dynUndefinedExpr(loc),
          ctor,
        )
      )
        continue;
      this.islandRegistered.add(name);
      changed = true;
    }
    return changed;
  }

  private readonly boxedConstructors = new Set<string>();
  /** Every class a boxed value was statically typed as, runtime error
   * classes included: the value's capsule can be any of its subclasses. */
  private readonly boxedStatic = new Set<string>();
  private readonly dispatches = new Map<string, Dispatch>();
  /** Per receiver local of a call rewritten for a getter-only name, the
   * classes whose instances it already reads the getter on. A later wave
   * that reaches another class with the getter rewrites the fallback call
   * for that class. */
  private readonly getterReceivers = new Map<string, ReadonlySet<string>>();
  private readonly properties = new Map<string, PropertyDispatch>();
  private readonly computed = new Map<
    string,
    Omit<PropertyDispatch, "name"> & {
      keyLocal: string;
      branchIndex: number;
      dynamicKey: boolean;
      numericKey: boolean;
      /** Whether a receiver at one of the helper's call sites can be a
       * compiled class instance (receiverCanBeInstance). Only then does the
       * helper get a branch per boxed class and a class key table; a receiver
       * that can only be a record, array or other builtin value matches no
       * class, and reading class state for it would expose values its own
       * dynamic code cannot reach. */
      instances: boolean;
      probe: "in" | "own" | "enumerable" | undefined;
      /** The operation the helper's per-class key tables answer
       * (computedTableOperation). */
      operation: string;
      /** The helper's fallthrough applied to the value itself instead of its
       * property bag: the access the runtime answers on the value's view,
       * as it does for a key written as a literal. */
      view: () => IrStmt[];
      /** Whether the value's property bag has the key as an own property. */
      bagHas: () => IrExpr;
    }
  >();
  /** The key table of each class, by operation and class name. A class has
   * one table per operation, shared by every dispatch helper of that
   * operation. */
  private readonly computedClassHelpers = new Map<string, IrFunction>();
  private normalization: IrFunction | null = null;
  private normalizationKey = "";
  private staticPropertyBag: IrFunction | null = null;
  private readonly staticBagClasses = new Set<string>();
  private propertyBag: IrFunction | null = null;
  private readonly errorStrings = new Map<string, IrFunction>();
  private readonly bagClasses = new Set<string>();
  private readonly bagInitializers = new Map<string, Extract<IrStmt, { kind: "fieldSet" }>[]>();
  private readonly typedPropertyBags = new Map<string, IrFunction>();
  /** Per-class prototype selection for new property bags (bagPrototypeHelper). */
  private readonly bagPrototypeHelpers = new Map<string, IrFunction>();
  private readonly readPropertyBags: {
    helper: IrFunction;
    initialize: Extract<IrStmt, { kind: "fieldSet" }>;
    orEmpty?: boolean;
    /** An absent bag answers the prototype it would be created from. */
    lookup?: boolean;
  }[] = [];
  /** Read-only bags of exactly one class (exactPropertyBag), by class,
   * whether an absent bag reads as a fresh empty object, and whether it
   * reads as its prototype (lookup). */
  private readonly exactPropertyBags = new Map<string, IrFunction>();
  private readonly generated = new Set<IrFunction>();
  /** Protocol dispatch helpers and callee reads whose receivers normalize. */
  private readonly protocols: IrFunction[] = [];
  private constructDispatch: IrFunction | null = null;
  private readonly constructors = new Map<string, ClassInfo>();
  private readonly constructed = new Set<string>();
  private readonly instanceTests = new Map<string, Set<string>>();
  private readonly jsonPrototypes = new Set<string>();
  private serializesClasses = false;
  /** Whether the program can delete an error's own `stack`
   * (mayDeleteOwnStack); undefined until a class asks. */
  private deletesOwnStack: boolean | undefined;
  private descriptorHelper: IrFunction | null = null;
  private prototypeHelper: IrFunction | null = null;
  /** Whether a read through prototypeHelper can pass it an instance. The
   * compiler's own reads for a class's heritage pass a class value, whose
   * prototype is never chosen by an object's class. */
  private prototypeOfInstances = false;
  private readonly prototypeClasses = new Set<string>();
  /** The stand-in prototype object of each class without prototype data
   * (prototypeStandIn), by class name. */
  private readonly prototypeStandIns = new Set<string>();
  /** The prototype reads of identity walks, by libCall, and the classes
   * each one answers for boxed instances. */
  private readonly prototypeIdentityHelpers = new Map<
    "dyn.getPrototype" | "dyn.classTestPrototype",
    { fn: IrFunction; classes: Set<string> }
  >();
  /** `value instanceof Error` through Error.prototype: boxed instances of
   * classes with a heritage evaluated at run time test their prototype
   * data's chain. */
  private errorPrototypeHelper: IrFunction | null = null;
  private readonly errorPrototypeClasses = new Set<string>();
  private readonly instancePrototypes = new Map<string, { fn: IrFunction; classes: Set<string> }>();
  private readonly checkedCasts = new Map<string, { fn: IrFunction; classes: Set<string> }>();
  /** The for-in key helpers, by libCall (dyn and native string[] keys). */
  private readonly enumerations = new Map<"dyn.forInKeys" | "dyn.forInKeyStrings", IrFunction>();
  private readonly enumerationClasses = new Set<string>();
  /** OrdinaryToPrimitive over boxed class instances, by hint, and the
   * per-class method calls its arms make. */
  private readonly toPrimitives = new Map<
    ToPrimitiveHint,
    { fn: IrFunction; classes: Set<string> }
  >();
  private readonly toPrimitiveCalls = new Map<string, IrFunction>();
  /** `value.valueOf()` and `value.toString()` on a dynamic receiver: a test
   * for boxed instances of classes declaring the method, and the call. */
  private readonly conversionCalls = new Map<
    "valueOf" | "toString",
    { test: IrFunction; call: IrFunction; classes: Set<string> }
  >();

  process(lowerer: Lowerer, functions: readonly IrFunction[]): boolean {
    // Dispatch tables grow between worklist waves. Keep their normalization
    // entry ahead of every newly inserted branch after rebuilding the tables.
    for (const fn of this.normalizedDispatches()) {
      const first = fn.body[0];
      if (
        first?.kind === "assign" &&
        first.value.kind === "call" &&
        first.value.callee === this.normalization?.name
      )
        fn.body.shift();
    }
    let changed = this.caughtDispatch.process(lowerer, functions, this.sites);
    changed = refreshErrorMethodDispatch(lowerer, functions) || changed;
    changed = refreshClassMethodValueSelections(lowerer) || changed;
    changed = refreshErrorPropertyDispatch(lowerer, functions) || changed;
    changed =
      this.generatorDispatch.process(lowerer, functions, this.generated, this.sites) || changed;
    changed = this.constructionDispatch.process(lowerer, functions, this.sites) || changed;
    this.revalidateDemand(lowerer);
    const seenTypes = new Set<string>();
    const rewrite = new Set<IrFunction>();
    const toPrimitiveSites = new Set<IrFunction>();
    const hasKeySites = new Set<IrFunction>();
    const caughtSites = new Set<IrFunction>();
    // dynamic-class-report.ts follows the same parts of a type to say where
    // a class became a dynamic value: a part added here is added there.
    const discover = (type: IrType): void => {
      const key = typeKey(type);
      if (seenTypes.has(key)) return;
      seenTypes.add(key);
      if (type.kind === "object") {
        this.boxedStatic.add(type.className);
        if (isDynTypedRefType(type)) this.boxed.add(type.className);
      } else if (type.kind === "classval") this.boxedConstructors.add(type.className);
      else if (type.kind === "array") {
        this.boxedArrayElems.add(typeKey(type.elem));
        discover(type.elem);
      } else if (type.kind === "record") {
        const shape = lowerer.shapes.get(type.shapeId);
        shape?.fields.forEach((field) => discover(field.type));
        if (shape?.indexValue) discover(shape.indexValue);
      } else if (type.kind === "union") lowerer.unions.get(type.unionId)?.arms.forEach(discover);
      else if (type.kind === "func") discover(type.ret);
      else if (type.kind === "promise") discover(type.inner);
    };
    const boxedBefore = this.boxed.size;
    const boxedConstructorsBefore = this.boxedConstructors.size;
    for (const fn of functions) {
      const found = this.sites.of(fn);
      for (const type of found.viewReadArgs) this.noteViewReadDemand(lowerer, type);
      if (found.viewReadOpen) this.viewReadAll = true;
      // Generated helpers' own dynamic fallbacks are not reflection sites:
      // the dispatch prototype helper walks dyn.getPrototype over every
      // boxed class, and reading that as demand would emit tables for the
      // whole program. Exclude this pass's helper functions by identity (no
      // name heuristic: a user class named dyn, obj or dict names its own
      // methods the same way); source closures are never in the set.
      if (!this.generated.has(fn)) {
        for (const type of found.reflectArgs) this.noteReflectDemand(lowerer, type);
        if (found.reflectOpen) this.reflectAll = true;
      }
      for (const type of found.toJsonArgs) this.noteToJsonDemand(lowerer, type);
      // A replacer that may be a function can hand the serializer class
      // instances the root's type never mentions: their `toJSON` hooks are
      // the hooks Node applies when it reaches them, so every boxed class
      // keeps one. The indicator is read from the module's current IR
      // (dispatch-sites), so a reused unit still counts.
      if (found.toJsonOpen || found.jsonReplacer) this.toJsonAll = true;
      // A class starts tracking its own fields during this pass.
      for (const { type, fieldClass } of found.boxing)
        if (fieldClass === undefined || lowerer.classes.get(fieldClass)?.def.tracksOwnFields)
          discover(type);
      if (found.serializes) this.serializesClasses = true;
      if (found.conversions) toPrimitiveSites.add(fn);
      if (found.dispatches) rewrite.add(fn);
      if (found.keyTests) hasKeySites.add(fn);
      if (found.caughtClassTests) caughtSites.add(fn);
    }
    // The classes this pass found join the tables in a fixed order, not in
    // the order the scan met them.
    sortAdded(lowerer, this.boxed, boxedBefore);
    sortAdded(lowerer, this.boxedConstructors, boxedConstructorsBefore);
    changed = this.installStaticTables(lowerer, functions) || changed;
    changed = this.installIslandClassRegistration(lowerer, functions) || changed;
    changed = this.branchComputedStaticWrites(lowerer) || changed;
    changed = this.branchStaticDescriptorWrites(lowerer) || changed;
    changed = this.syncStaticTableWrites(lowerer, functions) || changed;
    changed = this.caughtDispatch.dynamicPayloads(lowerer, caughtSites, this.boxed) || changed;
    if (this.boxed.size === 0 && rewrite.size === 0) return changed;
    const converting = this.convertingHints(lowerer);
    const calling = this.calledConversions(lowerer);
    if (converting.size || calling.size) for (const fn of toPrimitiveSites) rewrite.add(fn);
    const prototypeMembers = this.prototypeMemberNames(lowerer);
    if (prototypeMembers.size) for (const fn of hasKeySites) rewrite.add(fn);
    for (const fn of functions) {
      if (
        !fn.name.startsWith("%dyn.class.instanceof:") &&
        !fn.name.startsWith("%dyn.class.valueInstanceof:")
      )
        continue;
      const target = fn.name.slice(fn.name.indexOf(":") + 1);
      let checked = this.instanceTests.get(fn.name);
      if (!checked) {
        checked = new Set();
        this.instanceTests.set(fn.name, checked);
      }
      for (const className of this.boxed) {
        if (checked.has(className)) continue;
        checked.add(className);
        const subtype = className === target || lowerer.isSubclassOf(className, target);
        if (!subtype && !lowerer.isSubclassOf(target, className)) continue;
        const loc = fn.loc;
        const value = varRef("value", DYN, loc);
        const type: IrType = { kind: "object", className };
        const result: IrExpr =
          subtype && fn.params[1] && lowerer.classes.get(target)?.localClass
            ? {
                kind: "instanceOfValue",
                value: { kind: "dynCheck", value, type, loc },
                classValue: varRef("class", fn.params[1].type, loc),
                type: BOOL,
                loc,
              }
            : subtype
              ? { kind: "boolLit", value: true, type: BOOL, loc }
              : {
                  kind: "instanceOf",
                  value: { kind: "dynCheck", value, type, loc },
                  className: target,
                  type: BOOL,
                  loc,
                };
        fn.body.unshift({
          kind: "if",
          cond: {
            kind: "libCall",
            fn: "dyn.typedRefIs",
            args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
            type: BOOL,
            loc,
          },
          then: [{ kind: "return", value: result, loc }],
          else_: null,
          loc,
        });
        changed = true;
      }
    }
    if (!this.propertyBag) {
      this.propertyBag = classPropertiesHelper(lowerer, functions[0]!.loc);
      this.generated.add(this.propertyBag);
      changed = true;
    }
    for (const className of this.boxed) {
      const info = lowerer.classes.get(className);
      if (!info || info.builtinEmitter || info.builtinStream || info.builtinError) continue;
      if (info.symbolFields && info.def.symbolFields === undefined) {
        info.def.symbolFields = [...info.symbolFields].flatMap(
          ([symbol, field]): NonNullable<IrClassDef["symbolFields"]> => {
            if (typeof symbol !== "string") {
              const global = lowerer.globalsBySymbol.get(symbol);
              if (global?.type.kind === "symbol") return [{ field, globalId: global.id }];
            } else {
              const registry = registeredSymbolDescriptionOf(symbol);
              if (registry !== null) return [{ field, registry }];
            }
            const wellKnown = wellKnownSymbolOfField(field);
            return wellKnown === null ? [] : [{ field, wellKnown }];
          },
        );
      }
      const tagged = (current: ClassInfo): ClassInfo[] => [
        current,
        ...current.subclasses.flatMap(tagged),
      ];
      for (const current of tagged(info)) {
        if (current.def.stringTagHelper !== undefined) continue;
        const fn = stringTagHelper(lowerer, current, functions[0]!.loc);
        if (!fn) continue;
        current.def.stringTagHelper = fn.name;
        this.generated.add(fn);
        lowerer.liftedFns.push(fn);
        changed = true;
      }
      for (const current of tagged(info)) {
        // Emit accessors only when a consumer can materialize this class:
        // with none that can hold the class no view reads them. A class only
        // reached by a no-replacer JSON.stringify keeps its `toJSON` hook,
        // which the runtime looks up on the view before reading fields.
        const allAccessors = this.viewAccessorsNeeded(current.def.name);
        const toJsonOnly =
          !allAccessors && (this.toJsonAll || this.toJsonClasses.has(current.def.name));
        if (!allAccessors && !toJsonOnly) continue;
        // A table an earlier pass emitted is extended here rather than
        // treated as final: a consumer first reached from a `toJSON` getter
        // body is lowered in a later pass, and the accessors it reads are
        // added to the class's table then.
        const entries: NonNullable<IrClassDef["viewAccessors"]> = [
          ...(current.def.viewAccessors ?? []),
        ];
        const listed = new Set(entries.map((entry) => entry.member));
        for (const { member, ret } of viewAccessorsOf(lowerer, current)) {
          if (toJsonOnly && member !== "get:toJSON") continue;
          if (listed.has(member)) continue;
          const fn = viewAccessorHelper(lowerer, current, member, ret, functions[0]!.loc);
          entries.push({ member, helper: fn.name });
          listed.add(member);
          this.generated.add(fn);
          lowerer.liftedFns.push(fn);
          changed = true;
        }
        if (entries.length > 0) current.def.viewAccessors = entries;
        if (CHECK_VIEW_ACCESSORS)
          checkViewAccessorTable(
            current.def.name,
            this.boxed.has(className),
            entries,
            (name) => lowerer.liftedFnNamed(name) !== undefined,
          );
      }
      if (
        this.prototypeHelper &&
        !this.prototypeClasses.has(className) &&
        this.reflectClassNeeded(className)
      ) {
        this.prototypeClasses.add(className);
        const loc = this.prototypeHelper.loc;
        const type: IrType = { kind: "object", className };
        const value = varRef("value", DYN, loc);
        const prototype = reflectClassPrototype(lowerer, info, loc, {
          kind: "dynCheck",
          value,
          type,
          loc,
        });
        if (prototype)
          this.prototypeHelper.body.unshift({
            kind: "if",
            cond: {
              kind: "libCall",
              fn: "dyn.typedRefIs",
              args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
              type: BOOL,
              loc,
            },
            then: [{ kind: "return", value: prototype, loc }],
            else_: null,
            loc,
          });
        changed = true;
      }
      if (
        this.errorPrototypeHelper &&
        !this.errorPrototypeClasses.has(className) &&
        hasRuntimeHeritage(info)
      ) {
        this.errorPrototypeClasses.add(className);
        const loc = this.errorPrototypeHelper.loc;
        const type: IrType = { kind: "object", className };
        const value = varRef("value", DYN, loc);
        const prototype = classPrototypeData(lowerer, info, loc, {
          kind: "dynCheck",
          value,
          type,
          loc,
        });
        if (prototype)
          this.errorPrototypeHelper.body.unshift({
            kind: "if",
            cond: {
              kind: "libCall",
              fn: "dyn.typedRefIs",
              args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "return",
                value: {
                  kind: "libCall",
                  fn: "dyn.inheritsErrorPrototype",
                  args: [prototype],
                  type: BOOL,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          });
        changed = true;
      }
      if (
        this.serializesClasses &&
        !this.jsonPrototypes.has(className) &&
        info.decl &&
        findMethodOn(lowerer, info, "toJSON")
      ) {
        this.jsonPrototypes.add(className);
        const loc = this.propertyBag.loc;
        const method = classMethodValue(lowerer, info.decl, info, "toJSON", loc);
        const prototype = method ? classPrototypeData(lowerer, info, loc) : null;
        const helper = lowerer.liftedFnNamed(info.def.prototypeDataHelper);
        const init = helper?.body[0];
        if (
          !info.prototypeReflectionReady &&
          method &&
          prototype &&
          init?.kind === "if" &&
          canConvertToDyn(
            method.type,
            (id) => lowerer.shapes.get(id),
            (id) => lowerer.unions.get(id),
          )
        ) {
          const descriptor: IrStmt = {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.defineProperty",
              args: [
                prototype,
                {
                  kind: "dynFrom",
                  value: { kind: "strLit", value: "toJSON", type: STRING, loc },
                  type: DYN,
                  loc,
                },
                {
                  kind: "dynObjLit",
                  fields: [
                    {
                      key: { kind: "strLit", value: "value", type: STRING, loc },
                      value: { kind: "dynFrom", value: method, type: DYN, loc },
                    },
                    ...["writable", "configurable"].map((key): { key: IrExpr; value: IrExpr } => ({
                      key: { kind: "strLit", value: key, type: STRING, loc },
                      value: {
                        kind: "dynFrom",
                        value: { kind: "boolLit", value: true, type: BOOL, loc },
                        type: DYN,
                        loc,
                      },
                    })),
                  ],
                  type: DYN,
                  loc,
                },
              ],
              type: DYN,
              loc,
            },
            loc,
          };
          init.then.push(descriptor);
          changed = true;
        }
      }
    }
    // The runtime boxes a class instance as its exact class, so a value
    // boxed at a base (or Error) static type reaches the identity views as
    // any subclass's capsule.
    for (const helper of this.prototypeIdentityHelpers.values())
      for (const [className, info] of lowerer.classes) {
        if (helper.classes.has(className)) continue;
        if (info.builtinEmitter || info.builtinStream || info.builtinError) continue;
        if (!isDynTypedRefType({ kind: "object", className })) continue;
        if (
          !this.boxed.has(className) &&
          ![...this.boxedStatic].some((base) => lowerer.isSubclassOf(className, base))
        )
          continue;
        helper.classes.add(className);
        const loc = helper.fn.loc;
        const type: IrType = { kind: "object", className };
        const value = varRef("value", DYN, loc);
        // A class with no prototype data in its chain (one extending
        // Error, or with no methods) has no prototype a program can name:
        // an object of the class's own stands in, so instances of one class
        // share it (`Object.getPrototypeOf(a) === Object.getPrototypeOf(b)`),
        // other prototypes differ from it, and an instanceof walk (through
        // Object.prototype to null) answers false instead of reaching the
        // reflection refusal. A function-local class is a new class at
        // each evaluation of its declaration, so its instances answer with
        // the prototype of their own class value instead.
        const answer = (name: string): IrStmt[] | null => {
          const of = lowerer.classes.get(name)!;
          const prototype =
            hasClassPrototypeData(of) || of.localClass
              ? classPrototypeData(lowerer, of, loc, {
                  kind: "dynCheck",
                  value,
                  type: { kind: "object", className: name },
                  loc,
                })
              : null;
          if (prototype) return [{ kind: "return", value: prototype, loc }];
          return hasClassPrototypeData(of) ? null : this.prototypeStandIn(lowerer, name, loc);
        };
        const own = answer(className);
        if (!own) {
          changed = true;
          continue;
        }
        // A capsule boxed at this class can hold a subclass instance: the
        // most derived subclass the instance belongs to answers.
        const depth = (name: string): number => {
          let n = 0;
          for (let at = lowerer.classes.get(name)?.base; at; at = at.base) n++;
          return n;
        };
        const subclasses = [...lowerer.classes.keys()]
          .filter(
            (name) =>
              name !== className &&
              lowerer.isSubclassOf(name, className) &&
              isDynTypedRefType({ kind: "object", className: name }),
          )
          .sort((a, b) => depth(b) - depth(a));
        const then: IrStmt[] = [];
        for (const name of subclasses) {
          const sub = answer(name);
          if (!sub) continue;
          then.push({
            kind: "if",
            cond: {
              kind: "instanceOf",
              value: { kind: "dynCheck", value, type, loc },
              className: name,
              type: BOOL,
              loc,
            },
            then: sub,
            else_: null,
            loc,
          });
        }
        then.push(...own);
        helper.fn.body.unshift({
          kind: "if",
          cond: {
            kind: "libCall",
            fn: "dyn.typedRefIs",
            args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
            type: BOOL,
            loc,
          },
          then,
          else_: null,
          loc,
        });
        changed = true;
      }
    let live: Map<string, Extract<IrStmt, { kind: "fieldSet" }>[]> | null = null;
    for (const plan of this.propertyReceivers(lowerer, false, false)) {
      const info = plan.info;
      const className = info.def.name;
      let instancePrototype = this.instancePrototypes.get(plan.capsule.def.name);
      if (!instancePrototype && hasClassPrototypeData(info)) {
        const name = `%class.instancePrototype:${plan.capsule.def.name}`;
        const type: IrType = { kind: "object", className: plan.capsule.def.name };
        const loc = this.propertyBag.loc;
        const fn: IrFunction = {
          name,
          params: [{ localId: "this", name: "this", type }],
          locals: [{ id: "this", name: "this", type, mutable: false }],
          returnType: DYN,
          body: [
            {
              kind: "return",
              value: {
                kind: "libCall",
                fn: "dyn.getPrototype",
                args: [{ kind: "dynObjLit", fields: [], type: DYN, loc }],
                type: DYN,
                loc,
              },
              loc,
            },
          ],
          loc,
        };
        plan.capsule.def.instancePrototypeHelper = name;
        instancePrototype = { fn, classes: new Set() };
        this.instancePrototypes.set(plan.capsule.def.name, instancePrototype);
        this.generated.add(fn);
        lowerer.liftedFns.push(fn);
      }
      if (
        instancePrototype &&
        hasClassPrototypeData(info) &&
        !instancePrototype.classes.has(className)
      ) {
        instancePrototype.classes.add(className);
        const loc = instancePrototype.fn.loc;
        const receiver = varRef("this", instancePrototype.fn.params[0]!.type, loc);
        const prototype = classPrototypeData(
          lowerer,
          info,
          loc,
          info === plan.capsule
            ? receiver
            : { kind: "downcast", value: receiver, type: { kind: "object", className }, loc },
        );
        // A class without prototype data of its own (a generic class below
        // a class that has it) has a prototype made from its nearest
        // ancestor's. Object.prototype is no answer for it: a view cannot
        // be given Object.prototype, so building one threw, and `value
        // instanceof Error` builds one.
        const returned: IrStmt = {
          kind: "return",
          value: prototype ??
            this.inheritedPrototype(lowerer, info, loc) ?? {
              kind: "libCall",
              fn: "dyn.getPrototype",
              args: [{ kind: "dynObjLit", fields: [], type: DYN, loc }],
              type: DYN,
              loc,
            },
          loc,
        };
        if (info === plan.capsule)
          instancePrototype.fn.body[instancePrototype.fn.body.length - 1] = returned;
        else
          instancePrototype.fn.body.unshift({
            kind: "if",
            cond: { kind: "instanceOf", value: receiver, className, type: BOOL, loc },
            then: [returned],
            else_: null,
            loc,
          });
        changed = true;
      }
      const needsPrototype = (current: ClassInfo): boolean =>
        hasClassPrototypeData(current) ||
        current.subclasses.some(
          (child) => lowerer.classCanBeConstructed(child) && needsPrototype(child),
        );
      const prototypeFor = (current: ClassInfo, receiver: IrExpr, loc: SrcLoc): IrExpr | null =>
        this.bagPrototype(lowerer, current, receiver, loc);
      live ??= this.liveBagInitializers();
      for (const existingInit of [
        ...(this.bagInitializers.get(className) ?? []),
        ...(live.get(className) ?? []),
      ]) {
        if (existingInit.value.kind === "dynObjLit" && needsPrototype(info)) {
          const prototype = prototypeFor(info, existingInit.obj, existingInit.loc);
          if (prototype) {
            existingInit.value = {
              kind: "libCall",
              fn: "dyn.objCreate",
              args: [prototype],
              type: DYN,
              loc: existingInit.loc,
            };
            // The initializer is a statement of the property bag helpers;
            // their reused site summaries do not see an edit inside it.
            if (this.propertyBag) this.sites.forget(this.propertyBag);
            for (const fn of this.typedPropertyBags.values()) this.sites.forget(fn);
            for (const fn of this.exactPropertyBags.values()) this.sites.forget(fn);
            changed = true;
          }
        }
      }
      let root = info;
      while (root.base && !root.base.def.runtime) root = root.base;
      const track = (current: ClassInfo): void => {
        current.def.tracksOwnFields = true;
        current.subclasses.forEach(track);
      };
      // A statically typed read of one of the family's fields consults the
      // bag (Lowerer.ownFieldBagReadable): the bag must record field
      // presence whatever class this plan names, or the read would answer
      // the prototype for a field that is still there. Asked before the
      // bagClasses early return, since the read may lower in a later round.
      if (!root.def.runtime && !root.base?.def.runtime && lowerer.ownFieldBagFamilies.has(root))
        track(root);
      if (this.bagClasses.has(plan.key)) continue;
      this.bagClasses.add(plan.key);
      this.ensurePropertyBag(info);
      if (info.decl && isJsSourceFile(ts.getSourceFileOfNode(info.decl))) {
        // Runtime-owned roots keep their dedicated property contracts. A
        // family whose fields all exist from construction and are never
        // deleted keeps a fixed layout, as TypeScript classes do.
        // null is a result too; undefined means not computed yet.
        if (this.deletedNames === undefined)
          this.deletedNames = deletedPropertyNames(lowerer.moduleOrder);
        if (!root.base?.def.runtime && !fixedFieldFamily(root, this.deletedNames)) track(root);
        // An Error family's bag records where `name` and `message` were
        // created, which the error slots do not.
        if (root.base?.def.name === "%Error") {
          const order = (current: ClassInfo): void => {
            current.def.errorBagOrder = true;
            current.subclasses.forEach(order);
          };
          order(info);
        }
      }
      const loc = this.propertyBag.loc;
      const { receiver, condition } = this.propertyReceiver(plan, loc);
      const bag: IrExpr = {
        kind: "fieldGet",
        obj: receiver,
        className,
        field: PROPERTY_BAG,
        type: DYN,
        loc,
      };
      const prototype = needsPrototype(info) ? prototypeFor(info, receiver, loc) : null;
      const initialize: Extract<IrStmt, { kind: "fieldSet" }> = {
        kind: "fieldSet",
        obj: receiver,
        className,
        field: PROPERTY_BAG,
        value: prototype
          ? { kind: "libCall", fn: "dyn.objCreate", args: [prototype], type: DYN, loc }
          : { kind: "dynObjLit", fields: [], type: DYN, loc },
        loc,
      };
      const initializers = this.bagInitializers.get(className) ?? [];
      initializers.push(initialize);
      this.bagInitializers.set(className, initializers);
      this.propertyBag.body.unshift({
        kind: "if",
        cond: condition,
        then: [
          {
            kind: "if",
            cond: { kind: "dynTest", test: "undefined", value: bag, type: BOOL, loc },
            then: [initialize],
            else_: null,
            loc,
          },
          { kind: "return", value: bag, loc },
        ],
        else_: null,
        loc,
      });
      changed = true;
    }
    refreshDescriptorGuards(lowerer);
    const byMethod = new Map<string, ClassInfo[]>();
    // A query asks every receiver about one name, and the program's dispatch
    // sites ask about thousands: index the receivers by name once per list.
    let index: ReceiverIndex | null = null;
    const indexOf = (plans: readonly PropertyReceiver[]): ReceiverIndex =>
      index?.plans === plans ? index : (index = receiverIndex(lowerer, plans));
    /** The receivers of `plans` that can answer `name`, in list order: those
     * `table` lists under it and the rooted ones. Emit-override
     * specializations (`emit:<event>`) join a class's methods while bodies
     * lower, so they keep every receiver. */
    const receiversFor = (
      plans: readonly PropertyReceiver[],
      name: string,
      table: "methods" | "members",
    ): readonly PropertyReceiver[] => {
      if (name.startsWith("emit:")) return plans;
      const found = indexOf(plans);
      const positions = (table === "methods" ? found.methods : found.members).get(name);
      return mergePositions(positions ?? [], found.rooted).map((position) => plans[position]!);
    };
    const candidates = (method: string): ClassInfo[] => {
      const found = byMethod.get(method);
      if (found) return found;
      const plans = this.propertyReceivers(lowerer, true, true, true);
      const test = ({ info, array }: PropertyReceiver): ClassInfo[] => {
        if (!info || info.fields.has(method) || info.builtinError) return [];
        // An Array subclass answers only the methods it implements: a private,
        // compiler-owned or abstract one is not its own (arrayClassAnswers).
        if (array && !arrayClassAnswers(lowerer, info, method)) return [];
        if (emitterRooted(lowerer, info) && EMITTER_METHODS.has(method)) return [info];
        if (
          emitterRooted(lowerer, info) &&
          !streamRooted(info) &&
          EMITTER_INTROSPECTION_METHODS.has(method) &&
          !findMethodOn(lowerer, info, method)
        )
          return [info];
        if (info.builtinStream) {
          return STREAM_METHODS.has(method) ||
            (STREAM_OPERATORS.has(method) && info.builtinStream !== "w")
            ? [info]
            : [];
        }
        return findMethodOn(lowerer, info, method) || findGenericMethodOn(lowerer, info, method)
          ? [info]
          : [];
      };
      const matching = receiversFor(plans, method, "methods").flatMap(test);
      if (CHECK_CANDIDATES) {
        const every = plans.flatMap(test);
        if (every.length !== matching.length || every.some((info, i) => info !== matching[i]))
          throw new InternalCompilerError(`indexed candidates for ${method} differ`);
      }
      byMethod.set(method, matching);
      return matching;
    };
    // A name some class declares as a getter, and no class as a method: on
    // an instance of such a class the call reads the member (running the
    // getter) before it evaluates the arguments, as JavaScript reads the
    // callee first, and then calls what it read. Any other receiver keeps
    // the runtime's method dispatch, which answers builtin methods of the
    // same name (`n.toFixed(2)` while a class declares `get toFixed()`).
    // The runtime reads fields and other own properties of class instances
    // that early itself (scr_dyn_prepare_method).
    const getterCapsuleTable = new Map<string, string[]>();
    const getterCapsules = (method: string): string[] => {
      let cached = getterCapsuleTable.get(method);
      if (cached !== undefined) return cached;
      const keys = new Set<string>();
      for (const { info, capsule } of this.propertyReceivers(lowerer, true))
        if (findMethodOn(lowerer, info, `get:${method}`))
          keys.add(typeKey({ kind: "object", className: capsule.def.name }));
      cached = [...keys];
      getterCapsuleTable.set(method, cached);
      return cached;
    };
    const getterCall = (
      fn: IrFunction,
      invoke: IrExpr & { kind: "dynInvoke" },
      capsules: readonly string[],
      covered: ReadonlySet<string> | undefined,
    ): IrExpr => {
      const loc = invoke.loc;
      const receiverLocal = {
        id: `${GETTER_RECEIVER}${this.getterReceivers.size}`,
        name: "receiver",
        type: DYN,
        mutable: false,
      };
      fn.locals.push(receiverLocal);
      const keys = new Set<string>(capsules);
      if (covered) for (const key of covered) keys.add(key);
      this.getterReceivers.set(receiverLocal.id, keys);
      const calleeLocal = {
        id: `%dispatch.callee.${fn.locals.length}`,
        name: "callee",
        type: DYN,
        mutable: false,
      };
      fn.locals.push(calleeLocal);
      const receiver = varRef(receiverLocal.id, DYN, loc);
      const isCapsule = (key: string): IrExpr => ({
        kind: "libCall",
        fn: "dyn.typedRefIs",
        args: [receiver, { kind: "strLit", value: key, type: STRING, loc }],
        type: BOOL,
        loc,
      });
      const cond = capsules.slice(1).reduce<IrExpr>(
        (rest, key) => ({
          kind: "ternary",
          cond: isCapsule(key),
          then: { kind: "boolLit", value: true, type: BOOL, loc },
          else_: rest,
          type: BOOL,
          loc,
        }),
        isCapsule(capsules[0]!),
      );
      const read: IrExpr = {
        kind: "seqExpr",
        stmts: [
          {
            kind: "varDecl",
            localId: calleeLocal.id,
            init: {
              kind: "dynKeyGet",
              key: { kind: "strLit", value: invoke.method, type: STRING, loc },
              value: receiver,
              type: DYN,
              loc,
            },
            loc,
          },
        ],
        result: {
          kind: "dynCall",
          callee: varRef(calleeLocal.id, DYN, loc),
          receiver,
          calleeName: invoke.calleeName,
          ...(invoke.calleeNameValue ? { calleeNameValue: invoke.calleeNameValue } : {}),
          args: invoke.args,
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
      return {
        kind: "seqExpr",
        stmts: [{ kind: "varDecl", localId: receiverLocal.id, init: invoke.recv, loc }],
        result: {
          kind: "ternary",
          cond,
          then: read,
          else_: { ...invoke, recv: receiver },
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    };
    const candidateSets = new Map<string, ReadonlySet<ClassInfo>>();
    const candidateSet = (method: string): ReadonlySet<ClassInfo> => {
      let set = candidateSets.get(method);
      if (!set) {
        set = new Set(candidates(method));
        candidateSets.set(method, set);
      }
      return set;
    };
    // Static methods matter only for methods no instance answers.
    const staticCandidateTable = new Map<string, boolean>();
    const staticCandidates = (method: string): boolean => {
      let cached = staticCandidateTable.get(method);
      if (cached !== undefined) return cached;
      cached = [...this.boxedConstructors].some((name) => {
        const info = lowerer.classes.get(name);
        return !!(info && findStaticOn(lowerer, info, method)?.method);
      });
      staticCandidateTable.set(method, cached);
      return cached;
    };
    const hasError = lowerer.classes.has("%Error");
    /** The current value of a rewrite dependency tag: the class tables a
     * site the last rewrite left in place waited on. */
    const depValue = (tag: string): string => {
      const name = tag.slice(tag.indexOf(":") + 1);
      if (tag.startsWith("method:"))
        return `${candidates(name).length}:${staticCandidates(name) ? 1 : 0}:${getterCapsules(name).length}:${hasError && name === "toString" ? 1 : 0}`;
      if (tag.startsWith("member:")) return prototypeMembers.has(name) ? "1" : "0";
      if (tag.startsWith("hint:")) return converting.has(name as ToPrimitiveHint) ? "1" : "0";
      if (tag.startsWith("call:")) return calling.has(name as "valueOf" | "toString") ? "1" : "0";
      if (tag === "error") return hasError ? "1" : "0";
      throw new InternalCompilerError(`unknown rewrite dependency ${tag}`);
    };
    for (const fn of functions) {
      // Discovery already visits every expression. Preserve bodies without
      // dispatch sites instead of rebuilding their entire typed IR tree on
      // every reachability pass. Recompute this set as new bodies appear.
      if (this.generated.has(fn) || !rewrite.has(fn)) continue;
      // A body whose last rewrite settled, with every table it deferred on
      // unchanged, cannot change again.
      const settled = !this.worklist.needsRewrite(fn, depValue);
      if (settled && !checkIncremental) continue;
      // The tables a site this rewrite leaves in place waits on. They are
      // re-checked on the next call, in case a later class fills them.
      const deferred = new Set<string>();
      // The bindings a key expression reads through, and the ones a write
      // rebinds. Only a dynamic-key site asks for them, so a body without one
      // keeps its IR walk.
      let keyTables: { initializers: Map<string, IrExpr>; written: Set<string> } | null = null;
      const keysOf = (): { initializers: Map<string, IrExpr>; written: Set<string> } => {
        if (keyTables !== null) return keyTables;
        const initializers = new Map<string, IrExpr>();
        const written = new Set<string>();
        everyStmtList(fn.body, {
          expr: (expression) => {
            if (expression.kind === "incDec" || expression.kind === "assignExpr")
              written.add(expression.localId);
            return true;
          },
          stmt: (statement) => {
            if (statement.kind === "varDecl" && statement.init)
              initializers.set(statement.localId, statement.init);
            if (statement.kind === "assign") written.add(statement.localId);
            return true;
          },
        });
        return (keyTables = { initializers, written });
      };
      const keyValue = (value: IrExpr): IrExpr => {
        const { initializers: keyInitializers, written } = keysOf();
        const visited = new Set<string>();
        while (true) {
          if (value.kind === "dynFrom") {
            value = value.value;
            continue;
          }
          if (value.kind === "libCall" && value.fn === "dyn.propertyKey") {
            value = value.args[0]!;
            continue;
          }
          if (
            value.kind === "varRef" &&
            !written.has(value.localId) &&
            !visited.has(value.localId) &&
            keyInitializers.has(value.localId)
          ) {
            visited.add(value.localId);
            value = keyInitializers.get(value.localId)!;
            continue;
          }
          return value;
        }
      };
      const rewriteExpr = (expr: IrExpr): IrExpr => {
        if (expr.kind === "dynHasKey" && prototypeMembers.has(expr.key)) {
          // A class instance's snapshot can carry its class's prototype
          // data, which holds only the methods the program reads through
          // the prototype. The computed-key form answers methods and
          // accessors from the class itself.
          const loc = expr.loc;
          const test: IrExpr = {
            kind: "libCall",
            fn: "dyn.hasKeyComputed",
            args: [
              expr.value,
              {
                kind: "dynFrom",
                value: { kind: "strLit", value: expr.key, type: STRING, loc },
                type: DYN,
                loc,
              },
            ],
            type: BOOL,
            loc,
          };
          changed = true;
          return {
            kind: "seqExpr",
            stmts: [],
            result: expr.negated
              ? { kind: "unary", op: "!", operand: test, type: BOOL, loc }
              : test,
            type: BOOL,
            loc,
          };
        }
        const called = calling.size ? this.convertMethodCall(lowerer, fn, expr, calling) : null;
        if (called) {
          changed = true;
          return called;
        }
        const converted = converting.size
          ? this.convertOperands(lowerer, fn, expr, converting)
          : null;
        if (converted) {
          changed = true;
          // A hoisting sequence revisits the operation as its child; a
          // wrapped operation continues through the rewrites below.
          if (converted.kind === "seqExpr") return converted;
          expr = converted;
        }
        if (expr.kind === "dynCheck" && isDynTypedRefType(expr.type)) {
          const type = expr.type;
          let cast = this.checkedCasts.get(type.className);
          if (!cast) {
            const loc = expr.loc;
            const fn: IrFunction = {
              name: `${CHECKED_CAST_PREFIX}${type.className}`,
              params: [{ localId: "value", name: "value", type: DYN }],
              locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
              returnType: type,
              body: [{ kind: "return", value: { ...expr, value: varRef("value", DYN, loc) }, loc }],
              loc,
            };
            cast = { fn, classes: new Set() };
            this.checkedCasts.set(type.className, cast);
            this.generated.add(fn);
            lowerer.liftedFns.push(fn);
            changed = true;
          }
          return { kind: "call", callee: cast.fn.name, args: [expr.value], type, loc: expr.loc };
        }
        if (expr.kind === "libCall" && expr.fn === "dyn.inheritsErrorPrototype") {
          if (!this.errorPrototypeHelper) {
            const loc = expr.loc;
            this.errorPrototypeHelper = {
              name: "%dyn.class.inheritsErrorPrototype",
              params: [{ localId: "value", name: "value", type: DYN }],
              locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
              returnType: BOOL,
              loc,
              body: [
                { kind: "return", value: { ...expr, args: [varRef("value", DYN, loc)] }, loc },
              ],
            };
            lowerer.liftedFns.push(this.errorPrototypeHelper);
            this.generated.add(this.errorPrototypeHelper);
            changed = true;
          }
          return {
            kind: "call",
            callee: this.errorPrototypeHelper.name,
            args: expr.args,
            type: BOOL,
            loc: expr.loc,
          };
        }
        if (
          expr.kind === "libCall" &&
          (expr.fn === "dyn.getPrototype" || expr.fn === "dyn.classTestPrototype") &&
          expr.args[0]?.kind !== "dynObjLit"
        ) {
          if (expr.prototypeIdentityOnly) {
            let helper = this.prototypeIdentityHelpers.get(expr.fn);
            if (!helper) {
              const loc = expr.loc;
              helper = {
                fn: {
                  name:
                    expr.fn === "dyn.getPrototype"
                      ? "%dyn.class.prototypeIdentity"
                      : "%dyn.class.prototypeChainIdentity",
                  params: [{ localId: "value", name: "value", type: DYN }],
                  locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
                  returnType: DYN,
                  loc,
                  body: [
                    {
                      kind: "return",
                      value: { ...expr, args: [varRef("value", DYN, loc)] },
                      loc,
                    },
                  ],
                },
                classes: new Set(),
              };
              this.prototypeIdentityHelpers.set(expr.fn, helper);
              lowerer.liftedFns.push(helper.fn);
              this.generated.add(helper.fn);
              changed = true;
            }
            return {
              kind: "call",
              callee: helper.fn.name,
              args: expr.args,
              type: DYN,
              loc: expr.loc,
            };
          }
          const read = expr.args[0];
          if (!(read?.kind === "dynFrom" && read.value.type.kind === "classval"))
            this.prototypeOfInstances = true;
          if (!this.prototypeHelper) {
            const loc = expr.loc;
            this.prototypeHelper = {
              name: "%dyn.class.getPrototype",
              params: [{ localId: "value", name: "value", type: DYN }],
              locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
              returnType: DYN,
              loc,
              body: [
                { kind: "return", value: { ...expr, args: [varRef("value", DYN, loc)] }, loc },
              ],
            };
            lowerer.liftedFns.push(this.prototypeHelper);
            this.generated.add(this.prototypeHelper);
            changed = true;
          }
          return {
            kind: "call",
            callee: this.prototypeHelper.name,
            args: expr.args,
            type: DYN,
            loc: expr.loc,
          };
        }
        if (
          expr.kind === "libCall" &&
          (expr.fn === "dyn.toString" || expr.fn === "dyn.stringConstructor") &&
          lowerer.classes.has("%Error")
        ) {
          const key = JSON.stringify([expr.fn, ...expr.args.map((arg) => typeKey(arg.type))]);
          let errorString = this.errorStrings.get(key);
          if (!errorString) {
            const loc = expr.loc;
            const params = expr.args.map((arg, i) => ({
              localId: `p.${i}`,
              name: `p${i}`,
              type: arg.type,
            }));
            const value = varRef("p.0", DYN, loc);
            errorString = {
              name: `%dyn.error.${expr.fn.slice(4)}.${this.errorStrings.size}`,
              params,
              returnType: STRING,
              locals: params.map((p) => ({
                id: p.localId,
                name: p.name,
                type: p.type,
                mutable: false,
              })),
              loc,
              body: [
                {
                  kind: "if",
                  cond: { kind: "dynTest", test: "error", value, type: BOOL, loc },
                  then: [
                    {
                      kind: "return",
                      value: {
                        kind: "dynCheck",
                        type: STRING,
                        loc,
                        value: {
                          kind: "dynCall",
                          callee: errorToStringMethod(lowerer, {
                            kind: "dynCheck",
                            value,
                            type: { kind: "object", className: "%Error" },
                            loc,
                          }),
                          receiver: value,
                          calleeName: "value.toString",
                          args: params
                            .slice(1)
                            .map((p) =>
                              lowerer.coerceToExpected(varRef(p.localId, p.type, loc), DYN),
                            ),
                          type: DYN,
                          loc,
                        },
                      },
                      loc,
                    },
                  ],
                  else_: null,
                  loc,
                },
                {
                  kind: "return",
                  value: { ...expr, args: params.map((p) => varRef(p.localId, p.type, loc)) },
                  loc,
                },
              ],
            };
            this.errorStrings.set(key, errorString);
            this.generated.add(errorString);
            lowerer.liftedFns.push(errorString);
            changed = true;
          }
          return {
            kind: "call",
            callee: errorString.name,
            args: expr.args,
            type: STRING,
            loc: expr.loc,
          };
        }
        if (
          expr.kind === "call" &&
          (expr.callee === this.propertyBag!.name || expr.callee === "%dyn.class.readProperties")
        ) {
          const boxed = expr.args[0];
          if (boxed?.kind === "dynFrom" && isDynTypedRefType(boxed.value.type)) {
            const helper = this.typedPropertyBag(
              lowerer,
              boxed.value.type,
              expr.loc,
              expr.callee === "%dyn.class.readProperties",
            );
            if (helper) {
              changed = true;
              return { ...expr, callee: helper.name, args: [boxed.value] };
            }
          }
        }
        if (expr.kind === "libCall" && expr.fn === "bytes.construct") {
          if (!this.constructDispatch) {
            const loc = expr.loc;
            const params = [DYN, DYN, STRING].map((type, i) => ({
              localId: `p.${i}`,
              name: `p${i}`,
              type,
            }));
            this.constructDispatch = {
              name: "%dyn.class.construct",
              params,
              returnType: DYN,
              locals: params.map((p) => ({
                id: p.localId,
                name: p.name,
                type: p.type,
                mutable: false,
              })),
              body: [
                {
                  kind: "return",
                  value: { ...expr, args: params.map((p) => varRef(p.localId, p.type, loc)) },
                  loc,
                },
              ],
              loc,
            };
            this.generated.add(this.constructDispatch);
            lowerer.liftedFns.push(this.constructDispatch);
            changed = true;
          }
          return {
            kind: "call",
            callee: this.constructDispatch.name,
            args: expr.args,
            type: DYN,
            loc: expr.loc,
          };
        }
        if (
          expr.kind === "libCall" &&
          (expr.fn === "dyn.forInKeys" || expr.fn === "dyn.forInKeyStrings")
        ) {
          let enumeration = this.enumerations.get(expr.fn);
          if (!enumeration) {
            const loc = expr.loc;
            const value = varRef("p.0", DYN, loc);
            enumeration = {
              name:
                expr.fn === "dyn.forInKeys" ? "%dyn.class.forInKeys" : "%dyn.class.forInKeyStrings",
              params: [{ localId: "p.0", name: "value", type: DYN }],
              returnType: expr.type,
              locals: [{ id: "p.0", name: "value", type: DYN, mutable: false }],
              body: [{ kind: "return", value: { ...expr, args: [value] }, loc }],
              loc,
            };
            this.enumerations.set(expr.fn, enumeration);
            this.generated.add(enumeration);
            lowerer.liftedFns.push(enumeration);
            changed = true;
          }
          return {
            kind: "call",
            callee: enumeration.name,
            args: expr.args,
            type: expr.type,
            loc: expr.loc,
          };
        }
        if (expr.kind === "libCall" && expr.fn === "dyn.defineProperty") {
          const loc = expr.loc;
          if (!this.descriptorHelper) {
            const params = ["target", "key", "descriptor"].map((name) => ({
              localId: name,
              name,
              type: DYN,
            }));
            const target = varRef("target", DYN, loc);
            const key = varRef("key", DYN, loc);
            const descriptor = varRef("descriptor", DYN, loc);
            this.descriptorHelper = {
              name: "%dyn.class.defineProperty",
              params,
              returnType: DYN,
              locals: params.map((param) => ({
                id: param.localId,
                name: param.name,
                type: DYN,
                mutable: param.localId === "key",
              })),
              body: [
                // A class value's key converts with ToPropertyKey once, before
                // the static-field refusals (fenceStaticFieldKeys) compare it
                // and the define reads it.
                staticKeyConversion(target, key, loc),
                {
                  kind: "if",
                  cond: { kind: "dynTest", test: "symbol", value: key, type: BOOL, loc },
                  then: [
                    {
                      kind: "exprStmt",
                      expr: {
                        ...expr,
                        args: [
                          {
                            kind: "call",
                            callee: this.propertyBag!.name,
                            args: [target],
                            type: DYN,
                            loc,
                          },
                          key,
                          descriptor,
                        ],
                      },
                      loc,
                    },
                    { kind: "return", value: target, loc },
                  ],
                  else_: null,
                  loc,
                },
                { kind: "return", value: { ...expr, args: [target, key, descriptor] }, loc },
              ],
              loc,
            };
            this.generated.add(this.descriptorHelper);
            lowerer.liftedFns.push(this.descriptorHelper);
            changed = true;
          }
          return {
            kind: "call",
            callee: this.descriptorHelper.name,
            args: expr.args,
            type: DYN,
            loc,
          };
        }
        if (expr.kind === "dynKeyGet" && expr.value.kind === "dynObjLit") {
          // Left to the runtime unless a conversion applies; that needs a
          // boxed class declaring one.
          const hint = toPrimitiveHint(expr);
          if (hint !== null) deferred.add(`hint:${hint}`);
          return expr;
        }
        const reflectRead = expr.kind === "libCall" && expr.fn === "dyn.reflectGet" ? expr : null;
        const reflectWrite = expr.kind === "libCall" && expr.fn === "dyn.reflectSet" ? expr : null;
        const reflect = !!reflectRead || !!reflectWrite;
        const computedRead = reflectRead
          ? {
              kind: "dynKeyGet" as const,
              value: reflectRead.args[0]!,
              key: reflectRead.args[1]!,
              type: DYN,
              loc: expr.loc,
            }
          : expr.kind === "dynKeyGet" && expr.key.kind !== "strLit"
            ? expr
            : null;
        const computedWrite = reflectWrite
          ? {
              ...reflectWrite,
              fn: "dyn.keySetComputed" as const,
              args: reflectWrite.args.slice(0, 3),
              type: VOID,
            }
          : expr.kind === "libCall" &&
              (expr.fn === "dyn.keySetComputed" ||
                (expr.fn === "dyn.keySet" && expr.args[1]?.kind !== "strLit"))
            ? expr
            : null;
        // `dyn.in` is the `in` probe under a key that names a string: its
        // helper takes the name as it is, like a write under such a key.
        const namedProbe = expr.kind === "libCall" && expr.fn === "dyn.in";
        const computedProbe =
          expr.kind === "libCall" &&
          (namedProbe ||
            [
              "dyn.hasKeyComputed",
              "dyn.hasOwnComputed",
              "dyn.propertyIsEnumerableComputed",
            ].includes(expr.fn))
            ? expr
            : null;
        // A write whose key names a string without being typed `string`
        // (the libCall's namedKey). It and the `in` probe by a name are the
        // named forms: before keys were passed by name their sites called
        // the helpers that take a boxed key, so they get helpers of their
        // own (`%dyn.class.named.<n>`), which keep that helper's
        // checked-dynamic parameters (ir/jsval.ts jsvalParams).
        const namedWrite = computedWrite?.fn === "dyn.keySet" && computedWrite.namedKey === true;
        if (computedRead || computedWrite || computedProbe) {
          const probe = computedProbe
            ? computedProbe.fn === "dyn.hasKeyComputed" || namedProbe
              ? "in"
              : computedProbe.fn === "dyn.hasOwnComputed"
                ? "own"
                : "enumerable"
            : undefined;
          const dynamicKey =
            reflect ||
            (!!computedProbe && !namedProbe) ||
            computedWrite?.fn === "dyn.keySetComputed" ||
            computedRead?.key.type.kind === "dyn";
          const sourceKey = keyValue(
            computedRead?.key ?? (computedWrite ?? computedProbe)!.args[1]!,
          );
          const numericKey =
            sourceKey.type.kind === "f64" ||
            (sourceKey.kind === "dynFrom" && sourceKey.value.type.kind === "f64") ||
            (sourceKey.kind === "toString" && sourceKey.operand.type.kind === "f64");
          // `value[i]` with a number `i`: the helper takes the number and
          // reads a dense checked array element directly, formatting the
          // property name only when that does not apply.
          const indexKey =
            computedRead &&
            !reflect &&
            !dynamicKey &&
            !computedRead.optional &&
            computedRead.key.kind === "toString" &&
            computedRead.key.operand.type.kind === "f64"
              ? computedRead.key
              : null;
          // A sloppy-mode write ignores a refused assignment
          // (sloppyDynamicWrites), so its sites share their own helper and
          // their own per-class key tables (computedTableOperation), whose
          // writes take the source range of one such site.
          const sloppyWrite = !!computedWrite && !reflect && isSloppyAt(lowerer, computedWrite.loc);
          const key = JSON.stringify([
            !!computedWrite,
            computedRead?.optional ?? false,
            dynamicKey,
            probe,
            numericKey,
            reflect,
            !!indexKey,
            ...(sloppyWrite ? ["sloppy"] : []),
            ...(namedWrite ? ["named"] : []),
          ]);
          const receiver: IrExpr = reflect
            ? (reflectRead ?? reflectWrite)!.args[0]!
            : computedRead
              ? computedRead.value
              : (computedWrite ?? computedProbe)!.args[0]!;
          const receiverIsInstance = this.receiverCanBeInstance(lowerer, receiver);
          let dispatch = this.computed.get(key);
          if (dispatch && receiverIsInstance && !dispatch.instances) {
            dispatch.instances = true;
            changed = true;
          }
          if (!dispatch) {
            const loc = expr.loc;
            const params = [
              { localId: "p.0", name: "value", type: DYN },
              indexKey
                ? { localId: "p.index", name: "index", type: F64 }
                : { localId: "p.key", name: "key", type: dynamicKey ? DYN : STRING },
              ...(computedWrite ? [{ localId: "p.1", name: "stored", type: DYN }] : []),
              ...(reflect ? [{ localId: "p.reflectReceiver", name: "receiver", type: DYN }] : []),
            ];
            const keyLocal = dynamicKey ? "key.string" : "p.key";
            const makeBag = (): IrExpr =>
              computedWrite
                ? {
                    kind: "call",
                    callee: this.propertyBag!.name,
                    args: [varRef("p.0", DYN, loc)],
                    type: DYN,
                    loc,
                  }
                : this.readPropertyBagOrEmpty(lowerer, varRef("p.0", DYN, loc), loc);
            const bag = makeBag();
            const reflectionFallback = (target: IrExpr, property: IrExpr): IrExpr => ({
              kind: "libCall",
              fn: computedWrite ? "dyn.reflectSet" : "dyn.reflectGet",
              args: [
                target,
                lowerer.coerceToExpected(property, DYN),
                ...(computedWrite ? [varRef("p.1", DYN, loc)] : []),
                varRef("p.reflectReceiver", DYN, loc),
              ],
              type: computedWrite ? BOOL : DYN,
              loc,
            });
            const fallbackOn = (target: IrExpr): IrExpr =>
              reflect
                ? reflectionFallback(target, varRef(keyLocal, STRING, loc))
                : computedProbe
                  ? {
                      ...computedProbe,
                      fn:
                        probe === "in"
                          ? "dyn.in"
                          : probe === "own"
                            ? "dyn.hasOwn"
                            : "dyn.propertyIsEnumerable",
                      args: [target, varRef(keyLocal, STRING, loc)],
                    }
                  : computedRead
                    ? { ...computedRead, value: target, key: varRef(keyLocal, STRING, loc) }
                    : {
                        // The helper's own write is the plain one: the
                        // site's namedKey chose this helper and stops here.
                        kind: "libCall",
                        fn: "dyn.keySet",
                        args: [target, varRef(keyLocal, STRING, loc), varRef("p.1", DYN, loc)],
                        type: computedWrite!.type,
                        loc: computedWrite!.loc,
                      };
            const fallthroughOn = (target: IrExpr): IrStmt[] =>
              computedWrite && !reflect
                ? [
                    { kind: "exprStmt", expr: fallbackOn(target), loc },
                    { kind: "return", value: null, loc },
                  ]
                : [{ kind: "return", value: fallbackOn(target), loc }];
            const helper: IrFunction = {
              name: keyedHelperName(
                lowerer,
                `%dyn.class.${namedProbe || namedWrite ? "named" : "computed"}`,
                key,
              ),
              params,
              returnType:
                (reflect && computedWrite) || computedProbe ? BOOL : computedWrite ? VOID : DYN,
              locals: [
                ...params.map((p) => ({
                  id: p.localId,
                  name: p.name,
                  type: p.type,
                  mutable: false,
                })),
                ...(dynamicKey || indexKey
                  ? [{ id: keyLocal, name: "key", type: STRING, mutable: false }]
                  : []),
              ],
              body: fallthroughOn(bag),
              loc,
              ...(numericKey && computedRead && !reflect && !dynamicKey
                ? { fastRead: "index" as const }
                : {}),
            };
            if (dynamicKey)
              helper.body.unshift(
                {
                  kind: "if",
                  cond: {
                    kind: "dynTest",
                    test: "symbol",
                    value: varRef("p.key", DYN, loc),
                    type: BOOL,
                    loc,
                  },
                  then: reflect
                    ? [
                        {
                          kind: "return",
                          value: reflectionFallback(bag, varRef("p.key", DYN, loc)),
                          loc,
                        },
                      ]
                    : computedProbe
                      ? [
                          {
                            kind: "return",
                            value: { ...computedProbe, args: [bag, varRef("p.key", DYN, loc)] },
                            loc,
                          },
                        ]
                      : computedRead
                        ? [
                            {
                              kind: "return",
                              value: {
                                ...computedRead,
                                value: bag,
                                key: varRef("p.key", DYN, loc),
                              },
                              loc,
                            },
                          ]
                        : [
                            {
                              kind: "exprStmt",
                              expr: {
                                ...computedWrite!,
                                args: [bag, varRef("p.key", DYN, loc), varRef("p.1", DYN, loc)],
                              },
                              loc,
                            },
                            { kind: "return", value: null, loc },
                          ],
                  else_: null,
                  loc,
                },
                {
                  kind: "if",
                  cond: {
                    kind: "dynTest",
                    test: "nullish",
                    value: varRef("p.0", DYN, loc),
                    type: BOOL,
                    loc,
                  },
                  then: [
                    ...(reflect
                      ? [
                          {
                            kind: "return",
                            value: reflectionFallback(
                              varRef("p.0", DYN, loc),
                              varRef("p.key", DYN, loc),
                            ),
                            loc,
                          } as IrStmt,
                        ]
                      : computedProbe
                        ? [
                            {
                              kind: "return",
                              value: {
                                ...computedProbe,
                                args: [varRef("p.0", DYN, loc), varRef("p.key", DYN, loc)],
                              },
                              loc,
                            } as IrStmt,
                          ]
                        : computedRead
                          ? [
                              {
                                kind: "return",
                                value: {
                                  ...computedRead,
                                  value: varRef("p.0", DYN, loc),
                                  key: varRef("p.key", DYN, loc),
                                },
                                loc,
                              } as IrStmt,
                            ]
                          : [
                              {
                                kind: "exprStmt",
                                expr: {
                                  ...computedWrite!,
                                  args: [
                                    varRef("p.0", DYN, loc),
                                    varRef("p.key", DYN, loc),
                                    varRef("p.1", DYN, loc),
                                  ],
                                },
                                loc,
                              } as IrStmt,
                              { kind: "return", value: null, loc } as IrStmt,
                            ]),
                  ],
                  else_: null,
                  loc,
                },
                {
                  kind: "varDecl",
                  localId: keyLocal,
                  init: {
                    kind: "libCall",
                    fn: "dyn.toStringCoerce",
                    args: [varRef("p.key", DYN, loc)],
                    type: STRING,
                    loc,
                  },
                  loc,
                },
              );
            if (indexKey) {
              // An integer index below a checked array's length names an
              // element (-0 included: its property name is "0"); dyn.arrLen
              // answers 0 for every other kind. Holes keep dyn.arrAt's
              // ordinary named lookup.
              const index = varRef("p.index", F64, loc);
              const elementRead: IrStmt = {
                kind: "if",
                cond: { kind: "libCall", fn: "number.isInteger", args: [index], type: BOOL, loc },
                then: [
                  {
                    kind: "if",
                    cond: {
                      kind: "bin",
                      op: ">=",
                      left: index,
                      right: { kind: "numLit", value: 0, type: F64, loc },
                      type: BOOL,
                      loc,
                    },
                    then: [
                      {
                        kind: "if",
                        cond: {
                          kind: "bin",
                          op: "<",
                          left: index,
                          right: {
                            kind: "libCall",
                            fn: "dyn.arrLen",
                            args: [varRef("p.0", DYN, loc)],
                            type: F64,
                            loc,
                          },
                          type: BOOL,
                          loc,
                        },
                        then: [
                          {
                            kind: "return",
                            value: {
                              kind: "libCall",
                              fn: "dyn.arrAt",
                              args: [varRef("p.0", DYN, loc), index],
                              type: DYN,
                              loc,
                            },
                            loc,
                          },
                        ],
                        else_: null,
                        loc,
                      },
                    ],
                    else_: null,
                    loc,
                  },
                ],
                else_: null,
                loc,
              };
              helper.body.unshift(elementRead, {
                kind: "varDecl",
                localId: keyLocal,
                init: { ...indexKey, operand: index },
                loc,
              });
            }
            dispatch = {
              write: !!computedWrite,
              reflect,
              fn: helper,
              classes: new Set(),
              keyLocal,
              branchIndex: dynamicKey ? 3 : indexKey ? 2 : 0,
              dynamicKey,
              numericKey,
              instances: receiverIsInstance,
              probe,
              ...(sloppyWrite ? { sloppy: true } : {}),
              operation: computedTableOperation({
                write: !!computedWrite,
                reflect,
                probe,
                numericKey,
                sloppyWrite,
              }),
              view: () => fallthroughOn(varRef("p.0", DYN, loc)),
              bagHas: () => ({
                kind: "libCall",
                fn: "dyn.hasOwn",
                args: [makeBag(), varRef(keyLocal, STRING, loc)],
                type: BOOL,
                loc,
              }),
            };
            this.computed.set(key, dispatch);
            this.generated.add(helper);
            lowerer.liftedFns.push(helper);
            changed = true;
          }
          this.noteDispatchReceiver(
            dispatch,
            this.staticReceiverType(
              reflect
                ? (reflectRead ?? reflectWrite)!.args[0]!
                : computedRead
                  ? computedRead.value
                  : (computedWrite ?? computedProbe)!.args[0]!,
            ),
          );
          return {
            kind: "call",
            callee: dispatch.fn.name,
            args: reflect
              ? (reflectRead ?? reflectWrite)!.args
              : computedRead
                ? [
                    dynamicReceiver(computedRead.value, expr.loc),
                    indexKey ? indexKey.operand : computedRead.key,
                  ]
                : (computedWrite ?? computedProbe)!.args,
            type: dispatch.fn.returnType,
            loc: expr.loc,
          };
        }
        const read = expr.kind === "dynKeyGet" && expr.key.kind === "strLit" ? expr : null;
        const write =
          expr.kind === "libCall" && expr.fn === "dyn.keySet" && expr.args[1]?.kind === "strLit"
            ? expr
            : null;
        const name =
          read?.key.kind === "strLit"
            ? read.key.value
            : write?.args[1]?.kind === "strLit"
              ? write.args[1].value
              : null;
        if (name !== null) {
          // A write to a name an Array subclass answers keeps sloppy-mode
          // sites apart: a frozen instance skips their field write and throws
          // for strict-mode ones.
          const sloppy =
            !!write &&
            isSloppyAt(lowerer, write.loc) &&
            [...lowerer.classes.values()].some(
              (info) => info.extendsArray !== undefined && arrayClassAnswers(lowerer, info, name),
            );
          const key = JSON.stringify([
            name,
            !!write,
            read?.optional ?? false,
            ...(sloppy ? [1] : []),
          ]);
          let dispatch = this.properties.get(key);
          if (!dispatch) {
            const loc = expr.loc;
            const params = (write ? [0, 1] : [0]).map((i) => ({
              localId: `p.${i}`,
              name: `p${i}`,
              type: DYN,
            }));
            const instanceBag: IrExpr = read
              ? this.readPropertyBagOrEmpty(lowerer, varRef("p.0", DYN, loc), loc)
              : {
                  kind: "call",
                  callee: this.propertyBag!.name,
                  args: [varRef("p.0", DYN, loc)],
                  type: DYN,
                  loc,
                };
            const bag: IrExpr =
              read && !["name", "length", "apply"].includes(name)
                ? {
                    kind: "call",
                    callee: this.constructorPropertyBag(lowerer, loc).name,
                    args: [instanceBag],
                    type: DYN,
                    loc,
                  }
                : instanceBag;
            // A read compares the bag with the receiver and then reads it:
            // evaluate it once, so each read retains the receiver once.
            const bagRead = varRef("bag.0", DYN, loc);
            const bagGet: IrExpr | null = read
              ? {
                  kind: "libCall",
                  fn: "dyn.bagGet",
                  args: [bagRead, read.key, varRef("p.0", DYN, loc)],
                  type: DYN,
                  loc,
                }
              : null;
            // A class instance whose class chain declares no member of an
            // Object.prototype method's name (classes that do answer in
            // their own branches) inherits it unless an own property
            // shadows it; a class constructor's static bag reads as before.
            const instanceRead: IrExpr | null =
              read && INHERITED_OBJECT_METHODS.has(name)
                ? {
                    kind: "ternary",
                    cond: {
                      kind: "dynTest",
                      test: "function",
                      value: varRef("p.0", DYN, loc),
                      type: BOOL,
                      loc,
                    },
                    then: bagGet!,
                    else_: {
                      kind: "ternary",
                      cond: this.readBagHas(lowerer, "dyn.hasKey", bagRead, read.key, loc),
                      then: bagGet!,
                      else_: {
                        kind: "libCall",
                        fn: "dyn.builtinMethod",
                        args: [{ kind: "strLit", value: "Object", type: STRING, loc }, read.key],
                        type: DYN,
                        loc,
                      },
                      type: DYN,
                      loc,
                    },
                    type: DYN,
                    loc,
                  }
                : bagGet;
            const fallback: IrExpr = read
              ? {
                  kind: "ternary",
                  cond: {
                    kind: "dynScalarEq",
                    left: bagRead,
                    right: varRef("p.0", DYN, loc),
                    type: BOOL,
                    loc,
                  },
                  then: { ...read, value: bagRead },
                  else_: instanceRead!,
                  type: DYN,
                  loc,
                }
              : { ...write!, args: [bag, write!.args[1]!, varRef("p.1", DYN, loc)] };
            const helper: IrFunction = {
              name: keyedHelperName(lowerer, "%dyn.class.property", key),
              params,
              returnType: write ? VOID : DYN,
              locals: [
                ...params.map((p) => ({
                  id: p.localId,
                  name: p.name,
                  type: DYN,
                  mutable: false,
                })),
                ...(read ? [{ id: "bag.0", name: "bag", type: DYN, mutable: false }] : []),
              ],
              body: write
                ? [
                    { kind: "exprStmt", expr: fallback, loc },
                    { kind: "return", value: null, loc },
                  ]
                : [
                    { kind: "varDecl", localId: "bag.0", init: bag, loc },
                    {
                      kind: "return",
                      // Primitives answer their wrapper constructors.
                      value:
                        name === "constructor"
                          ? primitiveConstructorOr(lowerer, varRef("p.0", DYN, loc), fallback, loc)
                          : fallback,
                      loc,
                    },
                  ],
              loc,
            };
            if (!write && name === "toString" && lowerer.classes.has("%Error")) {
              const value = varRef("p.0", DYN, loc);
              helper.body.unshift({
                kind: "if",
                cond: { kind: "dynTest", test: "error", value, type: BOOL, loc },
                then: [
                  {
                    kind: "return",
                    value: errorToStringMethod(lowerer, {
                      kind: "dynCheck",
                      value,
                      type: { kind: "object", className: "%Error" },
                      loc,
                    }),
                    loc,
                  },
                ],
                else_: null,
                loc,
              });
            }
            const receiverAccess: IrStmt[] = read
              ? [{ kind: "return", value: { ...read, value: varRef("p.0", DYN, loc) }, loc }]
              : [
                  {
                    kind: "exprStmt",
                    expr: {
                      ...write!,
                      args: [varRef("p.0", DYN, loc), write!.args[1]!, varRef("p.1", DYN, loc)],
                    },
                    loc,
                  },
                  { kind: "return", value: null, loc },
                ];
            dispatch = {
              name,
              write: !!write,
              fn: helper,
              classes: new Set(),
              ...(sloppy ? { sloppy: true } : {}),
              ...(name !== "constructor" && name !== "toString"
                ? { plain: { tail: [...helper.body], access: receiverAccess } }
                : {}),
            };
            this.properties.set(key, dispatch);
            this.generated.add(helper);
            lowerer.liftedFns.push(helper);
            changed = true;
          }
          this.noteDispatchReceiver(
            dispatch,
            this.staticReceiverType(read ? read.value : write!.args[0]!),
          );
          return {
            kind: "call",
            callee: dispatch.fn.name,
            // The helper's parameters are DYN: a process stream's fd scalar
            // boxes to the stream object the dynamic operation reads, as the
            // computed path's receiver does.
            args: read
              ? [dynamicReceiver(read.value, expr.loc)]
              : [dynamicReceiver(write!.args[0]!, expr.loc), write!.args[2]!],
            type: dispatch.fn.returnType,
            loc: expr.loc,
          };
        }
        const iterator =
          expr.kind === "libCall" &&
          (expr.fn === "dyn.iterator" ||
            expr.fn === "dyn.arrayFromIterator" ||
            expr.fn === "dyn.asyncIteratorOpen")
            ? expr
            : null;
        // `for await` opens a class instance's [Symbol.asyncIterator]().
        const asyncOpen = iterator?.fn === "dyn.asyncIteratorOpen";
        const invoke: Invoke | null = iterator
          ? {
              kind: "dynInvoke",
              recv: iterator.args[0]!,
              method: asyncOpen ? "sym:asyncIterator" : "sym:iterator",
              calleeName: asyncOpen ? "value[Symbol.asyncIterator]" : "value[Symbol.iterator]",
              args: [],
              type: DYN,
              loc: iterator.loc,
            }
          : expr.kind === "dynInvoke"
            ? expr
            : null;
        if (
          invoke &&
          expr.kind === "dynInvoke" &&
          candidates(invoke.method).length === 0 &&
          !staticCandidates(invoke.method)
        ) {
          // The other receivers' call a rewrite left in place tests only
          // the classes that rewrite did not.
          const covered =
            expr.recv.kind === "varRef" ? this.getterReceivers.get(expr.recv.localId) : undefined;
          const capsules = getterCapsules(invoke.method).filter((key) => !covered?.has(key));
          if (capsules.length > 0) return getterCall(fn, expr, capsules, covered);
        }
        if (
          !invoke ||
          (candidates(invoke.method).length === 0 &&
            !staticCandidates(invoke.method) &&
            !(invoke.method === "toString" && hasError))
        ) {
          // The rewrite leaves this site to a class table that holds nothing
          // now. A class lowered later can fill it, so record what the site
          // waits on: the next call revisits the body when that table
          // answers.
          if (invoke) deferred.add(`method:${invoke.method}`);
          else if (expr.kind === "dynHasKey") deferred.add(`member:${expr.key}`);
          else if (expr.kind === "libCall" && expr.fn === "dyn.valueOf")
            deferred.add("call:valueOf");
          else if (expr.kind === "libCall" && expr.fn === "dyn.toString")
            deferred.add("call:toString");
          if (
            expr.kind === "libCall" &&
            (expr.fn === "dyn.toString" || expr.fn === "dyn.stringConstructor")
          )
            deferred.add("error");
          const hint = toPrimitiveHint(expr);
          if (hint !== null) deferred.add(`hint:${hint}`);
          return expr;
        }
        // The helper takes an iterator call's other arguments (the spelling
        // its error names) as parameters, so it depends on their types and
        // not on what a site passes: sites that open the same protocol share
        // one helper.
        const key = JSON.stringify([
          invoke.method,
          invoke.args.length,
          // A spread call packs its arguments differently from a plain call
          // of the same arity, so the position is part of the key. The source
          // spelling is not: it only names the value in an error message, and
          // it arrives as a parameter, so every site with the same layout
          // shares one helper.
          ...(invoke.spreads ?? []).map((spread) => String(spread.arg)),
          iterator?.fn,
          ...(iterator?.args.slice(1).map((argument) => typeKey(argument.type)) ?? []),
        ]);
        let dispatch = this.dispatches.get(key);
        if (!dispatch) {
          const params: IrParam[] = [invoke.recv, ...invoke.args].map((_, i) => ({
            localId: `p.${i}`,
            name: `p${i}`,
            type: DYN,
          }));
          params.splice(1, 0, { localId: "p.callback", name: "callback", type: DYN });
          iterator?.args.slice(1).forEach((argument, i) =>
            params.push({
              localId: `p.iterator.${i}`,
              name: `iterator${i}`,
              type: argument.type,
            }),
          );
          params.push({ localId: "p.calleeName", name: "calleeName", type: STRING });
          for (const spread of [...(invoke.spreads ?? [])].sort((a, b) => a.arg - b.arg))
            params.push({
              localId: `p.spreadWhat.${spread.arg}`,
              name: `spreadWhat${spread.arg}`,
              type: STRING,
            });
          const callback: IrFunction = {
            name: keyedHelperName(lowerer, "%dyn.class.callback", key),
            params: [params[0]!],
            returnType: DYN,
            locals: [{ id: "p.0", name: "receiver", type: DYN, mutable: false }],
            body: [{ kind: "return", value: dynUndefinedExpr(expr.loc), loc: expr.loc }],
            loc: expr.loc,
          };
          const helper: IrFunction = {
            name: keyedHelperName(lowerer, "%dyn.class.call", key),
            params,
            returnType: DYN,
            locals: params.map((p) => ({
              id: p.localId,
              name: p.name,
              type: p.type,
              mutable: false,
            })),
            body: [
              {
                kind: "return",
                value: iterator
                  ? {
                      ...iterator,
                      args: [
                        varRef("p.0", DYN, expr.loc),
                        ...iterator.args
                          .slice(1)
                          .map((argument, i) => varRef(`p.iterator.${i}`, argument.type, expr.loc)),
                      ],
                    }
                  : {
                      ...invoke,
                      calleeNameValue: varRef("p.calleeName", STRING, expr.loc),
                      recv: varRef("p.0", DYN, expr.loc),
                      args: invoke.args.map((_, i) => varRef(`p.${i + 1}`, DYN, expr.loc)),
                    },
                loc: expr.loc,
              },
            ],
            loc: expr.loc,
          };
          if (invoke.method === "toString" && lowerer.classes.has("%Error")) {
            const loc = expr.loc;
            const value = varRef("p.0", DYN, loc);
            helper.body.unshift({
              kind: "if",
              cond: { kind: "dynTest", test: "error", value, type: BOOL, loc },
              then: [
                {
                  kind: "return",
                  value: {
                    kind: "dynCall",
                    callee: errorToStringMethod(lowerer, {
                      kind: "dynCheck",
                      value,
                      type: { kind: "object", className: "%Error" },
                      loc,
                    }),
                    receiver: value,
                    calleeName: invoke.calleeName,
                    calleeNameValue: varRef("p.calleeName", STRING, loc),
                    args: invoke.args.map((_, i) => varRef(`p.${i + 1}`, DYN, loc)),
                    type: DYN,
                    loc,
                  },
                  loc,
                },
              ],
              else_: null,
              loc,
            });
          }
          dispatch = { source: invoke, fn: helper, callback, classes: new Set() };
          this.dispatches.set(key, dispatch);
          this.generated.add(helper);
          this.generated.add(callback);
          lowerer.liftedFns.push(helper, callback);
          changed = true;
        }
        // Resolve an own callback before argument effects can replace it.
        const local = {
          id: `%dispatch.receiver.${fn.locals.length}`,
          name: "receiver",
          type: DYN,
          mutable: false,
        };
        fn.locals.push(local);
        const receiver = varRef(local.id, DYN, expr.loc);
        return {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: local.id, init: invoke.recv, loc: expr.loc }],
          result: {
            kind: "call",
            callee: dispatch.fn.name,
            args: [
              receiver,
              {
                kind: "call",
                callee: dispatch.callback.name,
                args: [receiver],
                type: DYN,
                loc: expr.loc,
              },
              ...invoke.args,
              ...(iterator?.args.slice(1) ?? []),
              invoke.calleeNameValue ?? {
                kind: "strLit",
                value: invoke.calleeName,
                type: STRING,
                loc: expr.loc,
              },
              ...[...(invoke.spreads ?? [])]
                .sort((a, b) => a.arg - b.arg)
                .map((spread) => ({
                  kind: "strLit" as const,
                  value: spread.what,
                  type: STRING,
                  loc: expr.loc,
                })),
            ],
            type: DYN,
            loc: expr.loc,
          },
          type: DYN,
          loc: expr.loc,
        };
      };
      let touched = false;
      const body = transformStmtList(fn.body, {
        stmt: (stmt) => stmt,
        expr: (expr) => {
          const rewritten = rewriteExpr(expr);
          if (rewritten !== expr) touched = true;
          return rewritten;
        },
      });
      if (settled) {
        // The check mode: the full walk the worklist replaced.
        if (touched)
          throw new InternalCompilerError(`the settled rewrite of ${fn.name} changed its body`);
        continue;
      }
      // A body the rewrite did not change keeps its statement list, so the
      // dispatch-site summaries the pass keeps stay valid.
      if (touched) fn.body = body;
      const recorded = new Map<string, string>();
      for (const tag of deferred) recorded.set(tag, depValue(tag));
      this.worklist.record(fn, recorded);
    }
    for (const [target, cast] of this.checkedCasts) {
      for (const source of this.boxed) {
        if (source === target || !lowerer.isSubclassOf(target, source) || cast.classes.has(source))
          continue;
        cast.classes.add(source);
        const loc = cast.fn.loc;
        const value = varRef("value", DYN, loc);
        const sourceType: IrType = { kind: "object", className: source };
        const object: IrExpr = { kind: "dynCheck", value, type: sourceType, loc };
        cast.fn.body.unshift({
          kind: "if",
          cond: {
            kind: "libCall",
            fn: "dyn.typedRefIs",
            args: [value, { kind: "strLit", value: typeKey(sourceType), type: STRING, loc }],
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "if",
              cond: { kind: "instanceOf", value: object, className: target, type: BOOL, loc },
              then: [
                {
                  kind: "return",
                  value: { kind: "downcast", value: object, type: cast.fn.returnType, loc },
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          else_: null,
          loc,
        });
        changed = true;
      }
    }
    for (const dispatch of this.dispatches.values()) {
      // This body has every branch the current receiver plans and class
      // values call for.
      for (const name of this.boxedConstructors) {
        const info = lowerer.classes.get(name);
        // The class value's property table answers a static its chain defines
        // there, computed names included; the declarer's method is not what
        // the class value holds.
        if (info && runtimeStaticDefines(lowerer, info, dispatch.source.method)) continue;
        const found = info && findStaticOn(lowerer, info, dispatch.source.method);
        const key = `constructor:${name}`;
        if (!found?.method || dispatch.classes.has(key)) continue;
        const method = reflectedClassStaticMethodValue(
          lowerer,
          found.declarer,
          dispatch.source.method,
        );
        if (!method) continue;
        dispatch.classes.add(key);
        const loc = dispatch.source.loc;
        const receiver = varRef("p.0", DYN, loc);
        const condition: IrExpr = {
          kind: "libCall",
          fn: "dyn.classIs",
          args: [
            receiver,
            {
              kind: "strLit",
              value: typeKey({ kind: "classval", className: name }),
              type: STRING,
              loc,
            },
          ],
          type: BOOL,
          loc,
        };
        dispatch.callback.body.unshift({
          kind: "if",
          cond: condition,
          then: [
            {
              kind: "return",
              value: {
                kind: "dynObjLit",
                fields: [
                  {
                    key: { kind: "strLit", value: "value", type: STRING, loc },
                    value: lowerer.coerceToExpected(method, DYN),
                  },
                ],
                type: DYN,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        });
        dispatch.fn.body.unshift({
          kind: "if",
          cond: condition,
          then: [
            {
              kind: "return",
              value: {
                kind: "dynCall",
                callee: {
                  kind: "dynKeyGet",
                  value: varRef("p.callback", DYN, loc),
                  key: { kind: "strLit", value: "value", type: STRING, loc },
                  type: DYN,
                  loc,
                },
                receiver,
                calleeName: dispatch.source.calleeName,
                calleeNameValue: varRef("p.calleeName", STRING, loc),
                args: dispatch.source.args.map((_, i) => varRef(`p.${i + 1}`, DYN, loc)),
                type: DYN,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        });
        changed = true;
      }
      // Compute the candidates where the first plan would have, so the
      // memoized set is the same whichever plans are already answered.
      const plans = this.propertyReceivers(lowerer, true, true, true);
      const matching = plans.length ? candidateSet(dispatch.source.method) : null;
      for (const plan of plans) {
        const { info } = plan;
        if (dispatch.classes.has(plan.key) || !matching!.has(info)) continue;
        dispatch.classes.add(plan.key);
        const loc = dispatch.source.loc;
        const { receiver, condition } = this.propertyReceiver(plan, loc);
        // An Array subclass's instance keeps no property bag or prototype
        // data: its members answer from the class alone.
        if (!plan.array && isClassCallback(lowerer, info, dispatch.source.method)) {
          const prototypeMethod = observedPrototypeMethod(
            lowerer,
            info,
            dispatch.source.method,
            loc,
            receiver,
          );
          // Only looked up by name through the chain: an instance without
          // own properties reads its prototype, with no object per call.
          const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc, true);
          const methodKey: IrExpr = {
            kind: "strLit",
            value: dispatch.source.method,
            type: STRING,
            loc,
          };
          const bagHas: IrExpr = {
            kind: "libCall",
            fn: "dyn.hasKey",
            args: [bag, methodKey],
            type: BOOL,
            loc,
          };
          // An observed prototype slot answers through the bag when the bag
          // holds the name (own or through its prototype). A bag read as a
          // fresh empty object (an instance with no own dynamic properties
          // whose bag initializer predates the class's prototype data) does
          // not, so the method then comes from the class's prototype data.
          const prototype = prototypeMethod
            ? classPrototypeData(lowerer, info, loc, receiver)
            : null;
          // The bag may be the class's shared prototype itself (lookup), and
          // the prototype data always is: an accessor found under the name
          // must run with the instance as `this`, as `o[name]` does, never
          // with the shared object, where a memoizing getter would cache its
          // value for every instance.
          const methodTable: IrExpr = prototype
            ? { kind: "ternary", cond: bagHas, then: bag, else_: prototype, type: DYN, loc }
            : bag;
          dispatch.callback.body.unshift({
            kind: "if",
            cond: condition,
            then: [
              {
                kind: "return",
                value: {
                  kind: "ternary",
                  cond: prototype ? { kind: "boolLit", value: true, type: BOOL, loc } : bagHas,
                  then: {
                    kind: "dynObjLit",
                    fields: [
                      {
                        key: { kind: "strLit", value: "value", type: STRING, loc },
                        value: {
                          kind: "libCall",
                          fn: "dyn.bagGet",
                          args: [methodTable, methodKey, lowerer.coerceToExpected(receiver, DYN)],
                          type: DYN,
                          loc,
                        },
                      },
                    ],
                    type: DYN,
                    loc,
                  },
                  else_: dynUndefinedExpr(loc),
                  type: DYN,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          });
        }
        const before = lowerer.diags.length;
        let branch: IrStmt[];
        try {
          branch = this.methodBody(lowerer, dispatch, info, receiver);
        } catch (error) {
          if (!(error instanceof PoisonError) || !info.decl) throw error;
          const fence = lowerer.deferToRuntimeFence(before, info.decl, { kind: "statement" });
          if (!fence) throw error;
          branch = [fence];
        }
        dispatch.fn.body.unshift({
          kind: "if",
          cond: condition,
          then: branch,
          else_: null,
          loc,
        });
        changed = true;
      }
    }
    for (const [method, conversion] of this.conversionCalls) {
      for (const plan of this.propertyReceivers(lowerer)) {
        if (conversion.classes.has(plan.key)) continue;
        conversion.classes.add(plan.key);
        if (!conversionMethod(lowerer, plan.info, method)) continue;
        const loc = conversion.call.loc;
        const { condition } = this.propertyReceiver(plan, loc);
        const value = varRef("p.0", DYN, loc);
        const result: IrExpr = {
          kind: "call",
          callee: this.toPrimitiveCall(lowerer, plan, method, method === "toString" ? 1 : 0, loc),
          args: method === "toString" ? [value, varRef("p.1", DYN, loc)] : [value],
          type: DYN,
          loc,
        };
        conversion.test.body.unshift({
          kind: "if",
          cond: condition,
          then: [{ kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc }],
          else_: null,
          loc,
        });
        conversion.call.body.unshift({
          kind: "if",
          cond: condition,
          then: [
            {
              kind: "return",
              value:
                method === "toString"
                  ? { kind: "dynCheck", value: result, type: STRING, loc }
                  : result,
              loc,
            },
          ],
          else_: null,
          loc,
        });
        changed = true;
      }
    }
    for (const [hint, conversion] of this.toPrimitives) {
      for (const plan of this.propertyReceivers(lowerer)) {
        if (conversion.classes.has(plan.key)) continue;
        conversion.classes.add(plan.key);
        const arm = this.toPrimitiveArm(lowerer, plan, hint, conversion.fn);
        if (!arm) continue;
        conversion.fn.body.unshift(arm);
        changed = true;
      }
    }
    for (const dispatch of lowerer.protocolDispatches.values()) {
      if (!this.generated.has(dispatch.fn)) {
        this.generated.add(dispatch.fn);
        this.protocols.push(dispatch.fn, ...(dispatch.probe ? [dispatch.probe] : []));
      }
      // Normalized receivers name their exact class, so one key pointer
      // test selects an arm; any other capsule takes the fallback.
      for (const plan of this.propertyReceivers(lowerer)) {
        if (
          plan.info !== plan.capsule ||
          dispatch.classes.has(plan.key) ||
          (!dispatch.field && !candidateSet(dispatch.method).has(plan.info))
        )
          continue;
        dispatch.classes.add(plan.key);
        const loc = dispatch.fn.loc;
        const type: IrType = { kind: "object", className: plan.info.def.name };
        const receiver: IrExpr = {
          kind: "dynCheck",
          value: varRef("p.0", DYN, loc),
          exact: true,
          type,
          loc,
        };
        const arm = dispatch.field
          ? protocolFieldArm(lowerer, dispatch, plan.info, receiver)
          : protocolArm(lowerer, dispatch, plan.info, receiver, this.asyncFree);
        if (!arm) continue;
        const condition = (): IrExpr => ({
          kind: "libCall",
          fn: "dyn.typedRefKeyIs",
          args: [
            varRef("p.0", DYN, loc),
            { kind: "strLit", value: typeKey(type), type: STRING, loc },
          ],
          type: BOOL,
          loc,
        });
        dispatch.fn.body.unshift({ kind: "if", cond: condition(), then: arm, else_: null, loc });
        // The method of a native arm is never an own property, so reading
        // it ahead of the arguments observes nothing.
        dispatch.probe?.body.unshift({
          kind: "if",
          cond: condition(),
          then: [{ kind: "return", value: dynUndefinedExpr(loc), loc }],
          else_: null,
          loc,
        });
        changed = true;
      }
    }
    const dispatchIndex = this.waveIndex(lowerer);
    for (const dispatch of this.properties.values()) {
      if (!dispatch.write && dispatchIndex.readNames.has(dispatch.name))
        for (const name of this.boxedConstructors) {
          const info = lowerer.classes.get(name);
          // A table the chain defines the name in answers the read itself.
          if (info && runtimeStaticDefines(lowerer, info, dispatch.name)) continue;
          const found = info && findStaticOn(lowerer, info, dispatch.name);
          const field = found?.field;
          const key = `constructor:${name}`;
          if (
            !info ||
            dispatch.name.startsWith("#") ||
            dispatch.classes.has(key) ||
            (!found && dispatch.name !== "prototype")
          )
            continue;
          const method =
            found?.method &&
            reflectedClassStaticMethodValue(lowerer, found.declarer, dispatch.name);
          if (
            (found && !field && !method) ||
            (findGenericStaticOn(lowerer, info, dispatch.name) && !method)
          )
            continue;
          const loc = dispatch.fn.loc;
          const result = field
            ? varRef(field.globalId, field.type, loc)
            : (method ??
              (dispatch.name === "prototype" ? classPrototypeData(lowerer, info, loc) : null) ??
              dynUndefinedExpr(loc));
          if (dispatch.name === "name" || dispatch.name === "length" || dispatch.name === "apply")
            continue;
          dispatch.classes.add(key);
          const value = varRef("p.0", DYN, loc);
          const type: IrType = { kind: "classval", className: name };
          dispatch.fn.body.unshift({
            kind: "if",
            cond: {
              kind: "libCall",
              fn: "dyn.classIs",
              args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
              type: BOOL,
              loc,
            },
            then: [{ kind: "return", value: lowerer.coerceToExpected(result, DYN), loc }],
            else_: null,
            loc,
          });
          changed = true;
        }
      if (!dispatch.write && dispatchIndex.readNames.has(dispatch.name))
        // A value boxed as a class can hold one of its subclasses. A subclass
        // that declares its own static field of the name answers from its own
        // storage: those branches test the class object itself and run ahead
        // of the boxed class's branch.
        for (const name of this.boxedConstructors) {
          if (!dispatch.classes.has(`constructor:${name}`)) continue;
          const info = lowerer.classes.get(name);
          const general = info && findStaticOn(lowerer, info, dispatch.name)?.field;
          for (const actual of this.staticTablesInstalled) {
            if (actual === name || !lowerer.isSubclassOf(actual, name)) continue;
            const key = `constructor:${name}:${actual}`;
            if (dispatch.classes.has(key)) continue;
            const actualInfo = lowerer.classes.get(actual);
            const field = actualInfo && findStaticOn(lowerer, actualInfo, dispatch.name)?.field;
            if (!field || field.globalId === general?.globalId) continue;
            dispatch.classes.add(key);
            const loc = dispatch.fn.loc;
            dispatch.fn.body.unshift({
              kind: "if",
              cond: classValueIdentity(varRef("p.0", DYN, loc), name, actual, loc),
              then: [
                {
                  kind: "return",
                  value: lowerer.coerceToExpected(varRef(field.globalId, field.type, loc), DYN),
                  loc,
                },
              ],
              else_: null,
              loc,
            });
            changed = true;
          }
        }
      if (dispatch.write)
        // A write to a static field of a class value updates the native
        // storage the class's own code reads, and the field's own data
        // property in the installed table (Node's class object holds the
        // field; the descriptor read and util.inspect answer from that
        // entry). The branch tests the class object the value holds, not
        // the type it was boxed as: a subclass boxed through a slot typed
        // with its base must not write the base's storage.
        for (const name of this.boxedConstructors) {
          if (dispatch.name.startsWith("#")) continue;
          if (dispatchIndex.writeKeys.get(dispatch.name)?.has(name) !== true) continue;
          const loc = dispatch.fn.loc;
          for (const branch of this.staticWriteTargets(lowerer, name, dispatch.name)) {
            const key = `constructor:${name}:${branch.actual}`;
            if (dispatch.classes.has(key)) continue;
            dispatch.classes.add(key);
            const value = varRef("p.0", DYN, loc);
            const stored = varRef("p.1", DYN, loc);
            dispatch.fn.body.unshift({
              kind: "if",
              cond: classValueIdentity(value, name, branch.actual, loc),
              then: [
                ...this.staticWriteStatements(
                  lowerer,
                  dispatch.fn,
                  branch,
                  stored,
                  [
                    this.staticTableStore(
                      value,
                      { kind: "strLit", value: dispatch.name, type: STRING, loc },
                      stored,
                      loc,
                    ),
                  ],
                  loc,
                ),
                { kind: "return", value: null, loc },
              ],
              else_: null,
              loc,
            });
            changed = true;
          }
        }
      // Only the receivers that declare or hold the name, and the rooted
      // ones, can pass the test, except for names it decides on every
      // receiver. Fields added while bodies lower (the property bag and the
      // attribute words) have compiler names, which take every receiver.
      const plans = this.propertyReceivers(lowerer, true, true, true);
      // The own properties an Error keeps in native slots: `stack`, and
      // `cause` for a read.
      const errorSlot = dispatch.name === "stack" || (dispatch.name === "cause" && !dispatch.write);
      const anyReceiver =
        !isClassOwnEnumerableFieldName(dispatch.name) ||
        dispatch.name === "constructor" ||
        errorSlot;
      // The member index is keyed by the receiver plans list; ask it about
      // the unfiltered list (the cached array propertyReceivers returns), so
      // a program with many dynamic names builds the index once.
      const named = anyReceiver ? plans : receiversFor(plans, dispatch.name, "members");
      const receivingPlans = named.filter((plan) =>
        this.dispatchReceivesClass(lowerer, dispatch, plan.info.def.name),
      );
      const skips = (plan: PropertyReceiver): boolean =>
        !isClassOwnEnumerableFieldName(dispatch.name) ||
        (!(plan.info.builtinStream !== undefined && streamProperty(dispatch.name)) &&
          !eventTargetInheritedMember(plan.info, dispatch.name) &&
          !dateInheritedMember(lowerer, plan.info, dispatch.name) &&
          !findMethodOn(lowerer, plan.info, dispatch.name) &&
          !findGenericMethodOn(lowerer, plan.info, dispatch.name) &&
          dispatch.name !== "constructor" &&
          !plan.info.fields.has(dispatch.name) &&
          !(errorSlot && lowerer.isSubclassOf(plan.info.def.name, "%Error")) &&
          !findMethodOn(lowerer, plan.info, `get:${dispatch.name}`) &&
          !findMethodOn(lowerer, plan.info, `set:${dispatch.name}`));
      const selected = receivingPlans;
      for (const plan of selected) {
        const { info } = plan;
        // Classes answered in an earlier pass skip the member lookups.
        if (dispatch.classes.has(plan.key)) continue;
        if (skips(plan)) continue;
        if (
          plan.array &&
          dispatch.name !== "constructor" &&
          !arrayClassAnswers(lowerer, info, dispatch.name)
        )
          continue;
        dispatch.classes.add(plan.key);
        const loc = dispatch.fn.loc;
        const { receiver, condition } = this.propertyReceiver(plan, loc);
        // The branch checks its receiver once: each use of the checked
        // receiver would repeat the check.
        const local = `receiver.${dispatch.fn.locals.length}`;
        dispatch.fn.locals.push({
          id: local,
          name: "receiver",
          type: receiver.type,
          mutable: false,
        });
        const before = lowerer.diags.length;
        let branch: IrStmt[];
        try {
          branch = this.propertyBody(lowerer, dispatch, info, varRef(local, receiver.type, loc));
          if (plan.array && dispatch.sloppy) branch = markSloppyFieldWrites(branch);
        } catch (error) {
          if (!(error instanceof PoisonError) || !info.decl) throw error;
          const fence = lowerer.deferToRuntimeFence(before, info.decl, { kind: "statement" });
          if (!fence) throw error;
          branch = [fence];
        }
        dispatch.fn.body.unshift({
          kind: "if",
          cond: condition,
          then: [{ kind: "varDecl", localId: local, init: receiver, loc }, ...branch],
          else_: null,
          loc,
        });
        changed = true;
      }
    }
    for (const dispatch of this.computed.values()) {
      if (!dispatch.instances) continue;
      // Array subclasses are in the plans too (an Array subclass instance
      // keeps no property bag of its own; the PR's branch below handles it).
      const plans = this.propertyReceivers(lowerer, true, true, true).filter((plan) =>
        this.dispatchReceivesClass(lowerer, dispatch, plan.info.def.name),
      );
      // The classes that get a table of their own for this dispatch, which a
      // class may delegate to.
      const tableClasses = new Set(plans.map((plan) => plan.info.def.name));
      for (const plan of plans) {
        if (dispatch.classes.has(plan.key)) continue;
        const { info } = plan;
        dispatch.classes.add(plan.key);
        const loc = dispatch.fn.loc;
        const selected = this.propertyReceiver(plan, loc);
        if (plan.array) {
          // A class declared `extends Array` keeps no property bag: a key
          // naming one of its own members (a field, getter or method for a
          // read; a field or setter for a write) answers that member, and
          // every other key (an element, a builtin array member) falls
          // through to the access on the array itself.
          if (dispatch.reflect || dispatch.probe || dispatch.numericKey) continue;
          // Only the names a string key can reach: private (`#`) and
          // compiler-owned (`%`) members are not properties of the instance.
          const names = new Set<string>();
          for (const field of info.fields.keys())
            if (isClassOwnEnumerableFieldName(field)) names.add(field);
          for (const method of info.methods.keys()) {
            const setter = method.startsWith("set:");
            const name = setter || method.startsWith("get:") ? method.slice(4) : method;
            if (setter !== dispatch.write && !(dispatch.write && info.fields.has(name))) continue;
            if (!name.startsWith("sym:") && arrayClassAnswers(lowerer, info, name)) names.add(name);
          }
          if (names.size === 0) continue;
          const local = `receiver.${dispatch.fn.locals.length}`;
          dispatch.fn.locals.push({
            id: local,
            name: "receiver",
            type: selected.receiver.type,
            mutable: false,
          });
          const receiver = varRef(local, selected.receiver.type, loc);
          const members: IrStmt[] = [...names].map((name) => {
            const body = this.propertyBody(lowerer, { ...dispatch, name }, info, receiver);
            return {
              kind: "if",
              cond: {
                kind: "strEq",
                negated: false,
                left: varRef(dispatch.keyLocal, STRING, loc),
                right: { kind: "strLit", value: name, type: STRING, loc },
                type: BOOL,
                loc,
              },
              then: dispatch.sloppy ? markSloppyFieldWrites(body) : body,
              else_: null,
              loc,
            };
          });
          dispatch.fn.body.splice(dispatch.branchIndex, 0, {
            kind: "if",
            cond: selected.condition,
            then: [{ kind: "varDecl", localId: local, init: selected.receiver, loc }, ...members],
            else_: null,
            loc,
          });
          changed = true;
          continue;
        }
        const receiverType: IrType = { kind: "object", className: info.def.name };
        const receiver = varRef("p.receiver", receiverType, loc);
        const helperKey = JSON.stringify([dispatch.operation, info.def.name]);
        const existingHelper = this.computedClassHelpers.get(helperKey);
        const callHelper = (helper: IrFunction): IrStmt => {
          const call: IrExpr = {
            kind: "call",
            callee: helper.name,
            // A table takes the key as a string, whichever local of this
            // helper holds it.
            args: helper.params.map((param) =>
              param.localId === "p.receiver"
                ? selected.receiver
                : param.localId === TABLE_KEY
                  ? varRef(dispatch.keyLocal, STRING, loc)
                  : varRef(param.localId, param.type, loc),
            ),
            type: helper.returnType,
            loc,
          };
          return {
            kind: "if",
            cond: selected.condition,
            then:
              dispatch.write && !dispatch.reflect
                ? [
                    { kind: "exprStmt", expr: call, loc },
                    { kind: "return", value: null, loc },
                  ]
                : [{ kind: "return", value: call, loc }],
            else_: null,
            loc,
          };
        };
        if (existingHelper && !dispatch.dynamicKey) {
          dispatch.fn.body.splice(dispatch.branchIndex, 0, callHelper(existingHelper));
          changed = true;
          continue;
        }
        const memberBody = (name: string): IrStmt[] => {
          if (
            streamRooted(info) &&
            STREAM_HOOK_NAMES.has(name) &&
            !dispatch.write &&
            !dispatch.reflect &&
            !info.fields.has(name) &&
            lowerer.findMethodOn(info, `get:${name}`) === null
          ) {
            // Node reads the five hooks from the instance's own property;
            // answer from the stream state rather than the class-view copy.
            const hasOwn: IrExpr = {
              kind: "libCall",
              fn: "stream.hookHas",
              args: [receiver, { kind: "strLit", value: name, type: STRING, loc }],
              type: BOOL,
              loc,
            };
            if (dispatch.probe === "own") return [{ kind: "return", value: hasOwn, loc }];
            if (dispatch.probe === "enumerable")
              // The descriptor's enumerable flag the define or assignment
              // gave the own hook, not merely the hook's presence.
              return [
                {
                  kind: "return",
                  value: {
                    kind: "libCall",
                    fn: "stream.hookEnumerable",
                    args: [receiver, { kind: "strLit", value: name, type: STRING, loc }],
                    type: BOOL,
                    loc,
                  },
                  loc,
                },
              ];
            if (dispatch.probe === "in") {
              if (findMethodOn(lowerer, info, name) !== null)
                return [
                  {
                    kind: "return",
                    value: { kind: "boolLit", value: true, type: BOOL, loc },
                    loc,
                  },
                ];
              return [{ kind: "return", value: hasOwn, loc }];
            }
            const method = findMethodOn(lowerer, info, name);
            const methodValue =
              method !== null && info.decl !== null
                ? classMethodValue(lowerer, info.decl, info, name, loc)
                : null;
            return [
              {
                kind: "return",
                value: {
                  kind: "libCall",
                  fn: "stream.hookGetOr",
                  args: [
                    receiver,
                    { kind: "strLit", value: name, type: STRING, loc },
                    lowerer.coerceToExpected(methodValue ?? dynUndefinedExpr(loc), DYN),
                  ],
                  type: DYN,
                  loc,
                },
                loc,
              },
            ];
          }
          if (
            dispatch.probe &&
            (name === "message" || name === "name") &&
            lowerer.isSubclassOf(info.def.name, "%Error") &&
            dispatch.probe !== "in"
          )
            return [
              {
                kind: "return",
                value:
                  dispatch.probe === "own"
                    ? {
                        kind: "fieldGet",
                        obj: lowerer.upcastTo(receiver, "%Error"),
                        className: "%Error",
                        field: `%${name}Present`,
                        type: BOOL,
                        loc,
                      }
                    : {
                        kind: "fieldGet",
                        obj: lowerer.upcastTo(receiver, "%Error"),
                        className: "%Error",
                        field: `%${name}Enumerable`,
                        type: BOOL,
                        loc,
                      },
                loc,
              },
            ];
          if (info.builtinStream !== undefined && streamProperty(name) && dispatch.probe)
            return [
              {
                kind: "return",
                value: {
                  kind: "boolLit",
                  value:
                    dispatch.probe === "in" && streamClassHasProperty(info.builtinStream, name),
                  type: BOOL,
                  loc,
                },
                loc,
              },
            ];
          if (
            ((info.builtinStream !== undefined && streamProperty(name)) ||
              eventTargetInheritedMember(info, name) ||
              dateInheritedMember(lowerer, info, name)) &&
            dispatch.probe
          )
            return [
              {
                kind: "return",
                value: { kind: "boolLit", value: dispatch.probe === "in", type: BOOL, loc },
                loc,
              },
            ];
          if (!dispatch.probe)
            return dispatch.reflect
              ? this.reflectPropertyBody(lowerer, { ...dispatch, name }, info, receiver)
              : this.propertyBody(lowerer, { ...dispatch, name }, info, receiver);
          const prototypeMethod =
            !info.fields.has(name) && observedPrototypeMethod(lowerer, info, name, loc, receiver);
          if (info.fields.has(name) || (dispatch.probe === "in" && !prototypeMethod)) {
            if (info.fields.has(name) && info.def.tracksOwnFields) {
              const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc);
              const symbol = symbolMemberKey(lowerer, info, name, loc);
              const fn =
                dispatch.probe === "in"
                  ? "dyn.hasKey"
                  : dispatch.probe === "own"
                    ? "dyn.hasOwn"
                    : "dyn.propertyIsEnumerable";
              return [
                {
                  kind: "return",
                  value: {
                    kind: "libCall",
                    fn: symbol ? `${fn}Computed` : fn,
                    args: [bag, symbol ?? { kind: "strLit", value: name, type: STRING, loc }],
                    type: BOOL,
                    loc,
                  },
                  loc,
                },
              ];
            }
            return [
              { kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
            ];
          }
          const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc);
          // A symbol-keyed member is probed by the helper's own symbol
          // branches, where `p.key` is the untyped key; a key table compares
          // names and has no such member.
          const symbol = name.startsWith("sym:") || name.startsWith("%symbol:");
          const fn =
            dispatch.probe === "in"
              ? "dyn.hasKey"
              : dispatch.probe === "own"
                ? "dyn.hasOwn"
                : "dyn.propertyIsEnumerable";
          return [
            {
              kind: "return",
              value: {
                kind: "libCall",
                fn: symbol ? `${fn}Computed` : fn,
                args: [
                  bag,
                  symbol
                    ? varRef("p.key", DYN, loc)
                    : { kind: "strLit", value: name, type: STRING, loc },
                ],
                type: BOOL,
                loc,
              },
              loc,
            },
          ];
        };
        if (dispatch.dynamicKey) {
          const symbols = new Map<string, IrExpr>();
          const symbolEntries: [ClassSymbolIdentity, string][] = [];
          if (info.symbolFields)
            for (const [symbol, name] of info.symbolFields) symbolEntries.push([symbol, name]);
          if (info.symbolMethods)
            for (const [symbol, name] of info.symbolMethods) symbolEntries.push([symbol, name]);
          for (const [symbol, name] of symbolEntries) {
            const declaration = typeof symbol === "string" ? undefined : symbol.valueDeclaration;
            // Module-scope consts and CommonJS key-table properties
            // (classSymbolKeyOfSymbol) both hold their key in a global.
            if (
              declaration &&
              ((ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) ||
                ts.isPropertyAssignment(declaration))
            ) {
              const symbolValue =
                typeof symbol === "string" ? null : lowerer.globalsBySymbol.get(symbol);
              if (symbolValue)
                symbols.set(
                  name,
                  lowerer.coerceToExpected(varRef(symbolValue.id, symbolValue.type, loc), DYN),
                );
            } else if (typeof symbol === "string") {
              // A registered identity (`registered:<name>`) has no binding;
              // its runtime key is the registry entry, which
              // symbolIdentityValue spells. Without this branch a dynamic
              // symbol key fell to the property bag and a native symbol field
              // read as undefined.
              const registry = symbolIdentityValue(lowerer, symbol, loc);
              if (registry) symbols.set(name, lowerer.coerceToExpected(registry, DYN));
            } else if (wellKnownSymbolOfField(name) !== null) {
              // A field keyed by a well-known symbol (Symbol.toStringTag).
              symbols.set(name, {
                kind: "dynFrom",
                type: DYN,
                loc,
                value: {
                  kind: "libCall",
                  fn: "sym.wellKnown",
                  args: [
                    { kind: "strLit", value: wellKnownSymbolOfField(name)!, type: STRING, loc },
                  ],
                  type: SYMBOL_T,
                  loc,
                },
              });
            }
          }
          for (let owner: ClassInfo | null = info; owner; owner = owner.base) {
            for (const method of [...owner.methods.keys()]) {
              // Accessors key by the property they define (`get [Symbol.toStringTag]`).
              const name =
                method.startsWith("get:") || method.startsWith("set:") ? method.slice(4) : method;
              if (name.startsWith("sym:")) {
                symbols.set(name, {
                  kind: "dynFrom",
                  type: DYN,
                  loc,
                  value: {
                    kind: "libCall",
                    fn: "sym.wellKnown",
                    args: [{ kind: "strLit", value: name.slice(4), type: STRING, loc }],
                    type: SYMBOL_T,
                    loc,
                  },
                });
              }
            }
          }
          const branches: IrStmt[] = [];
          if (!dispatch.write && !dispatch.reflect && !info.def.tracksOwnFields) {
            const key = varRef("p.key", DYN, loc);
            const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc);
            branches.push({
              kind: "if",
              cond: {
                kind: "libCall",
                fn: "dyn.hasOwnComputed",
                args: [bag, key],
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "return",
                  value: dispatch.probe
                    ? {
                        kind: "libCall",
                        fn:
                          dispatch.probe === "enumerable"
                            ? "dyn.propertyIsEnumerableComputed"
                            : "dyn.hasOwnComputed",
                        args: [bag, key],
                        type: BOOL,
                        loc,
                      }
                    : { kind: "dynKeyGet", value: bag, key, type: DYN, loc },
                  loc,
                },
              ],
              else_: null,
              loc,
            });
          }
          for (const [name, symbol] of symbols) {
            const before = lowerer.diags.length;
            let then: IrStmt[];
            try {
              then = memberBody(name);
            } catch (error) {
              if (!(error instanceof PoisonError) || !info.decl) throw error;
              const fence = lowerer.deferToRuntimeFence(before, info.decl, { kind: "statement" });
              if (!fence) throw error;
              then = [fence];
            }
            branches.push({
              kind: "if",
              cond: {
                kind: "dynScalarEq",
                left: varRef("p.key", DYN, loc),
                right: symbol,
                type: BOOL,
                loc,
              },
              then,
              else_: null,
              loc,
            });
          }
          if (branches.length) {
            dispatch.fn.body.unshift({
              kind: "if",
              cond: selected.condition,
              then: [
                {
                  kind: "if",
                  cond: {
                    kind: "dynTest",
                    test: "symbol",
                    value: varRef("p.key", DYN, loc),
                    type: BOOL,
                    loc,
                  },
                  then: transformStmtList(branches, {
                    stmt: (statement) => statement,
                    expr: (expression) =>
                      expression.kind === "varRef" && expression.localId === "p.receiver"
                        ? selected.receiver
                        : expression,
                  }),
                  else_: null,
                  loc,
                },
              ],
              else_: null,
              loc,
            });
            dispatch.branchIndex++;
          }
        }
        if (existingHelper) {
          dispatch.fn.body.splice(dispatch.branchIndex, 0, callHelper(existingHelper));
          changed = true;
          continue;
        }
        // A class with enough inherited names delegates the ones it does not
        // declare to a base class that has a table of its own for this
        // operation, so the inherited branches are not repeated. A runtime
        // base (Error, EventTarget, Date, a stream) has no table, so the
        // first program class in the chain answers its runtime members
        // itself. The base's table takes the same value, key, stored value
        // and Reflect receiver; the instance is upcast to it, whose fields
        // are an identical prefix of this class's layout.
        const collectNames = (): Set<string> => {
          const found = new Set<string>();
          for (const field of info.fields.keys())
            if (isClassOwnEnumerableFieldName(field)) found.add(field);
          const addMethods = (owner: ClassInfo): void => {
            const methodNames = [...owner.methods.keys()];
            if (owner.genericMethods) methodNames.push(...[...owner.genericMethods.keys()]);
            for (const method of methodNames) {
              const name =
                method.startsWith("get:") || method.startsWith("set:") ? method.slice(4) : method;
              if (isClassOwnEnumerableFieldName(name) && !name.startsWith("sym:")) found.add(name);
            }
          };
          for (let owner: ClassInfo | null = info; owner; owner = owner.base) addMethods(owner);
          return found;
        };
        let delegate: ClassInfo | null = null;
        for (let owner = info.base; owner !== null; owner = owner.base) {
          if (owner.decl !== null && !owner.def.runtime && tableClasses.has(owner.def.name)) {
            delegate = owner;
            break;
          }
        }
        if (delegate !== null) {
          // Only the names above the delegating base are shared, so they are
          // only worth sharing when this class would otherwise repeat them
          // and some other table would repeat them too.
          let inheritedNames = 0;
          for (let owner: ClassInfo | null = delegate; owner !== null; owner = owner.base) {
            inheritedNames += [...owner.fields.keys()].filter(isClassOwnEnumerableFieldName).length;
            inheritedNames += owner.methods.size + (owner.genericMethods?.size ?? 0);
          }
          let siblings = 0;
          for (const name of tableClasses) {
            if (name === info.def.name || name === delegate.def.name) continue;
            if (lowerer.isSubclassOf(name, delegate.def.name)) siblings++;
          }
          if (inheritedNames < INHERITED_NAMES_TO_SHARE || siblings === 0) delegate = null;
        }
        const names = delegate === null ? collectNames() : new Set<string>();
        if (delegate !== null) {
          for (
            let owner: ClassInfo | null = info;
            owner !== null && owner !== delegate;
            owner = owner.base
          ) {
            for (const field of owner.fieldOrder)
              if (isClassOwnEnumerableFieldName(field.name)) names.add(field.name);
            const methodNames = [...owner.methods.keys()];
            if (owner.genericMethods) methodNames.push(...[...owner.genericMethods.keys()]);
            for (const method of methodNames) {
              const name =
                method.startsWith("get:") || method.startsWith("set:") ? method.slice(4) : method;
              if (isClassOwnEnumerableFieldName(name) && !name.startsWith("sym:")) names.add(name);
            }
          }
          // A name the program reflects on some class prototype answers from
          // the receiver's own class's prototype view, which the base's table
          // cannot do: keep it in every table so the view starts at the
          // receiver's class.
          if (lowerer.prototypeMethodAccesses.size > 0) {
            for (const name of collectNames()) {
              if (!lowerer.prototypeMethodAccesses.has(name)) continue;
              const accessor =
                findMethodOn(lowerer, info, `get:${name}`) ??
                findMethodOn(lowerer, info, `set:${name}`);
              if (accessor !== null && prototypeViewable(accessor.declarer)) names.add(name);
            }
          }
        }
        const delegateName =
          delegate === null
            ? null
            : keyedHelperName(
                lowerer,
                "%dyn.class.keys",
                JSON.stringify([dispatch.operation, delegate.def.name]),
              );
        // A class rooted at Error also has the own properties its runtime
        // base keeps in slots (`stack`, `cause`), which are neither declared
        // fields nor bag entries. A read or a presence test of a name the
        // class does not declare is therefore asked of the instance's view,
        // where the runtime answers a key written as a literal. A write
        // keeps the bag, as a literal key's does (the runtime copies a
        // slot's property from it). A read of a key the bag holds (a
        // property or accessor the program added) stays a bag read with the
        // instance as receiver, so a getter sees the instance as `this`.
        // `stack` is read and written through the native slot, as the
        // by-name dispatch does.
        const errorRooted = lowerer.isSubclassOf(info.def.name, "%Error");
        if (delegateName === null) {
          if (errorRooted && !dispatch.probe && !dispatch.reflect) names.add("stack");
          if (info.builtinStream)
            for (const name of [
              ...STREAM_BOOL_PROPERTIES,
              ...STREAM_NUM_PROPERTIES,
              ...STREAM_STATE_GETTERS.keys(),
            ])
              names.add(name);
          const inherited = eventTargetApiMembers(info);
          if (inherited) for (const name of inherited) names.add(name);
          if (dateRootOf(info))
            for (const name of DATE_PROTOTYPE_METHOD_NAMES)
              if (dateInheritedMember(lowerer, info, name)) names.add(name);
        }
        // The five hook names answer from the stream state on a
        // stream-rooted class, so their branches must exist even when the
        // class declares no method of that name.
        if (streamRooted(info)) for (const hook of STREAM_HOOK_NAMES) names.add(hook);
        const delegateTo = (table: string): IrStmt[] => {
          const call: IrExpr = {
            kind: "call",
            callee: table,
            args: [
              varRef("p.0", DYN, loc),
              varRef(TABLE_KEY, STRING, loc),
              ...(dispatch.write ? [varRef("p.1", DYN, loc)] : []),
              ...(dispatch.reflect ? [varRef("p.reflectReceiver", DYN, loc)] : []),
              lowerer.upcastTo(receiver, delegate!.def.name),
            ],
            type: dispatch.fn.returnType,
            loc,
          };
          return dispatch.write && !dispatch.reflect
            ? [
                { kind: "exprStmt", expr: call, loc },
                { kind: "return", value: null, loc },
              ]
            : [{ kind: "return", value: call, loc }];
        };
        const branch: IrStmt[] = [];
        for (const name of names) {
          if (dispatch.numericKey && String(Number(name)) !== name) continue;
          const before = lowerer.diags.length;
          let body: IrStmt[];
          try {
            body = memberBody(name);
          } catch (error) {
            if (!(error instanceof PoisonError) || !info.decl) throw error;
            const fence = lowerer.deferToRuntimeFence(before, info.decl, { kind: "statement" });
            if (!fence) throw error;
            body = [fence];
          }
          branch.push({
            kind: "if",
            cond: {
              kind: "strEq",
              left: varRef(TABLE_KEY, STRING, loc),
              right: { kind: "strLit", value: name, type: STRING, loc },
              negated: false,
              type: BOOL,
              loc,
            },
            then: body,
            else_: null,
            loc,
          });
        }
        // A statement of this helper as the table's: the key is the table's
        // string parameter, and an optional read is a plain one (the value
        // a table receives is an instance, never null or undefined), so the
        // table is the same whichever helper of its operation builds it.
        const inTable = (expression: IrExpr): IrExpr =>
          expression.kind === "varRef" && expression.localId === dispatch.keyLocal
            ? varRef(TABLE_KEY, STRING, expression.loc)
            : expression.kind === "dynKeyGet" && expression.optional
              ? {
                  kind: "dynKeyGet",
                  key: expression.key,
                  value: expression.value,
                  type: expression.type,
                  loc: expression.loc,
                }
              : expression;
        // The helper's own generic operation on the instance's property bag,
        // with the instance as the receiver of a bag accessor or setter: its
        // last statement, and the bare return after a write's store.
        const bagFallthrough = (): IrStmt[] =>
          transformStmtList(dispatch.fn.body.slice(dispatch.write && !dispatch.reflect ? -2 : -1), {
            stmt: (statement) => statement,
            expr: (expression) =>
              expression.kind === "dynKeyGet" && expression.key.type.kind === "string"
                ? {
                    kind: "libCall",
                    fn: "dyn.bagGet",
                    args: [
                      expression.value,
                      expression.key,
                      lowerer.coerceToExpected(receiver, DYN),
                    ],
                    type: DYN,
                    loc,
                  }
                : expression.kind === "libCall" && expression.fn === "dyn.keySet"
                  ? {
                      ...expression,
                      fn: "dyn.bagSet",
                      args: [...expression.args, lowerer.coerceToExpected(receiver, DYN)],
                    }
                  : inTable(expression),
          });
        // The same operation on the instance's view.
        const viewFallthrough = (): IrStmt[] =>
          transformStmtList(dispatch.view(), { stmt: (statement) => statement, expr: inTable });
        // Keep each class's key table in a separate function. A single
        // function containing every boxed class grows quadratically during
        // LLVM's control-flow optimization for large library workloads.
        //
        // The table's signature is its operation's, not this helper's: the
        // value, the key as a string, what a write stores, Reflect's
        // receiver, and the instance. Every helper of the operation calls it,
        // so it takes nothing that only one of them has (the key before
        // conversion, an index).
        const params: IrParam[] = [
          { localId: "p.0", name: "value", type: DYN },
          { localId: TABLE_KEY, name: "key", type: STRING },
          ...(dispatch.write ? [{ localId: "p.1", name: "stored", type: DYN }] : []),
          ...(dispatch.reflect
            ? [{ localId: "p.reflectReceiver", name: "receiver", type: DYN }]
            : []),
          { localId: "p.receiver", name: "receiver", type: receiverType },
        ];
        const helper: IrFunction = {
          name: keyedHelperName(lowerer, "%dyn.class.keys", helperKey),
          params,
          returnType: dispatch.fn.returnType,
          locals: params.map((p) => ({
            id: p.localId,
            name: p.name,
            type: p.type,
            mutable: false,
          })),
          body: [
            ...branch,
            ...(delegateName !== null
              ? delegateTo(delegateName)
              : errorRooted && !dispatch.write
                ? dispatch.probe || dispatch.reflect
                  ? viewFallthrough()
                  : [
                      {
                        kind: "if" as const,
                        cond: transformExpr(dispatch.bagHas(), {
                          stmt: (statement) => statement,
                          expr: inTable,
                        }),
                        then: bagFallthrough(),
                        else_: null,
                        loc,
                      },
                      ...viewFallthrough(),
                    ]
                : bagFallthrough()),
          ],
          loc,
        };
        this.generated.add(helper);
        lowerer.liftedFns.push(helper);
        this.computedClassHelpers.set(helperKey, helper);
        dispatch.fn.body.splice(dispatch.branchIndex, 0, callHelper(helper));
        changed = true;
      }
    }
    for (const [fn, enumeration] of this.enumerations)
      for (const plan of this.propertyReceivers(lowerer, false, false)) {
        const classKey = `${fn}:${plan.key}`;
        if (!plan.info.def.tracksOwnFields || this.enumerationClasses.has(classKey)) continue;
        this.enumerationClasses.add(classKey);
        const loc = enumeration.loc;
        const { condition } = this.propertyReceiver(plan, loc);
        const bag = this.readPropertyBagOrEmpty(lowerer, varRef("p.0", DYN, loc), loc);
        enumeration.body.unshift({
          kind: "if",
          cond: condition,
          then: [
            {
              kind: "return",
              value: { kind: "libCall", fn, args: [bag], type: enumeration.returnType, loc },
              loc,
            },
          ],
          else_: null,
          loc,
        });
        changed = true;
      }
    if (this.constructDispatch)
      for (const [name, info] of this.constructors) {
        if (this.constructed.has(name)) continue;
        this.constructed.add(name);
        const loc = this.constructDispatch.loc;
        const callee = varRef("p.0", DYN, loc),
          input = varRef("p.1", DYN, loc);
        const args: IrExpr[] = [];
        let supported = true;
        for (let i = 0; i < info.ctorParams.length; i++) {
          const param = info.ctorParams[i]!;
          if (param.mode !== "required" && param.mode !== "omittable") {
            supported = false;
            break;
          }
          const value: IrExpr = {
            kind: "dynKeyGet",
            value: input,
            key: { kind: "strLit", value: String(i), type: STRING, loc },
            type: DYN,
            loc,
          };
          const arg = lowerer.coerceToExpected(value, param.type);
          if (!typeEquals(arg.type, param.type)) {
            supported = false;
            break;
          }
          args.push(arg);
        }
        if (!supported || !info.decl) continue;
        const cls = classValueRef(lowerer, info, info.decl);
        const result = constructedDynValue(lowerer, info, {
          kind: "new",
          className: name,
          args,
          type: { kind: "object", className: name },
          loc,
        });
        this.constructDispatch.body.unshift({
          kind: "if",
          cond: {
            kind: "dynScalarEq",
            left: callee,
            right: lowerer.coerceToExpected(cls, DYN),
            type: BOOL,
            loc,
          },
          then: [{ kind: "return", value: result, loc }],
          else_: null,
          loc,
        });
        changed = true;
      }
    if (this.staticPropertyBag)
      for (const name of this.boxedConstructors) {
        if (this.staticBagClasses.has(name)) continue;
        const info = lowerer.classes.get(name);
        if (!info?.decl || !isJsSourceFile(ts.getSourceFileOfNode(info.decl))) continue;
        const loc = this.staticPropertyBag.loc;
        const bag = classStaticData(lowerer, info, loc);
        if (!bag) continue;
        this.staticBagClasses.add(name);
        const value = varRef("value", DYN, loc);
        this.staticPropertyBag.body.unshift({
          kind: "if",
          cond: {
            kind: "libCall",
            fn: "dyn.classIs",
            args: [
              value,
              {
                kind: "strLit",
                value: typeKey({ kind: "classval", className: name }),
                type: STRING,
                loc,
              },
            ],
            type: BOOL,
            loc,
          },
          then: [{ kind: "return", value: bag, loc }],
          else_: null,
          loc,
        });
        changed = true;
      }
    changed = this.normalizeDispatches(lowerer) || changed;
    for (const fn of this.generated) fn.speculativeDispatch = true;
    return changed;
  }

  /** The receiver's own dynamic properties for a read: undefined while it has
   * none, and never stored, so reads stay valid on published objects. */
  /** Statements that return `className`'s stand-in prototype: one empty
   * object per class, created on first use and kept in a module global. */
  private prototypeStandIn(lowerer: Lowerer, className: string, loc: SrcLoc): IrStmt[] {
    const globalId = `%g.%prototype.standIn.${className}`;
    const readyId = `${globalId}.ready`;
    if (!this.prototypeStandIns.has(className)) {
      this.prototypeStandIns.add(className);
      lowerer.globalsList.push(
        { id: globalId, name: `${className}.prototype`, type: DYN, mutable: true },
        { id: readyId, name: `${className}.prototype.ready`, type: BOOL, mutable: true },
      );
    }
    return [
      {
        kind: "if",
        cond: { kind: "unary", op: "!", operand: varRef(readyId, BOOL, loc), type: BOOL, loc },
        then: [
          {
            kind: "assign",
            localId: globalId,
            value: { kind: "dynObjLit", fields: [], type: DYN, loc },
            loc,
          },
          {
            kind: "assign",
            localId: readyId,
            value: { kind: "boolLit", value: true, type: BOOL, loc },
            loc,
          },
        ],
        else_: null,
        loc,
      },
      { kind: "return", value: varRef(globalId, DYN, loc), loc },
    ];
  }

  /** The prototype of an instance of a class that has no prototype data of
   * its own (a generic class) below a class that has it: one object per
   * class, created from the nearest ancestor's prototype data on first use
   * and named like the class, so a view of the instance inherits what the
   * ancestors' prototypes hold and prints its class's name. Null when no
   * ancestor has prototype data that can be named without a receiver. */
  private inheritedPrototype(lowerer: Lowerer, info: ClassInfo, loc: SrcLoc): IrExpr | null {
    const name = `%prototype.inherited.${info.def.name}`;
    if (lowerer.liftedFnNamed(name) === undefined) {
      let base: IrExpr | null = null;
      for (let at = info.base; !base && at; at = at.base)
        base = classPrototypeData(lowerer, at, loc);
      if (!base) return null;
      const globalId = `%g.${name}`;
      const readyId = `${globalId}.ready`;
      lowerer.shareHelper(name);
      lowerer.globalsList.push(
        { id: globalId, name: `${info.def.name}.prototype.inherited`, type: DYN, mutable: true },
        {
          id: readyId,
          name: `${info.def.name}.prototype.inherited.ready`,
          type: BOOL,
          mutable: true,
        },
      );
      const value = varRef(globalId, DYN, loc);
      lowerer.liftedFns.push({
        name,
        params: [],
        returnType: DYN,
        locals: [],
        loc,
        speculativeDispatch: true,
        body: [
          {
            kind: "if",
            cond: { kind: "unary", op: "!", operand: varRef(readyId, BOOL, loc), type: BOOL, loc },
            then: [
              {
                kind: "assign",
                localId: globalId,
                value: { kind: "libCall", fn: "dyn.objCreate", args: [base], type: DYN, loc },
                loc,
              },
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.nameClassPrototype",
                  args: [
                    value,
                    {
                      kind: "strLit",
                      value: info.def.jsName ?? info.def.name,
                      type: STRING,
                      loc,
                    },
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              },
              {
                kind: "assign",
                localId: readyId,
                value: { kind: "boolLit", value: true, type: BOOL, loc },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          { kind: "return", value, loc },
        ],
      });
    }
    return { kind: "call", callee: name, args: [], type: DYN, loc };
  }

  private readPropertyBag(lowerer: Lowerer, receiver: IrExpr, loc: SrcLoc): IrExpr {
    const helper = classPropertiesHelper(lowerer, loc, true);
    this.generated.add(helper);
    return {
      kind: "call",
      callee: helper.name,
      args: [receiver.type.kind === "dyn" ? receiver : lowerer.coerceToExpected(receiver, DYN)],
      type: DYN,
      loc,
    };
  }

  /** The bag a read looks a key up in (`%dyn.class.readPropertiesOrEmpty`):
   * the receiver's own properties, or a fresh empty object (not stored) while
   * an instance has none, so inherited Object.prototype members still resolve
   * as on an empty bag. A non-instance is its own bag; an undefined receiver
   * stays undefined so the read throws Node's TypeError. */
  /** A key test on a read-only bag, which is undefined while the object has no
   * own dynamic properties. A shared helper evaluates the bag once and keeps
   * each class branch as small as the storing form. */
  private readBagHas(
    lowerer: Lowerer,
    fn: "dyn.hasKey" | "dyn.hasOwnComputed",
    bag: IrExpr,
    key: IrExpr,
    loc: SrcLoc,
  ): IrExpr {
    const name = fn === "dyn.hasKey" ? "%dyn.class.bagHas" : "%dyn.class.bagHasComputed";
    let helper = lowerer.liftedFnNamed(name);
    if (!helper) {
      const keyType = fn === "dyn.hasKey" ? STRING : DYN;
      const value = varRef("p.0", DYN, loc);
      helper = {
        name,
        params: [
          { localId: "p.0", name: "bag", type: DYN },
          { localId: "p.1", name: "key", type: keyType },
        ],
        returnType: BOOL,
        locals: [
          { id: "p.0", name: "bag", type: DYN, mutable: false },
          { id: "p.1", name: "key", type: keyType, mutable: false },
        ],
        body: [
          {
            kind: "if",
            cond: { kind: "dynTest", test: "undefined", value, type: BOOL, loc },
            then: [
              { kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
            ],
            else_: null,
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn,
              args: [value, varRef("p.1", keyType, loc)],
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        loc,
      };
      lowerer.liftedFns.push(helper);
    }
    this.generated.add(helper);
    return { kind: "call", callee: name, args: [bag, key], type: BOOL, loc };
  }

  /** `%dyn.class.bagHasOwn`: whether an instance's property bag holds `key`
   * as its own property. False before the instance has a bag. */
  private readBagHasOwn(lowerer: Lowerer, bag: IrExpr, key: IrExpr, loc: SrcLoc): IrExpr {
    const name = "%dyn.class.bagHasOwn";
    let helper = lowerer.liftedFnNamed(name);
    if (!helper) {
      const value = varRef("p.0", DYN, loc);
      helper = {
        name,
        params: [
          { localId: "p.0", name: "bag", type: DYN },
          { localId: "p.1", name: "key", type: STRING },
        ],
        returnType: BOOL,
        locals: [
          { id: "p.0", name: "bag", type: DYN, mutable: false },
          { id: "p.1", name: "key", type: STRING, mutable: false },
        ],
        body: [
          {
            kind: "if",
            cond: { kind: "dynTest", test: "undefined", value, type: BOOL, loc },
            then: [
              { kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc },
            ],
            else_: null,
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.hasOwn",
              args: [value, varRef("p.1", STRING, loc)],
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        loc,
      };
      lowerer.liftedFns.push(helper);
    }
    this.generated.add(helper);
    return { kind: "call", callee: name, args: [bag, key], type: BOOL, loc };
  }

  /** The `constructor` an instance of `info` inherits when it has no own
   * one. The class's prototype view answers its own `constructor` (a
   * replacement, or the class once reflection installed it). A view
   * without one answers the class itself unless reflection had populated it
   * (prototypeReflectedFlag, set when the view initializes): then the
   * program deleted the property, and the read continues to the base
   * class's prototype and past the last one to Object.prototype, as in
   * Node. A prototype's own `constructor` is read with the instance
   * `receiver` as `this`, so an accessor's getter runs on the instance. */
  private inheritedConstructor(
    lowerer: Lowerer,
    info: ClassInfo,
    key: IrExpr,
    receiver: IrExpr,
    loc: SrcLoc,
  ): IrExpr {
    const cls = lowerer.coerceToExpected(classValueRef(lowerer, info, info.decl!), DYN);
    const prototype = hasClassPrototypeData(info) ? classPrototypeData(lowerer, info, loc) : null;
    if (!prototype) return cls;
    const base = info.base;
    const read = (): IrExpr => ({
      kind: "libCall",
      fn: "dyn.reflectGet",
      args: [prototype, lowerer.coerceToExpected(key, DYN), receiver],
      type: DYN,
      loc,
    });
    // Past the last class prototype, the read continues to Object.prototype's data property.
    const next: IrExpr =
      base && !base.builtinError && base.decl && !base.generic && !base.localClass
        ? this.inheritedConstructor(lowerer, base, key, receiver, loc)
        : { kind: "dynKeyGet", value: prototype, key, type: DYN, loc };
    return {
      kind: "ternary",
      cond: { kind: "libCall", fn: "dyn.hasOwn", args: [prototype, key], type: BOOL, loc },
      then: read(),
      else_: {
        kind: "ternary",
        cond: varRef(prototypeReflectedFlag(lowerer, info), BOOL, loc),
        then: next,
        else_: cls,
        type: DYN,
        loc,
      },
      type: DYN,
      loc,
    };
  }

  /** The hints for which some boxed class declares a conversion method. A
   * string conversion calls toString first, so without a declared toString
   * or Symbol.toPrimitive it answers Object.prototype.toString's
   * "[object Object]" as before. */
  private convertingHints(lowerer: Lowerer): Set<ToPrimitiveHint> {
    const hints = new Set<ToPrimitiveHint>();
    for (const { info } of this.propertyReceivers(lowerer)) {
      if (
        conversionMethod(lowerer, info, "sym:toPrimitive") ||
        conversionMethod(lowerer, info, "toString")
      ) {
        hints.add("string");
        hints.add("number");
        hints.add("default");
      } else if (conversionMethod(lowerer, info, "valueOf")) {
        hints.add("number");
        hints.add("default");
      }
    }
    return hints;
  }

  /** An operation that converts dynamic operands to primitives, with each
   * operand passed through the hint's conversion helper first. Operations
   * with two dynamic operands evaluate both before converting the left one,
   * as JavaScript does. Returns null when `expr` needs no conversion. */
  private convertOperands(
    lowerer: Lowerer,
    fn: IrFunction,
    expr: IrExpr,
    converting: Set<ToPrimitiveHint>,
  ): IrExpr | null {
    const hint = toPrimitiveHint(expr);
    if (hint === null || !converting.has(hint)) return null;
    const loc = expr.loc;
    const convert = (value: IrExpr): IrExpr => ({
      kind: "call",
      callee: this.toPrimitiveHelper(lowerer, hint, loc),
      args: [value],
      type: DYN,
      loc,
    });
    if (expr.kind === "toString") {
      if (isConversion(expr.operand)) return null;
      return { ...expr, operand: convert(expr.operand) };
    }
    if (expr.kind === "dynKeyGet") {
      // A computed read converts its key after evaluating the receiver,
      // unless the receiver is null or undefined.
      if (expr.key.type.kind !== "dyn" || isConversion(expr.key)) return null;
      const [receiver, key] = this.hoistOperands(fn, [expr.value, expr.key], loc) as [
        Hoisted,
        Hoisted,
      ];
      return {
        kind: "seqExpr",
        stmts: receiver.stmts.concat(key.stmts),
        result: {
          ...expr,
          value: receiver.value,
          key: {
            kind: "ternary",
            cond: {
              kind: "dynTest",
              test: "nullish",
              negated: true,
              value: receiver.value,
              type: BOOL,
              loc,
            },
            then: convert(key.value),
            else_: key.value,
            type: DYN,
            loc,
          },
        },
        type: expr.type,
        loc,
      };
    }
    if (expr.kind !== "libCall") return null;
    const receiverNeeds = KEY_CALLS.get(expr.fn);
    if (receiverNeeds) {
      if (expr.args[1]?.type.kind !== "dyn" || isConversion(expr.args[1])) return null;
      // Every operand is evaluated before the key converts, as in
      // `obj[key] = value`, where the value is evaluated first.
      const hoisted = this.hoistOperands(fn, expr.args, loc);
      const args = hoisted.map((operand) => operand.value);
      const receiver = args[0]!;
      const admits: IrExpr | null =
        receiverNeeds === "any"
          ? null
          : receiverNeeds === "object"
            ? { kind: "unary", op: "!", operand: isPrimitive(receiver, loc), type: BOOL, loc }
            : { kind: "dynTest", test: "nullish", negated: true, value: receiver, type: BOOL, loc };
      args[1] = admits
        ? {
            kind: "ternary",
            cond: admits,
            then: convert(args[1]!),
            else_: args[1]!,
            type: DYN,
            loc,
          }
        : convert(args[1]!);
      return {
        kind: "seqExpr",
        stmts: hoisted.flatMap((operand) => operand.stmts),
        result: { ...expr, args },
        type: expr.type,
        loc,
      };
    }
    const dynamic = expr.args.flatMap((arg, i) => (arg.type.kind === "dyn" ? [i] : []));
    if (dynamic.some((i) => isConversion(expr.args[i]!) && expr.args[i]!.kind !== "dynFrom"))
      return null;
    const operands = dynamic.filter((i) => !isConversion(expr.args[i]!));
    if (operands.length === 0) return null;
    if (expr.args.length === 1) return { ...expr, args: [convert(expr.args[0]!)] };
    // Every operand is evaluated before the first conversion.
    const hoisted = expr.args.map((arg): Hoisted =>
      arg.kind === "strLit" || arg.kind === "numLit" || arg.kind === "boolLit"
        ? { stmts: [], value: arg }
        : this.hoistOperands(fn, [arg], loc)[0]!,
    );
    const args = hoisted.map((operand) => operand.value);
    if (expr.fn === "dyn.abstractEq") {
      // Loose equality converts an object only when the other operand is a
      // primitive other than null and undefined.
      if (dynamic.length !== 2) return null;
      const primitive = (value: IrExpr): IrExpr =>
        (["number", "string", "boolean", "bigint", "symbol"] as const)
          .map((test): IrExpr => ({ kind: "dynTest", test, value, type: BOOL, loc }))
          .reduce((a, b) => ({ kind: "logical", op: "||", left: a, right: b, type: BOOL, loc }));
      const [left, right] = [args[0]!, args[1]!];
      for (const i of operands)
        args[i] = {
          kind: "ternary",
          cond: primitive(i === 0 ? right : left),
          then: convert(args[i]!),
          else_: args[i]!,
          type: DYN,
          loc,
        };
    } else for (const i of operands) args[i] = convert(args[i]!);
    return {
      kind: "seqExpr",
      stmts: hoisted.flatMap((operand) => operand.stmts),
      result: { ...expr, args },
      type: expr.type,
      loc,
    };
  }

  /** The method and accessor names of boxed classes whose instances can
   * carry their class's prototype data. */
  private prototypeMemberNames(lowerer: Lowerer): Set<string> {
    const names = new Set<string>();
    for (const { info } of this.propertyReceivers(lowerer)) {
      if (!hasClassPrototypeData(info)) continue;
      for (let c: ClassInfo | null = info; c; c = c.base)
        for (const name of c.methods.keys())
          names.add(name.startsWith("get:") || name.startsWith("set:") ? name.slice(4) : name);
    }
    return names;
  }

  /** The methods some boxed class declares among valueOf and toString. */
  private calledConversions(lowerer: Lowerer): Set<"valueOf" | "toString"> {
    const methods = new Set<"valueOf" | "toString">();
    for (const { info } of this.propertyReceivers(lowerer)) {
      if (conversionMethod(lowerer, info, "valueOf")) methods.add("valueOf");
      if (conversionMethod(lowerer, info, "toString")) methods.add("toString");
    }
    return methods;
  }

  /** `value.valueOf()` or `value.toString(argument)` on a dynamic receiver:
   * a boxed instance of a class declaring the method calls it, any other
   * value keeps the runtime method call. The toString result must be a
   * string, as for the runtime's own-member call. */
  private convertMethodCall(
    lowerer: Lowerer,
    fn: IrFunction,
    expr: IrExpr,
    calling: Set<"valueOf" | "toString">,
  ): IrExpr | null {
    if (expr.kind !== "libCall" || (expr.fn !== "dyn.valueOf" && expr.fn !== "dyn.toString"))
      return null;
    const method = expr.fn === "dyn.valueOf" ? "valueOf" : "toString";
    const receiver = expr.args[0]!;
    if (!calling.has(method)) return null;
    if (receiver.kind === "varRef" && receiver.localId.startsWith(CONVERSION_CALL_PREFIX))
      return null;
    const loc = expr.loc;
    const operands = this.hoistOperands(
      fn,
      method === "toString" ? [receiver, expr.args[1]!] : [receiver],
      loc,
      CONVERSION_CALL_PREFIX,
    );
    const values = operands.map((operand) => operand.value);
    const helpers = this.conversionCallHelpers(lowerer, method, loc);
    return {
      kind: "seqExpr",
      stmts: operands.flatMap((operand) => operand.stmts),
      result: {
        kind: "ternary",
        cond: { kind: "call", callee: helpers.test.name, args: [values[0]!], type: BOOL, loc },
        then: { kind: "call", callee: helpers.call.name, args: values, type: expr.type, loc },
        else_: { ...expr, args: [...values, ...expr.args.slice(values.length)] },
        type: expr.type,
        loc,
      },
      type: expr.type,
      loc,
    };
  }

  private conversionCallHelpers(
    lowerer: Lowerer,
    method: "valueOf" | "toString",
    loc: SrcLoc,
  ): { test: IrFunction; call: IrFunction } {
    let helpers = this.conversionCalls.get(method);
    if (!helpers) {
      const at = helperLoc(loc);
      const params: IrParam[] = [
        { localId: "p.0", name: "value", type: DYN },
        ...(method === "toString" ? [{ localId: "p.1", name: "argument", type: DYN }] : []),
      ];
      const locals = params.map((param) => ({
        id: param.localId,
        name: param.name,
        type: param.type,
        mutable: false,
      }));
      const name = { kind: "strLit" as const, value: method, type: STRING, loc: at };
      const test: IrFunction = {
        name: `${TO_PRIMITIVE_PREFIX}${method}.test`,
        params: params.slice(0, 1),
        locals: locals.slice(0, 1),
        returnType: BOOL,
        body: [
          {
            kind: "return",
            value: { kind: "boolLit", value: false, type: BOOL, loc: at },
            loc: at,
          },
        ],
        loc: at,
      };
      const call: IrFunction = {
        name: `${TO_PRIMITIVE_PREFIX}${method}.call`,
        params,
        locals,
        returnType: method === "toString" ? STRING : DYN,
        body: [
          {
            kind: "return",
            value:
              method === "toString"
                ? {
                    kind: "libCall",
                    fn: "dyn.toString",
                    args: [varRef("p.0", DYN, at), varRef("p.1", DYN, at), name],
                    type: STRING,
                    loc: at,
                  }
                : {
                    kind: "libCall",
                    fn: "dyn.valueOf",
                    args: [varRef("p.0", DYN, at), name],
                    type: DYN,
                    loc: at,
                  },
            loc: at,
          },
        ],
        loc: at,
      };
      helpers = { test, call, classes: new Set() };
      this.conversionCalls.set(method, helpers);
      this.generated.add(test);
      this.generated.add(call);
      lowerer.liftedFns.push(test, call);
    }
    return helpers;
  }

  /** Evaluates each operand into a fresh local, in order. */
  private hoistOperands(
    fn: IrFunction,
    operands: readonly IrExpr[],
    loc: SrcLoc,
    prefix = "%toPrimitive.operand.",
  ): Hoisted[] {
    return operands.map((operand) => {
      const id = `${prefix}${fn.locals.length}`;
      fn.locals.push({ id, name: "operand", type: operand.type, mutable: false });
      const stmts: IrStmt[] = [{ kind: "varDecl", localId: id, init: operand, loc }];
      return { stmts, value: varRef(id, operand.type, loc) };
    });
  }

  /** The conversion helper for `hint`: a boxed class instance answers its
   * OrdinaryToPrimitive result, any other value is returned unchanged for
   * the runtime operation to convert. Arms are added per boxed class. */
  private toPrimitiveHelper(lowerer: Lowerer, hint: ToPrimitiveHint, loc: SrcLoc): string {
    let conversion = this.toPrimitives.get(hint);
    if (!conversion) {
      const at = helperLoc(loc);
      const fn: IrFunction = {
        name: `${TO_PRIMITIVE_PREFIX}${hint}`,
        params: [{ localId: "p.0", name: "value", type: DYN }],
        locals: [{ id: "p.0", name: "value", type: DYN, mutable: false }],
        returnType: DYN,
        body: [{ kind: "return", value: varRef("p.0", DYN, at), loc: at }],
        loc: at,
      };
      conversion = { fn, classes: new Set() };
      this.toPrimitives.set(hint, conversion);
      this.generated.add(fn);
      lowerer.liftedFns.push(fn);
    }
    return conversion.fn.name;
  }

  /** OrdinaryToPrimitive for one boxed class: the declared conversion
   * methods in hint order, each result returned when it is a primitive.
   * Object.prototype.valueOf answers the object itself and its toString
   * answers "[object Object]". */
  private toPrimitiveArm(
    lowerer: Lowerer,
    plan: PropertyReceiver,
    hint: ToPrimitiveHint,
    helper: IrFunction,
  ): IrStmt | null {
    const { info } = plan;
    const loc = helper.loc;
    const { condition } = this.propertyReceiver(plan, loc);
    if (conversionMethod(lowerer, info, "sym:toPrimitive")) {
      // A Symbol.toPrimitive method decides alone: its result must be a
      // primitive.
      const result = `%toPrimitive.exotic.${helper.locals.length}`;
      helper.locals.push({ id: result, name: "exotic", type: DYN, mutable: false });
      const hintValue: IrExpr = {
        kind: "dynFrom",
        value: { kind: "strLit", value: hint, type: STRING, loc },
        type: DYN,
        loc,
      };
      const body: IrStmt[] = [
        {
          kind: "varDecl",
          localId: result,
          init: {
            kind: "call",
            callee: this.toPrimitiveCall(lowerer, plan, "sym:toPrimitive", 1, loc),
            args: [varRef("p.0", DYN, loc), hintValue],
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: isPrimitive(varRef(result, DYN, loc), loc),
          then: [{ kind: "return", value: varRef(result, DYN, loc), loc }],
          else_: null,
          loc,
        },
        {
          kind: "return",
          value: nodeThrowExpr(1, "", "Cannot convert object to primitive value", DYN, loc),
          loc,
        },
      ];
      return { kind: "if", cond: condition, then: body, else_: null, loc };
    }
    // Date.prototype[Symbol.toPrimitive] takes "default" as "string", and a
    // class declared `extends Date` inherits Date's toString and valueOf,
    // which answer primitives from the time value.
    const dateRoot = dateRootOf(info);
    if (dateRoot) {
      const dateOrder: ("valueOf" | "toString")[] =
        hint === "number" ? ["valueOf", "toString"] : ["toString", "valueOf"];
      const { receiver } = this.propertyReceiver(plan, loc);
      const body: IrStmt[] = [];
      for (const method of dateOrder) {
        if (!conversionMethod(lowerer, info, method)) {
          const time: IrExpr = {
            kind: "fieldGet",
            obj: upcastTo(lowerer, receiver, dateRoot.def.name),
            className: dateRoot.def.name,
            field: DATE_TIME_FIELD,
            type: DATE_T,
            loc,
          };
          body.push({
            kind: "return",
            value: lowerer.coerceToExpected(dateValueMethod(method, time, loc)!, DYN),
            loc,
          });
          break;
        }
        const result = `%toPrimitive.${method}.${helper.locals.length}`;
        helper.locals.push({ id: result, name: method, type: DYN, mutable: false });
        body.push(
          {
            kind: "varDecl",
            localId: result,
            init: {
              kind: "call",
              callee: this.toPrimitiveCall(lowerer, plan, method, 0, loc),
              args: [varRef("p.0", DYN, loc)],
              type: DYN,
              loc,
            },
            loc,
          },
          {
            kind: "if",
            cond: isPrimitive(varRef(result, DYN, loc), loc),
            then: [{ kind: "return", value: varRef(result, DYN, loc), loc }],
            else_: null,
            loc,
          },
        );
      }
      if (body.at(-1)?.kind !== "return")
        body.push({
          kind: "return",
          value: nodeThrowExpr(1, "", "Cannot convert object to primitive value", DYN, loc),
          loc,
        });
      return {
        kind: "if",
        cond: this.propertyReceiver(plan, loc).condition,
        then: body,
        else_: null,
        loc,
      };
    }
    const order: ("valueOf" | "toString")[] =
      hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"];
    if (!order.some((method) => conversionMethod(lowerer, info, method))) return null;
    if (hint === "string" && !conversionMethod(lowerer, info, "toString")) return null;
    const body: IrStmt[] = [];
    let settled = false;
    for (const method of order) {
      if (!conversionMethod(lowerer, info, method)) {
        if (method === "toString") {
          body.push({
            kind: "return",
            value: {
              kind: "dynFrom",
              value: { kind: "strLit", value: "[object Object]", type: STRING, loc },
              type: DYN,
              loc,
            },
            loc,
          });
          settled = true;
          break;
        }
        continue;
      }
      const result = `%toPrimitive.${method}.${helper.locals.length}`;
      helper.locals.push({ id: result, name: method, type: DYN, mutable: false });
      body.push(
        {
          kind: "varDecl",
          localId: result,
          init: {
            kind: "call",
            callee: this.toPrimitiveCall(lowerer, plan, method, 0, loc),
            args: [varRef("p.0", DYN, loc)],
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "if",
          cond: isPrimitive(varRef(result, DYN, loc), loc),
          then: [{ kind: "return", value: varRef(result, DYN, loc), loc }],
          else_: null,
          loc,
        },
      );
    }
    if (!settled)
      body.push({
        kind: "return",
        value: nodeThrowExpr(1, "", "Cannot convert object to primitive value", DYN, loc),
        loc,
      });
    return { kind: "if", cond: condition, then: body, else_: null, loc };
  }

  /** A function calling `method` with `arity` arguments on a boxed instance
   * of `plan`'s class, as a dynamic method call would: an own replacement on
   * the instance answers first for methods the program can replace. */
  private toPrimitiveCall(
    lowerer: Lowerer,
    plan: PropertyReceiver,
    method: ConversionMethod,
    arity: number,
    loc: SrcLoc,
  ): string {
    const key = JSON.stringify([plan.key, method, arity]);
    const existing = this.toPrimitiveCalls.get(key);
    if (existing) return existing.name;
    const { info } = plan;
    const { receiver } = this.propertyReceiver(plan, loc);
    const args = Array.from({ length: arity }, (_, i) => varRef(`p.${i + 1}`, DYN, loc));
    const source: Invoke = {
      kind: "dynInvoke",
      recv: varRef("p.0", DYN, loc),
      method,
      calleeName: method === "sym:toPrimitive" ? "value[Symbol.toPrimitive]" : `value.${method}`,
      args,
      type: DYN,
      loc,
    };
    const value = varRef("p.0", DYN, loc);
    let callback: IrExpr = dynUndefinedExpr(loc);
    if (isClassCallback(lowerer, info, method)) {
      const prototypeMethod = lowerer.prototypeMethodAccesses.has(method);
      if (prototypeMethod) classPrototypeData(lowerer, info, loc);
      const bag = this.readPropertyBagOrEmpty(lowerer, value, loc);
      callback = {
        kind: "ternary",
        cond: prototypeMethod
          ? { kind: "boolLit", value: true, type: BOOL, loc }
          : {
              kind: "libCall",
              fn: "dyn.hasKey",
              args: [bag, { kind: "strLit", value: method, type: STRING, loc }],
              type: BOOL,
              loc,
            },
        then: {
          kind: "dynObjLit",
          fields: [
            {
              key: { kind: "strLit", value: "value", type: STRING, loc },
              value: {
                kind: "dynKeyGet",
                value: bag,
                key: { kind: "strLit", value: method, type: STRING, loc },
                type: DYN,
                loc,
              },
            },
          ],
          type: DYN,
          loc,
        },
        else_: dynUndefinedExpr(loc),
        type: DYN,
        loc,
      };
    }
    const params: IrParam[] = [
      { localId: "p.0", name: "value", type: DYN },
      ...args.map((_, i) => ({ localId: `p.${i + 1}`, name: `p${i + 1}`, type: DYN })),
    ];
    const fn: IrFunction = {
      name: `${TO_PRIMITIVE_PREFIX}call.${this.toPrimitiveCalls.size}`,
      params,
      locals: [
        ...params.map((param) => ({
          id: param.localId,
          name: param.name,
          type: param.type,
          mutable: false,
        })),
        { id: "p.callback", name: "callback", type: DYN, mutable: false },
        { id: "p.calleeName", name: "calleeName", type: STRING, mutable: false },
      ],
      returnType: DYN,
      body: [],
      loc,
    };
    const dispatch: Dispatch = { source, fn, callback: fn, classes: new Set() };
    const before = lowerer.diags.length;
    let body: IrStmt[];
    try {
      body = this.methodBody(lowerer, dispatch, info, receiver);
    } catch (error) {
      if (!(error instanceof PoisonError) || !info.decl) throw error;
      const fence = lowerer.deferToRuntimeFence(before, info.decl, { kind: "statement" });
      if (!fence) throw error;
      body = [fence];
    }
    fn.body = [
      { kind: "varDecl", localId: "p.callback", init: callback, loc },
      {
        kind: "varDecl",
        localId: "p.calleeName",
        init: { kind: "strLit", value: source.calleeName, type: STRING, loc },
        loc,
      },
      ...body,
    ];
    this.toPrimitiveCalls.set(key, fn);
    this.generated.add(fn);
    lowerer.liftedFns.push(fn);
    return fn.name;
  }

  private readPropertyBagOrEmpty(lowerer: Lowerer, receiver: IrExpr, loc: SrcLoc): IrExpr {
    // One call per read site: large JS programs have a branch per class and
    // property, so the absent-bag handling lives in the shared helper.
    let helper = lowerer.liftedFnNamed(READ_PROPERTIES_OR_EMPTY);
    if (!helper) {
      // Settled by finalize; until then, the read-only bag's own dispatch.
      helper = {
        ...classPropertiesHelper(lowerer, loc, true),
        name: READ_PROPERTIES_OR_EMPTY,
      };
      helper = structuredClone(helper);
      lowerer.liftedFns.push(helper);
    }
    this.generated.add(helper);
    return {
      kind: "call",
      callee: helper.name,
      args: [receiver.type.kind === "dyn" ? receiver : lowerer.coerceToExpected(receiver, DYN)],
      type: DYN,
      loc,
    };
  }

  /** A known native class can access its shared bag directly. Keep the
   * receiver as an owned parameter so calls and temporary instances retain
   * their ordinary evaluation and lifetime rules without a boxed capsule. */
  private typedPropertyBag(
    lowerer: Lowerer,
    type: Extract<IrType, { kind: "object" }>,
    loc: SrcLoc,
    readOnly: boolean,
  ): IrFunction | null {
    // A superclass constructor can be the first code to access this bag.
    // Its receiver still needs the actual subclass's prototype.
    if (lowerer.classes.get(type.className)?.subclasses.length) return null;
    const key = `${type.className}:${readOnly}`;
    const existing = this.typedPropertyBags.get(key);
    if (existing) return existing;
    const initializers = this.bagInitializers.get(type.className);
    if (!initializers) return null;
    const receiver = varRef("p.0", type, loc);
    const bag: IrExpr = {
      kind: "fieldGet",
      obj: receiver,
      className: type.className,
      field: PROPERTY_BAG,
      type: DYN,
      loc,
    };
    const initialize: Extract<IrStmt, { kind: "fieldSet" }> = {
      ...initializers[0]!,
      obj: receiver,
      value: transformExpr(initializers[0]!.value, {
        stmt: (stmt) => stmt,
        expr: (expr) => {
          const checked = (e: IrExpr): boolean =>
            e.kind === "dynCheck" && e.value.kind === "varRef" && e.value.localId === "p.0";
          // The checked receiver, possibly cast to this class (the prototype
          // helper's argument), is the typed parameter itself.
          if (
            expr.kind === "downcast" &&
            checked(expr.value) &&
            expr.type.kind === "object" &&
            expr.type.className === type.className
          )
            return receiver;
          return checked(expr) ? receiver : expr;
        },
      }),
      loc,
    };
    const helper: IrFunction = {
      name: `%class.${readOnly ? "readProperties" : "properties"}:${type.className}`,
      params: [{ localId: "p.0", name: "value", type }],
      returnType: DYN,
      locals: [{ id: "p.0", name: "value", type, mutable: false }],
      loc,
      body: [
        {
          kind: "if",
          cond: { kind: "dynTest", test: "undefined", value: bag, type: BOOL, loc },
          then: [initialize],
          else_: null,
          loc,
        },
        { kind: "return", value: bag, loc },
      ],
    };
    initializers.push(initialize);
    this.typedPropertyBags.set(key, helper);
    if (readOnly) this.readPropertyBags.push({ helper, initialize });
    this.generated.add(helper);
    lowerer.liftedFns.push(helper);
    return helper;
  }

  /** The read-only bag a class branch reads for its receiver: the
   * receiver's own field when the branch selected the receiver's exact
   * class, otherwise the dispatch over every class (readPropertyBag, or
   * readPropertyBagOrEmpty with `orEmpty`). With `lookup`, a site that only
   * looks a string key up through the prototype chain (`dyn.hasKey`, then a
   * read of the key) reads an absent bag's prototype itself instead of a
   * fresh object created from it: `Object.create(p)` holds no key of its own,
   * so both answer the same, without an object allocated per read. */
  private branchPropertyBag(
    lowerer: Lowerer,
    info: ClassInfo,
    receiver: IrExpr,
    orEmpty: boolean,
    loc: SrcLoc,
    lookup = false,
  ): IrExpr {
    const helper = this.exactPropertyBag(lowerer, info, receiver, orEmpty, loc, lookup);
    if (helper) return { kind: "call", callee: helper.name, args: [receiver], type: DYN, loc };
    return orEmpty
      ? this.readPropertyBagOrEmpty(lowerer, lowerer.coerceToExpected(receiver, DYN), loc)
      : this.readPropertyBag(lowerer, receiver, loc);
  }

  /** `%class.branchProperties[OrEmpty]:<class>(receiver)`: the read-only bag of
   * an instance of exactly `info`. A class branch of the dispatch helpers
   * selects a canonical receiver (normalizeDispatches gives an instance its
   * actual class's capsule), so its branch for `info` sees only instances
   * of `info`; instances of its subclasses take their own branches. Such a
   * receiver needs neither the dispatch over every class nor a boxed copy of
   * itself. Null
   * when `receiver` is not typed as `info`, when a runtime or builtin class
   * in the family keeps its own property contract, or before the class has
   * a bag. With `lookup`, the helper (`%class.branchPropertiesLookup[OrEmpty]:<class>`)
   * answers an absent bag's prototype in place of the bag (branchPropertyBag). */
  private exactPropertyBag(
    lowerer: Lowerer,
    info: ClassInfo,
    receiver: IrExpr,
    orEmpty: boolean,
    loc: SrcLoc,
    lookup = false,
  ): IrFunction | null {
    const type = receiver.type;
    if (type.kind !== "object" || type.className !== info.def.name) return null;
    for (let current: ClassInfo | null = info; current; current = current.base)
      if (
        current.def.runtime ||
        current.builtinEmitter ||
        current.builtinStream ||
        current.builtinError
      )
        return null;
    const key = `${type.className}:${orEmpty}${lookup ? ":lookup" : ""}`;
    const existing = this.exactPropertyBags.get(key);
    if (existing) return existing;
    const initializers = this.bagInitializers.get(type.className);
    if (!initializers) return null;
    const self = varRef("p.0", type, loc);
    const bag: IrExpr = {
      kind: "fieldGet",
      obj: self,
      className: type.className,
      field: PROPERTY_BAG,
      type: DYN,
      loc,
    };
    const initialize: Extract<IrStmt, { kind: "fieldSet" }> = {
      ...initializers[0]!,
      obj: self,
      value: withTypedReceiver(initializers[0]!.value, self),
      loc,
    };
    const helper: IrFunction = {
      name: `%class.branchProperties${lookup ? "Lookup" : ""}${orEmpty ? "OrEmpty" : ""}:${type.className}`,
      params: [{ localId: "p.0", name: "value", type }],
      returnType: DYN,
      locals: [{ id: "p.0", name: "value", type, mutable: false }],
      loc,
      body: [
        {
          kind: "if",
          cond: { kind: "dynTest", test: "undefined", value: bag, type: BOOL, loc },
          then: [initialize],
          else_: null,
          loc,
        },
        { kind: "return", value: bag, loc },
      ],
    };
    // Initializers gain their prototype as subclasses become constructible;
    // finalize then turns the lazy store into the read's result.
    initializers.push(initialize);
    this.exactPropertyBags.set(key, helper);
    this.readPropertyBags.push({ helper, initialize, orEmpty, lookup });
    this.generated.add(helper);
    lowerer.liftedFns.push(helper);
    return helper;
  }

  /** The prototype a new property bag of `current` (or of the subclass the
   * receiver is) starts from, or null when `current` has no prototype data.
   * A class with constructible subclasses that have prototype data selects
   * it through its `%class.bagPrototype` helper; any other class reads its
   * own prototype data. */
  /** The lazy bag stores as they stand in the generated bodies, by class.
   * Worklist passes that transform every function rebuild statement
   * objects, so a recorded initializer can be a detached copy; a store that
   * gains its prototype must be updated where it runs. */
  private liveBagInitializers(): Map<string, Extract<IrStmt, { kind: "fieldSet" }>[]> {
    const live = new Map<string, Extract<IrStmt, { kind: "fieldSet" }>[]>();
    const add = (stmt: IrStmt | undefined): void => {
      if (stmt?.kind !== "if") return;
      const store = stmt.then[0];
      if (store?.kind !== "fieldSet" || store.field !== PROPERTY_BAG) return;
      const list = live.get(store.className);
      if (list) list.push(store);
      else live.set(store.className, [store]);
    };
    // The complete dispatch guards each class's lazy store by its receiver.
    for (const stmt of this.propertyBag?.body ?? []) if (stmt.kind === "if") add(stmt.then[0]);
    for (const helper of this.typedPropertyBags.values()) add(helper.body[0]);
    for (const helper of this.exactPropertyBags.values()) add(helper.body[0]);
    return live;
  }

  private bagPrototype(
    lowerer: Lowerer,
    current: ClassInfo,
    receiver: IrExpr,
    loc: SrcLoc,
  ): IrExpr | null {
    const arg: IrExpr =
      receiver.type.kind === "object" && receiver.type.className !== current.def.name
        ? {
            kind: "downcast",
            value: receiver,
            type: { kind: "object", className: current.def.name },
            loc,
          }
        : receiver;
    const helper = this.bagPrototypeHelper(lowerer, current, loc);
    return helper
      ? { kind: "call", callee: helper.name, args: [arg], type: DYN, loc }
      : classPrototypeData(lowerer, current, loc, arg);
  }

  /** `%class.bagPrototype:<class>(this)`: the prototype data of the most
   * derived constructible class `this` is an instance of, tested from the
   * last subclass to the first and then the class itself. One helper per
   * class, calling its subclasses' helpers, keeps every property-bag branch
   * a single call: a whole hierarchy inlined into each branch grows with the
   * square of its depth. Null when the class has no prototype data, in which
   * case its subclasses are not tested either, or while no constructible
   * subclass has any. The body is rebuilt on each use, as classes become
   * constructible. */
  private bagPrototypeHelper(lowerer: Lowerer, current: ClassInfo, loc: SrcLoc): IrFunction | null {
    const type: IrType = { kind: "object", className: current.def.name };
    const self = varRef("this", type, loc);
    const own = classPrototypeData(lowerer, current, loc, self);
    if (!own) return null;
    const body: IrStmt[] = [];
    const children = current.subclasses.filter((child) => lowerer.classCanBeConstructed(child));
    for (const child of children.reverse()) {
      const selected = this.bagPrototype(lowerer, child, self, loc);
      if (!selected) continue;
      body.push({
        kind: "if",
        cond: { kind: "instanceOf", value: self, className: child.def.name, type: BOOL, loc },
        then: [{ kind: "return", value: selected, loc }],
        else_: null,
        loc,
      });
    }
    let helper = this.bagPrototypeHelpers.get(current.def.name);
    if (!helper && body.length === 0) return null;
    body.push({ kind: "return", value: own, loc });
    if (!helper) {
      helper = {
        name: `%class.bagPrototype:${current.def.name}`,
        params: [{ localId: "this", name: "this", type }],
        returnType: DYN,
        locals: [{ id: "this", name: "this", type, mutable: false }],
        body,
        loc,
      };
      this.bagPrototypeHelpers.set(current.def.name, helper);
      this.generated.add(helper);
      lowerer.liftedFns.push(helper);
    }
    helper.body = body;
    return helper;
  }

  /** Prototype state may appear in a later reachable body, so read-only bags
   * settle only after the dispatch worklist closes. A read never stores: an
   * absent empty bag stays undefined (callers test it), and an absent
   * prototype-backed bag is produced for this read only. A published object
   * cannot take the store, and Node's reads never write. */
  finalize(lowerer?: Lowerer): void {
    // Each table serves every site that reaches it.
    if (lowerer) for (const fn of this.generated) lowerer.shareHelper(fn);
    if (lowerer) this.recordBagInitializers(lowerer);
    for (const { helper, initialize, orEmpty, lookup } of this.readPropertyBags) {
      const absent = helper.body[0];
      const value = initialize.value;
      // A lookup reads the prototype a prototype-backed bag would be created
      // from (`dyn.objCreate(prototype)`), not a fresh object per read.
      const prototype =
        lookup &&
        value.kind === "libCall" &&
        value.fn === "dyn.objCreate" &&
        value.args.length === 1
          ? value.args[0]!
          : null;
      if (isEmptyBag(value) && !orEmpty) helper.body.shift();
      else if (absent?.kind === "if")
        absent.then = [{ kind: "return", value: prototype ?? value, loc: initialize.loc }];
    }
    // The untyped read-only accessor selects the receiver's class as the
    // complete property-bag dispatch does, without its lazy stores.
    for (const fn of lowerer?.liftedFns ?? []) {
      if (
        !this.propertyBag ||
        (fn.name !== READ_PROPERTIES && fn.name !== READ_PROPERTIES_OR_EMPTY)
      )
        continue;
      fn.locals = structuredClone(this.propertyBag.locals);
      fn.body = readOnlyBagBody(
        structuredClone(this.propertyBag.body),
        fn.name === READ_PROPERTIES_OR_EMPTY,
      );
    }
    if (lowerer) this.guardClassTables(lowerer);
    if (lowerer) this.guardPropertyHelpers(lowerer);
    if (lowerer) this.splitStaticFieldBranches(lowerer);
    if (lowerer) this.groupStaticFieldBranchRuns(lowerer);
    if (lowerer) this.indexClassBranches(lowerer);
    if (lowerer) this.settleMethodsIntact(lowerer);
  }

  /** The families whose `%class.methodsIntact:<root>` body is written. */
  private readonly intactFamilies = new Set<string>();

  /** Writes the body of each `%class.methodsIntact:<root>` (class-callbacks.ts,
   * methodsUnreplaced) now that the family below `<root>` is complete: the
   * negation of a flag that every prototype data helper of the family sets
   * whenever it answers, so the test holds exactly while no prototype object
   * of the family has reached any code. A family with a member whose
   * prototype is not such a helper's (a function-local class, a generic
   * instantiation, a mixin, a class with a callable base) keeps the body that
   * answers false, and its calls read the property table as before. The
   * property table the test reads is part of every class of the family. */
  private settleMethodsIntact(lowerer: Lowerer): void {
    for (const fn of lowerer.liftedFns) {
      if (!fn.name.startsWith(METHODS_INTACT_PREFIX) || this.intactFamilies.has(fn.name)) continue;
      this.intactFamilies.add(fn.name);
      const root = lowerer.classes.get(fn.name.slice(METHODS_INTACT_PREFIX.length));
      if (!root) continue;
      this.ensurePropertyBag(root);
      const family: ClassInfo[] = [];
      const collect = (info: ClassInfo): void => {
        family.push(info);
        info.subclasses.forEach(collect);
      };
      collect(root);
      const helpers = family.flatMap((info) =>
        info.def.prototypeDataHelper === undefined
          ? []
          : [lowerer.liftedFnNamed(info.def.prototypeDataHelper)],
      );
      if (
        !family.every(methodsIntactMember) ||
        !helpers.every((helper) => helper?.body.at(-1)?.kind === "return")
      )
        continue;
      const loc = fn.loc;
      const created = `%g.%prototype.created.${root.def.name}`;
      lowerer.globalsList.push({
        id: created,
        name: `${root.def.jsName ?? root.def.name}.prototype.created`,
        type: BOOL,
        mutable: true,
      });
      for (const helper of helpers)
        helper!.body.splice(-1, 0, {
          kind: "assign",
          localId: created,
          value: { kind: "boolLit", value: true, type: BOOL, loc: helper!.loc },
          loc: helper!.loc,
        });
      fn.body = [
        {
          kind: "return",
          value: { kind: "unary", op: "!", operand: varRef(created, BOOL, loc), type: BOOL, loc },
          loc,
        },
      ];
    }
  }

  /** Long runs of static-field fence branches are split into chunk functions
   * called in order. One helper with a branch per (boxed class, held class,
   * field) leaves the native frame dominated by LLVM's spill slots for the
   * branches' operands — about 24 bytes per branch, tens of KiB for a large
   * class family — even though the branches themselves are small. A chunk of
   * at most CHUNK branches has a bounded frame, and the calls run one after
   * another rather than nested, so the helper's stack use no longer grows with
   * the program's class fields. The statements, their order, their tests and
   * their messages are unchanged; groupStaticFieldBranchRuns then regroups the
   * branches inside each chunk. */
  private splitStaticFieldBranches(lowerer: Lowerer): void {
    const CHUNK = 256;
    const seen = new Set<IrFunction>();
    for (const fn of [...this.generated, ...lowerer.liftedFns]) {
      if (seen.has(fn) || this.fenceBranches.size === 0) continue;
      seen.add(fn);
      let rebuilt: IrStmt[] | null = null;
      let i = 0;
      while (i < fn.body.length) {
        if (!this.fenceBranches.has(fn.body[i]!)) {
          rebuilt?.push(fn.body[i]!);
          i++;
          continue;
        }
        let end = i;
        while (end < fn.body.length && this.fenceBranches.has(fn.body[end]!)) end++;
        if (end - i <= CHUNK) {
          rebuilt?.push(...fn.body.slice(i, end));
          i = end;
          continue;
        }
        rebuilt ??= fn.body.slice(0, i);
        let start = i;
        for (; start + CHUNK <= end; start += CHUNK) {
          const statements = fn.body.slice(start, start + CHUNK);
          const loc = statements[0]!.loc;
          // The helper's own parameters, and every read-only local the
          // branches name: a descriptor or delete helper's branches name
          // `target` and `key`, but an Object.assign or defineProperties
          // guard's name the source and the value it writes as well; the
          // chunk must receive all of them.
          const params = this.fenceChunkParams(fn, statements);
          if (params === null) {
            rebuilt.push(...statements);
            continue;
          }
          const name = `%staticFieldFence.${this.staticFenceChunks++}`;
          const chunk: IrFunction = {
            name,
            params,
            returnType: VOID,
            locals: params.map((param) => ({
              id: param.localId,
              name: param.name,
              type: param.type,
              mutable: false,
            })),
            body: statements,
            loc,
          };
          lowerer.liftedFns.push(chunk);
          rebuilt.push({
            kind: "exprStmt",
            expr: {
              kind: "call",
              callee: name,
              args: params.map((param) => varRef(param.localId, param.type, loc)),
              type: VOID,
              loc,
            },
            loc,
          });
        }
        rebuilt.push(...fn.body.slice(start, end));
        i = end;
      }
      if (rebuilt !== null) fn.body = rebuilt;
    }
  }

  /** The parameters a fence chunk needs for `statements`: the helper's own
   * parameters and the read-only locals the branches read, or null when the
   * statements write one of those locals, break out of the helper, or return
   * early — cases the chunk cannot carry. */
  private fenceChunkParams(fn: IrFunction, statements: readonly IrStmt[]): IrParam[] | null {
    const used = new Set<string>();
    const declared = new Set<string>();
    const written = new Set<string>();
    let transfers = false;
    everyStmtList([...statements], {
      expr: (expression) => {
        if (expression.kind === "varRef") used.add(expression.localId);
        else if (expression.kind === "incDec" || expression.kind === "assignExpr") {
          used.add(expression.localId);
          written.add(expression.localId);
        } else if (expression.kind === "closure")
          for (const captured of expression.captures) used.add(captured);
        return true;
      },
      stmt: (statement) => {
        switch (statement.kind) {
          case "varDecl":
          case "forOf":
            declared.add(statement.localId);
            break;
          case "assign":
            written.add(statement.localId);
            break;
          case "rethrow":
            used.add(statement.localId);
            break;
          case "break":
          case "continue":
          case "return":
            transfers = true;
            break;
        }
        return true;
      },
    });
    if (transfers) return null;
    const params = new Map(fn.params.map((param) => [param.localId, param]));
    const localById = new Map(fn.locals.map((local) => [local.id, local]));
    const extras: IrParam[] = [];
    for (const id of used) {
      if (params.has(id) || declared.has(id)) continue;
      const local = localById.get(id);
      // An id this function does not declare is a global (the static-table
      // ready flag and the field globals the branches read), which every
      // function names the same way.
      if (local === undefined) continue;
      if (local.mutable || local.boxed === true || written.has(id)) return null;
      extras.push({ localId: local.id, name: local.name, type: local.type });
    }
    return [...fn.params, ...extras];
  }

  /** The chunk functions splitStaticFieldBranches has made. */
  private staticFenceChunks = 0;

  /** Regroups the static-field branches of each generated helper by the
   * class value they test (groupStaticFieldBranches). */
  private groupStaticFieldBranchRuns(lowerer: Lowerer): void {
    const seen = new Set<IrFunction>();
    for (const fn of [...this.generated, ...lowerer.liftedFns]) {
      if (seen.has(fn)) continue;
      seen.add(fn);
      const body = groupStaticFieldBranches(
        fn.body,
        this.staticFieldBranches,
        () => `%staticFieldClass.${this.staticTableTemps++}`,
        (id, type) => fn.locals.push({ id, name: id, type, mutable: false }),
      );
      if (body !== fn.body) fn.body = body;
    }
    this.staticFieldBranches.clear();
  }

  /** Each generated class table tests its classes in order, one exact type
   * key test per class, so a receiver costs time linear in the program's
   * class count. Replace each run of such branches with a switch on the
   * length and last four bytes of the receiver's key: the branches
   * themselves stay, each still guarded by its key test, and the switch
   * selects the class the receiver is. Runs whose branches continue instead
   * of leaving the helper, or that hold fewer than sixty-four distinct classes,
   * keep the chain. */
  private indexClassBranches(lowerer: Lowerer): void {
    const seen = new Set<IrFunction>();
    for (const fn of [...this.generated, ...lowerer.liftedFns]) {
      if (seen.has(fn)) continue;
      seen.add(fn);
      // Every class table's runs of capsule branches select their class from
      // a table (caseBranchRuns); the runs it leaves keep the indexing below.
      fn.body = caseBranchRuns(fn.body);
      fn.body = indexBranchRuns(fn.body);
    }
  }

  /** Each tracked class's bag initializer over a typed receiver (`this`),
   * for the per-class field-creation helpers (trackClassFieldCreation),
   * which create an instance's bag without the class-table dispatch. */
  private recordBagInitializers(lowerer: Lowerer): void {
    for (const [className, initializers] of this.bagInitializers) {
      const init = initializers[0];
      if (!init || !lowerer.classes.get(className)?.def.tracksOwnFields) continue;
      const self = varRef("this", { kind: "object", className }, init.loc);
      const value = withTypedReceiver(structuredClone(init.value), self);
      if (mentionsLocal(value, "p.0")) continue;
      // The class-table branches can give the class's instances different
      // bags (a base class's own prototype for its instances, the
      // instance's class prototype for subclass instances); only a class
      // whose branches all agree has one initializer for every instance.
      const shape = withoutLocations(value);
      if (
        initializers.some(
          (other) =>
            withoutLocations(withTypedReceiver(structuredClone(other.value), self)) !== shape,
        )
      )
        continue;
      // Lowerer stand-ins in unit tests may not carry the table.
      lowerer.classBagInitializers?.set(className, value);
    }
  }

  /** Fast exits for the generated class tables: every class branch of
   * the property-bag, normalization and static-bag helpers tests the
   * value's capsule key (or class key), so a value of another kind (a
   * plain object, the common case in untyped code) skips straight to the
   * table's fallthrough instead of testing every class in the program. */
  private guardClassTables(lowerer: Lowerer): void {
    const names = new Set([
      "%dyn.class.properties",
      READ_PROPERTIES,
      READ_PROPERTIES_OR_EMPTY,
      "%dyn.class.normalize",
      "%dyn.class.staticProperties",
    ]);
    for (const fn of lowerer.liftedFns) {
      if (!names.has(fn.name) || fn.body.length < 2) continue;
      const param = fn.params[0]?.localId;
      if (param === undefined) continue;
      const last = fn.body[fn.body.length - 1]!;
      if (last.kind !== "return" || last.value === null || !returnsParam(last.value, param))
        continue;
      let test: "classCapsule" | "funcKind" | null = null;
      let ok = true;
      for (const stmt of fn.body.slice(0, -1)) {
        if (
          stmt.kind === "assign" &&
          stmt.localId === param &&
          stmt.value.kind === "call" &&
          stmt.value.callee === "%dyn.class.normalize"
        )
          continue;
        const kind =
          stmt.kind === "if" && stmt.else_ === null ? branchKind(stmt.cond, param) : null;
        if (kind === null || (test !== null && kind !== test)) {
          ok = false;
          break;
        }
        test = kind;
      }
      if (!ok || test === null) continue;
      const first = fn.body[0]!;
      if (first.kind === "if" && first.cond.kind === "dynTest" && first.cond.test === test)
        continue;
      const loc = fn.loc;
      fn.body.unshift({
        kind: "if",
        cond: {
          kind: "dynTest",
          test,
          negated: true,
          value: varRef(param, DYN, loc),
          type: BOOL,
          loc,
        },
        then: [structuredClone(last)],
        else_: null,
        loc,
      });
    }
  }

  /** Fast exits for the generated property helpers: when every class
   * branch tests a capsule key or a class key and the fallthrough is still
   * the bag access the helper was created with, a value of another kind
   * (a plain object, array or primitive) normalizes to itself, has itself
   * as its bag, and so gets the plain access directly, without the
   * normalization, bag and static-bag calls. */
  private guardPropertyHelpers(lowerer: Lowerer): void {
    // Every class table the fallthrough or normalization calls must answer
    // a plain value with the value itself: its kind exit is in place.
    const exits = (name: string): boolean => {
      const helper = lowerer.liftedFnNamed(name);
      const first = helper?.body[0];
      const param = helper?.params[0]?.localId;
      return (
        param !== undefined &&
        first?.kind === "if" &&
        first.cond.kind === "dynTest" &&
        first.cond.negated === true &&
        first.then.length === 1 &&
        first.then[0]!.kind === "return" &&
        first.then[0]!.value !== null &&
        returnsParam(first.then[0]!.value, param)
      );
    };
    const tables = new Set([
      "%dyn.class.properties",
      READ_PROPERTIES,
      READ_PROPERTIES_OR_EMPTY,
      "%dyn.class.normalize",
      "%dyn.class.staticProperties",
    ]);
    const callsOnlyGuardedTables = (statements: IrStmt[]): boolean =>
      everyStmtList(statements, {
        stmt: () => true,
        expr: (expression) =>
          expression.kind !== "call" || (tables.has(expression.callee) && exits(expression.callee)),
      });
    for (const dispatch of this.properties.values()) {
      const plain = dispatch.plain;
      if (!plain) continue;
      const fn = dispatch.fn;
      const param = fn.params[0]?.localId;
      if (param === undefined) continue;
      const head = fn.body.length - plain.tail.length;
      if (head < 0 || plain.tail.some((stmt, i) => fn.body[head + i] !== stmt)) continue;
      let ok = true;
      for (const stmt of fn.body.slice(0, head)) {
        if (
          stmt.kind === "assign" &&
          stmt.localId === param &&
          stmt.value.kind === "call" &&
          stmt.value.callee === "%dyn.class.normalize"
        )
          continue;
        if (stmt.kind === "if" && stmt.else_ === null && branchKind(stmt.cond, param) !== null)
          continue;
        ok = false;
        break;
      }
      // Class branches never run for a plain value; the rest always does.
      if (!ok || !callsOnlyGuardedTables(fn.body.filter((stmt) => stmt.kind !== "if"))) continue;
      const loc = fn.loc;
      const not = (test: "classCapsule" | "funcKind"): IrExpr => ({
        kind: "dynTest",
        test,
        negated: true,
        value: varRef(param, DYN, loc),
        type: BOOL,
        loc,
      });
      fn.body.unshift({
        kind: "if",
        cond: not("classCapsule"),
        then: [{ kind: "if", cond: not("funcKind"), then: plain.access, else_: null, loc }],
        else_: null,
        loc,
      });
      delete dispatch.plain;
    }
  }

  private normalizedDispatches(): IrFunction[] {
    return [
      ...(this.propertyBag ? [this.propertyBag] : []),
      ...[...this.properties.values()].map((dispatch) => dispatch.fn),
      ...[...this.computed.values()].map((dispatch) => dispatch.fn),
      ...[...this.dispatches.values()].flatMap((dispatch) => [dispatch.fn, dispatch.callback]),
      ...this.protocols,
      // A capsule keeps its static class while its object may be a subclass
      // instance, whose prototype is the subclass's.
      ...(this.prototypeHelper && this.prototypeOfInstances ? [this.prototypeHelper] : []),
    ];
  }

  private constructorPropertyBag(lowerer: Lowerer, loc: SrcLoc): IrFunction {
    if (!this.staticPropertyBag) {
      this.staticPropertyBag = {
        name: "%dyn.class.staticProperties",
        params: [{ localId: "value", name: "value", type: DYN }],
        returnType: DYN,
        locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
        body: [{ kind: "return", value: varRef("value", DYN, loc), loc }],
        loc,
      };
      lowerer.liftedFns.push(this.staticPropertyBag);
      this.generated.add(this.staticPropertyBag);
    }
    return this.staticPropertyBag;
  }

  /** A base capsule and a derived capsule refer to the same native object.
   * Select its actual layout once, so each member table needs one branch
   * per class rather than one per possible base/derived capsule pair. */
  private normalizeDispatches(lowerer: Lowerer): boolean {
    const entries: { capsule: ClassInfo; children: ClassInfo[] }[] = [];
    for (const name of this.boxed) {
      const capsule = lowerer.classes.get(name);
      if (!capsule || capsule.builtinEmitter || capsule.builtinStream || capsule.builtinError)
        continue;
      const children: ClassInfo[] = [];
      const visit = (info: ClassInfo): void => {
        for (const child of info.subclasses) {
          if (lowerer.classCanBeConstructed(child)) children.push(child);
          visit(child);
        }
      };
      visit(capsule);
      if (children.length) entries.push({ capsule, children: children.reverse() });
    }
    if (!entries.length && !this.normalization) return false;
    const key = JSON.stringify(
      entries.map(({ capsule, children }) => [
        capsule.def.name,
        children.map((child) => child.def.name),
      ]),
    );
    let changed = key !== this.normalizationKey;
    if (!this.normalization) {
      const loc = this.propertyBag!.loc;
      this.normalization = {
        name: "%dyn.class.normalize",
        params: [{ localId: "value", name: "value", type: DYN }],
        returnType: DYN,
        locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
        body: [],
        loc,
      };
      lowerer.liftedFns.push(this.normalization);
      this.generated.add(this.normalization);
      changed = true;
    }
    if (changed) {
      this.normalizationKey = key;
      const loc = this.normalization.loc;
      const value = varRef("value", DYN, loc);
      // The checked receiver is unboxed once per capsule branch, not once
      // per subclass test.
      this.normalization.locals = this.normalization.locals.filter(
        (local) => !local.id.startsWith("%normalized."),
      );
      this.normalization.body = entries.map(({ capsule, children }, index): IrStmt => {
        const type: IrType = { kind: "object", className: capsule.def.name };
        const id = `%normalized.${index}`;
        this.normalization!.locals.push({ id, name: id, type, mutable: false });
        const receiver: IrExpr = varRef(id, type, loc);
        const branch: IrStmt = {
          kind: "if",
          cond: {
            kind: "libCall",
            fn: "dyn.typedRefIs",
            args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
            type: BOOL,
            loc,
          },
          then: children.map((child): IrStmt => ({
            kind: "if",
            cond: {
              kind: "instanceOf",
              value: receiver,
              className: child.def.name,
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "return",
                value: {
                  kind: "dynFrom",
                  value: {
                    kind: "downcast",
                    value: receiver,
                    type: { kind: "object", className: child.def.name },
                    loc,
                  },
                  type: DYN,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          })),
          else_: null,
          loc,
        };
        // The capsule test stays the branch condition; its body unboxes.
        if (branch.kind === "if")
          branch.then.unshift({
            kind: "varDecl",
            localId: id,
            init: { kind: "dynCheck", value, type, loc },
            loc,
          });
        return branch;
      });
      this.normalization.body.push({ kind: "return", value, loc });
    }
    for (const fn of this.normalizedDispatches()) {
      // The prototype helper keeps the name it gives its value where
      // nothing selects a class.
      const id = fn === this.prototypeHelper ? "value" : "p.0";
      fn.locals.find((local) => local.id === id)!.mutable = true;
      fn.body.unshift({
        kind: "assign",
        localId: id,
        value: {
          kind: "call",
          callee: this.normalization.name,
          args: [varRef(id, DYN, fn.loc)],
          type: DYN,
          loc: fn.loc,
        },
        loc: fn.loc,
      });
    }
    return changed;
  }

  /** The hidden bag is part of the native object layout, so every capsule
   * shares it and normal class tracing/disposal owns its values. Insert it
   * at the same prefix offset throughout a hierarchy, including classes
   * collected before this untyped crossing was discovered. */
  private ensurePropertyBag(info: ClassInfo): void {
    if (info.fields.has(PROPERTY_BAG)) return;
    let root = info;
    while (root.base && !root.base.def.runtime) root = root.base;
    const index = root.def.fields.length;
    const add = (current: ClassInfo): void => {
      if (!current.fields.has(PROPERTY_BAG)) {
        current.fields.set(PROPERTY_BAG, DYN);
        current.def.fields.splice(index, 0, { name: PROPERTY_BAG, type: DYN });
      }
      current.subclasses.forEach(add);
    };
    add(root);
  }

  /** Whether the dynamic value a computed-access helper is handed can be a
   * compiled class instance. An object, which is a class instance, and an
   * untyped value that may hold one need the helper's per-class branches.
   * A record, array, bytes, string or other builtin value cannot be one: its
   * members live in its property bag, which the helper's checked-dynamic
   * fallthrough reads. A helper shared by such a site and a class site keeps
   * its branches; one whose every site hands it a record or array answers
   * from the fallthrough alone, so class state (Immutable fields included)
   * stays out of reach of dynamic code at those sites. */
  private receiverCanBeInstance(lowerer: Lowerer, receiver: IrExpr): boolean {
    let value = receiver;
    // A record made dynamic is still a record: the conversions that keep a
    // value's identity while changing its static type do not change what it
    // is. (dynCheck keeps its own type: a class instance fails a check to a
    // record or array, so the checked type tells the whole story.)
    for (let steps = 0; steps < 32; steps++) {
      if (value.kind === "dynFrom") value = value.value;
      else if (value.kind === "seqExpr") value = value.result;
      else break;
    }
    const seen = new Set<string>();
    const holdsInstance = (type: IrType): boolean => {
      switch (type.kind) {
        case "object":
        case "dyn":
        case "jsval":
          return true;
        case "union": {
          if (seen.has(type.unionId)) return false;
          seen.add(type.unionId);
          return (lowerer.unions.get(type.unionId)?.arms ?? []).some(holdsInstance);
        }
        default:
          return false;
      }
    };
    return holdsInstance(value.type);
  }

  /** Records the classes an open consumer's arguments can carry. A class is
   * needed when an argument's static type can hold an instance of it (or of
   * one of its subclasses, which share the view), directly or inside a
   * record, array, union, or own field: an open consumer inspects nested
   * values too. A dynamic or untyped argument keeps every table. */
  private noteViewReadDemand(lowerer: Lowerer, type: IrType): void {
    if (this.viewReadAll) return;
    const key = typeKey(type);
    if (this.viewReadTypesSeen.has(key)) return;
    this.viewReadTypesSeen.add(key);
    switch (type.kind) {
      case "dyn":
      case "jsval":
        this.viewReadAll = true;
        return;
      case "object": {
        this.addViewReadClass(lowerer, type.className);
        const info = lowerer.classes.get(type.className);
        if (info !== undefined) {
          this.noteViewReadFields(lowerer, info);
          // An accessor a consumer reads returns another value the same
          // consumer inspects: follow the getter return types too (a
          // property-list replacer recurses into what a getter answers).
          this.noteGetterReturns(info, (ret) => this.noteViewReadDemand(lowerer, ret));
        }
        for (const name of this.viewReadDescendantNames(lowerer, type.className)) {
          const sub = lowerer.classes.get(name);
          if (sub !== undefined) {
            this.noteViewReadFields(lowerer, sub);
            this.noteGetterReturns(sub, (ret) => this.noteViewReadDemand(lowerer, ret));
          }
        }
        return;
      }
      case "array":
        // A dynamic alias can store any value into a native array whose
        // element type cannot hold it (SCR_ARR_FOREIGN); a consumer that
        // Gets named keys reads the stored value's getters, and one that
        // serializes it reads its `toJSON`. The alias reaches the array
        // with any class instance, so every materialized class keeps its
        // accessors and its hook.
        if (lowerer.elementsMayHoldForeign(type.elem)) {
          this.viewReadAll = true;
          this.toJsonAll = true;
          return;
        }
        this.noteViewReadDemand(lowerer, type.elem);
        return;
      case "record": {
        const shape = lowerer.shapes.get(type.shapeId);
        for (const field of shape?.fields ?? []) this.noteViewReadDemand(lowerer, field.type);
        if (shape?.indexValue) this.noteViewReadDemand(lowerer, shape.indexValue);
        return;
      }
      case "union":
        for (const arm of lowerer.unions.get(type.unionId)?.arms ?? [])
          this.noteViewReadDemand(lowerer, arm);
        return;
      case "promise":
        this.noteViewReadDemand(lowerer, type.inner);
        return;
      case "func":
        // A getter (a `toJSON` hook among them) answers a function the
        // consumer calls; the value it serializes or inspects is its
        // return type.
        this.noteViewReadDemand(lowerer, type.ret);
        return;
      default:
        return;
    }
  }

  /** The classes a no-replacer JSON.stringify can carry, through the same
   * containers as the view-read walk: only `toJSON` is observed. */
  /** Drops what the demand walks cached once lowering has added a class.
   * The visited-type sets would skip a base type whose new specialization
   * exists now, and the reverse subclass links were built from a smaller set:
   * both are rebuilt so the new class inherits the demand its base has. */
  private revalidateDemand(lowerer: Lowerer): void {
    const classes = lowerer.classes.size;
    if (classes === this.demandClasses) return;
    this.demandClasses = classes;
    this.viewReadTypesSeen.clear();
    this.reflectTypesSeen.clear();
    this.toJsonTypesSeen.clear();
    this.viewReadChildren = null;
    this.viewReadDescendants.clear();
  }

  private noteToJsonDemand(lowerer: Lowerer, type: IrType): void {
    if (this.toJsonAll) return;
    const key = typeKey(type);
    if (this.toJsonTypesSeen.has(key)) return;
    this.toJsonTypesSeen.add(key);
    switch (type.kind) {
      case "dyn":
      case "jsval":
        this.toJsonAll = true;
        return;
      case "object": {
        this.toJsonClasses.add(type.className);
        for (const name of this.viewReadDescendantNames(lowerer, type.className))
          this.toJsonClasses.add(name);
        const info = lowerer.classes.get(type.className);
        if (info !== undefined) {
          for (const field of info.fields.values()) this.noteToJsonDemand(lowerer, field);
          // A getter's answer is serialized next: its classes need their
          // own toJSON hook too.
          this.noteGetterReturns(info, (ret) => this.noteToJsonDemand(lowerer, ret));
        }
        for (const name of this.viewReadDescendantNames(lowerer, type.className)) {
          const sub = lowerer.classes.get(name);
          if (sub !== undefined) {
            for (const field of sub.fields.values()) this.noteToJsonDemand(lowerer, field);
            this.noteGetterReturns(sub, (ret) => this.noteToJsonDemand(lowerer, ret));
          }
        }
        return;
      }
      case "array":
        // A dynamic alias can store any value into a native array whose
        // element type cannot hold it (SCR_ARR_FOREIGN); serializing that
        // array serializes the stored value, whose own `toJSON` the
        // serializer reads. The alias reaches the array with any class
        // instance, so every materialized class keeps its hook.
        if (lowerer.elementsMayHoldForeign(type.elem)) {
          this.toJsonAll = true;
          return;
        }
        this.noteToJsonDemand(lowerer, type.elem);
        return;
      case "record": {
        const shape = lowerer.shapes.get(type.shapeId);
        for (const field of shape?.fields ?? []) this.noteToJsonDemand(lowerer, field.type);
        if (shape?.indexValue) this.noteToJsonDemand(lowerer, shape.indexValue);
        return;
      }
      case "union":
        for (const arm of lowerer.unions.get(type.unionId)?.arms ?? [])
          this.noteToJsonDemand(lowerer, arm);
        return;
      case "promise":
        this.noteToJsonDemand(lowerer, type.inner);
        return;
      case "func":
        // A toJSON hook is a function the runtime calls; the value it
        // serializes is its return type.
        this.noteToJsonDemand(lowerer, type.ret);
        return;
      default:
        return;
    }
  }

  /** The return type of every getter at or above `info`: a consumer that
   * reads the accessor inspects what it answers next. */
  private noteGetterReturns(info: ClassInfo, visit: (type: IrType) => void): void {
    for (let current: ClassInfo | null = info; current !== null; current = current.base) {
      for (const [name, signature] of current.methods) {
        if (name.startsWith("get:")) visit(signature.ret);
      }
    }
  }

  /** A class and every subclass share one view: the table is emitted per
   * class in `tagged(info)`, so a materializer typed with the base needs the
   * base's and each descendant's table. */
  private addViewReadClass(lowerer: Lowerer, className: string): void {
    this.viewReadClasses.add(className);
    for (const name of this.viewReadDescendantNames(lowerer, className))
      this.viewReadClasses.add(name);
  }

  private viewReadDescendantNames(lowerer: Lowerer, className: string): readonly string[] {
    const cached = this.viewReadDescendants.get(className);
    if (cached !== undefined) return cached;
    if (this.viewReadChildren === null) {
      this.viewReadChildren = new Map();
      for (const other of lowerer.classes.values()) {
        for (const parent of superclassNames(other)) {
          let list = this.viewReadChildren.get(parent);
          if (list === undefined) this.viewReadChildren.set(parent, (list = []));
          list.push(other.def.name);
        }
      }
    }
    const names = descendantClasses(this.viewReadChildren, className);
    this.viewReadDescendants.set(className, names);
    return names;
  }

  /** An instance's own and inherited field values are inside the view an
   * open consumer inspects, so a class held there needs its table too. */
  private noteViewReadFields(lowerer: Lowerer, info: ClassInfo): void {
    for (const type of info.fields.values()) this.noteViewReadDemand(lowerer, type);
  }

  /** Whether a boxed class needs a checked-view accessor table. */
  private viewAccessorsNeeded(className: string): boolean {
    return this.viewReadAll || this.viewReadClasses.has(className);
  }

  /** Records which classes a prototype-reflection call can ask for. Only a
   * class the program can reflect on needs `%prototype.data`; an untyped
   * argument keeps every class's. */
  private noteReflectDemand(lowerer: Lowerer, type: IrType): void {
    if (this.reflectAll) return;
    const key = typeKey(type);
    if (this.reflectTypesSeen.has(key)) return;
    this.reflectTypesSeen.add(key);
    switch (type.kind) {
      case "dyn":
      case "jsval":
        this.reflectAll = true;
        return;
      case "object":
        this.reflectClasses.add(type.className);
        for (const name of this.viewReadDescendantNames(lowerer, type.className))
          this.reflectClasses.add(name);
        return;
      case "union":
        for (const arm of lowerer.unions.get(type.unionId)?.arms ?? [])
          this.noteReflectDemand(lowerer, arm);
        return;
      default:
        return;
    }
  }

  private reflectClassNeeded(className: string): boolean {
    return this.reflectAll || this.reflectClasses.has(className);
  }

  /** The static type of a dispatch site's receiver, through the `dynFrom`
   * boundary the helper parameter sits behind. */
  private staticReceiverType(receiver: IrExpr): IrType {
    let value = receiver;
    for (let steps = 0; steps < 8; steps++) {
      if (value.kind === "dynFrom") value = value.value;
      else if (value.kind === "seqExpr") value = value.result;
      else break;
    }
    return value.type;
  }

  /** Records the static type of a property dispatch site's receiver. The
   * dispatch helper is shared by every site with the same name and write
   * mode, so one dynamic or untyped receiver keeps every class branch. */
  private noteDispatchReceiver(
    dispatch: Pick<PropertyDispatch, "receiverTypes" | "receiverOpen">,
    type: IrType,
  ): void {
    const value: IrType = type;
    // The receiver a dispatch helper takes is a DYN parameter; the site's
    // static type is the value the conversion wrapped.
    if (value.kind === "dyn" || value.kind === "jsval") {
      dispatch.receiverOpen = true;
      return;
    }
    dispatch.receiverTypes ??= new Map();
    dispatch.receiverTypes.set(typeKey(value), value);
  }

  /** Whether a dispatch helper's sites can receive an instance of
   * `className` (or a subclass of it). An unrecognized receiver keeps the
   * branch. */
  private dispatchReceivesClass(
    lowerer: Lowerer,
    dispatch: Pick<PropertyDispatch, "receiverTypes" | "receiverOpen">,
    className: string,
  ): boolean {
    if (dispatch.receiverOpen === true) return true;
    const types = dispatch.receiverTypes;
    if (types === undefined || types.size === 0) return true;
    const seen = new Set<string>();
    const holds = (type: IrType): boolean => {
      const key = typeKey(type);
      if (seen.has(key)) return false;
      seen.add(key);
      switch (type.kind) {
        case "object":
          return type.className === className || lowerer.isSubclassOf(className, type.className);
        // An Array (or other built-in) subclass instance keeps the built-in's
        // static type; the class branches answer its getters and methods.
        case "array":
        case "map":
        case "set":
        case "promise":
        case "bytes":
          return true;
        case "union":
          return (lowerer.unions.get(type.unionId)?.arms ?? []).some(holds);
        default:
          return false;
      }
    };
    for (const type of types.values()) if (holds(type)) return true;
    return false;
  }

  /** propertyReceivers results by mode, with the class graph they were
   * computed from: the boxed classes, the registered classes, the subclass
   * links and the constructed classes only grow, so equal counts and the
   * same capsules give the same plans. */
  private readonly receiverPlans = new Map<
    string,
    { revision: string; capsules: (ClassInfo | undefined)[]; plans: readonly PropertyReceiver[] }
  >();

  /** A capsule retains its static type, while its object may be a subclass.
   * Preorder insertion lets later branches test the most derived layout first. */
  private propertyReceivers(
    lowerer: Lowerer,
    streams = false,
    normalize = true,
    arrays = false,
  ): readonly PropertyReceiver[] {
    const mode = `${streams}:${normalize}:${arrays}`;
    const revision = `${this.boxed.size}:${this.boxedArrayElems.size}:${lowerer.classes.size}:${lowerer.subclassLinks}:${lowerer.constructedClassCount()}`;
    const cached = this.receiverPlans.get(mode);
    if (cached?.revision === revision) {
      let i = 0;
      let same = true;
      for (const name of this.boxed)
        if (lowerer.classes.get(name) !== cached.capsules[i++]) same = false;
      if (same) return cached.plans;
    }
    const capsules: (ClassInfo | undefined)[] = [];
    const plans: PropertyReceiver[] = [];
    const seen = new Set<string>();
    for (const name of this.boxed) {
      const capsule = lowerer.classes.get(name);
      capsules.push(capsule);
      if (
        !capsule ||
        ((capsule.builtinEmitter || capsule.builtinStream) && !streams) ||
        capsule.builtinError
      )
        continue;
      const canonical = normalize && !capsule.builtinStream && !capsule.builtinEmitter;
      const visit = (info: ClassInfo): void => {
        // A seen class was visited with its whole subtree, and a canonical
        // visit adds no plan for a seen class.
        if (canonical && seen.has(info.def.name)) return;
        if (info === capsule || lowerer.classCanBeConstructed(info)) {
          seen.add(info.def.name);
          plans.push({
            info,
            capsule: canonical ? info : capsule,
            key: canonical ? info.def.name : JSON.stringify([name, info.def.name]),
          });
        }
        for (const child of info.subclasses) visit(child);
      };
      visit(capsule);
    }
    if (arrays) plans.push(...this.arrayReceivers(lowerer));
    this.receiverPlans.set(mode, { revision, capsules, plans });
    return plans;
  }

  /** The classes declared `extends Array` whose instances can be dynamic
   * values: a constructed class over the elements of an array the program
   * makes a dynamic value. Such an instance reaches dynamic code as the
   * array itself (a live reference to it), so a member access there tests
   * the array's class and views it as the class object. Only one level of
   * Array subclass compiles, so each has no subclasses to test first. */
  private arrayReceivers(lowerer: Lowerer): PropertyReceiver[] {
    if (this.boxedArrayElems.size === 0) return [];
    const plans: PropertyReceiver[] = [];
    for (const info of lowerer.classes.values()) {
      const elem = info.extendsArray?.elem;
      if (elem === undefined || !this.boxedArrayElems.has(typeKey(elem))) continue;
      if (!lowerer.classCanBeConstructed(info)) continue;
      plans.push({ info, capsule: info, key: `array:${info.def.name}`, array: true });
    }
    return plans;
  }

  private propertyReceiver(
    plan: PropertyReceiver,
    loc: SrcLoc,
  ): { receiver: IrExpr; condition: IrExpr } {
    const value = varRef("p.0", DYN, loc);
    if (plan.array) {
      // The runtime names the class of a live array and of a snapshot that
      // records it; only the live array is an instance, with the class's
      // fields after its header, so the branch tests the array it converts
      // to as well.
      const array: IrExpr = {
        kind: "dynCheck",
        value,
        type: arrayOf(plan.info.extendsArray!.elem),
        loc,
      };
      const className = plan.info.def.name;
      return {
        receiver: arrayClassView(plan.info, array, loc),
        condition: {
          kind: "ternary",
          cond: {
            kind: "libCall",
            fn: "array.dynIsClass",
            args: [value, { kind: "strLit", value: className, type: STRING, loc }],
            type: BOOL,
            loc,
          },
          then: { kind: "instanceOf", value: array, className, type: BOOL, loc },
          else_: { kind: "boolLit", value: false, type: BOOL, loc },
          type: BOOL,
          loc,
        },
      };
    }
    const type: IrType = { kind: "object", className: plan.capsule.def.name };
    const checked: IrExpr = { kind: "dynCheck", value, type, loc };
    const matches: IrExpr = {
      kind: "libCall",
      fn: "dyn.typedRefIs",
      args: [value, { kind: "strLit", value: typeKey(type), type: STRING, loc }],
      type: BOOL,
      loc,
    };
    if (plan.info === plan.capsule) return { receiver: checked, condition: matches };
    return {
      receiver: {
        kind: "downcast",
        value: checked,
        type: { kind: "object", className: plan.info.def.name },
        loc,
      },
      condition: {
        kind: "ternary",
        cond: matches,
        then: {
          kind: "instanceOf",
          value: checked,
          className: plan.info.def.name,
          type: BOOL,
          loc,
        },
        else_: { kind: "boolLit", value: false, type: BOOL, loc },
        type: BOOL,
        loc,
      },
    };
  }

  private reflectPropertyBody(
    lowerer: Lowerer,
    dispatch: PropertyDispatch,
    info: ClassInfo,
    receiver: IrExpr,
  ): IrStmt[] {
    const { name, write } = dispatch;
    const loc = dispatch.fn.loc;
    const actualReceiver = varRef("p.reflectReceiver", DYN, loc);
    const instance = lowerer.coerceToExpected(receiver, DYN);
    const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
    const field = info.fields.get(name);
    const member = `${write ? "set" : "get"}:${name}`;
    const accessor = field ? null : findMethodOn(lowerer, info, member);
    const bag: IrExpr = {
      kind: "call",
      callee: this.propertyBag!.name,
      args: [instance],
      type: DYN,
      loc,
    };
    const fallback: IrExpr = {
      kind: "libCall",
      fn: write ? "dyn.reflectSet" : "dyn.reflectGet",
      args: [
        bag,
        lowerer.coerceToExpected(key, DYN),
        ...(write ? [varRef("p.1", DYN, loc)] : []),
        actualReceiver,
      ],
      type: write ? BOOL : DYN,
      loc,
    };
    if (accessor && info.decl) {
      // An accessor whose private names belong to one evaluation runs as
      // the instance's own evaluation's prototype accessor.
      const declarer = accessor.declarer;
      const prototype = perEvaluationPrivateNames(declarer)
        ? classPrototypeData(lowerer, declarer, loc, upcastTo(lowerer, receiver, declarer.def.name))
        : null;
      const method = prototype ? null : classMethodValue(lowerer, info.decl, info, member, loc);
      if (prototype || method) {
        const call: IrExpr = prototype
          ? {
              kind: "libCall",
              fn: write ? "dyn.reflectSet" : "dyn.reflectGet",
              args: [
                prototype,
                lowerer.coerceToExpected(key, DYN),
                ...(write ? [varRef("p.1", DYN, loc)] : []),
                actualReceiver,
              ],
              type: write ? BOOL : DYN,
              loc,
            }
          : {
              kind: "libCall",
              fn: "dyn.reflectApply",
              args: [
                lowerer.coerceToExpected(method!, DYN),
                actualReceiver,
                {
                  kind: "dynArrLit",
                  elems: write ? [varRef("p.1", DYN, loc)] : [],
                  type: DYN,
                  loc,
                },
              ],
              type: DYN,
              loc,
            };
        return [
          {
            kind: "if",
            cond: { kind: "libCall", fn: "dyn.hasOwn", args: [bag, key], type: BOOL, loc },
            then: [{ kind: "return", value: fallback, loc }],
            else_: null,
            loc,
          },
          ...(write
            ? ([
                { kind: "exprStmt", expr: call, loc },
                { kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
              ] as IrStmt[])
            : ([{ kind: "return", value: call, loc }] as IrStmt[])),
        ];
      }
    }
    if (write && !field) {
      if (findMethodOn(lowerer, info, `get:${name}`) && !accessor)
        return [{ kind: "return", value: { kind: "boolLit", value: false, type: BOOL, loc }, loc }];
      return [{ kind: "return", value: fallback, loc }];
    }
    const body = this.propertyBody(lowerer, dispatch, info, receiver);
    if (!write)
      return transformStmtList(body, {
        stmt: (statement) => statement,
        expr: (expression) =>
          expression.kind === "libCall" && expression.fn === "dyn.bagGet"
            ? {
                ...expression,
                fn: "dyn.reflectGet",
                args: [
                  expression.args[0]!,
                  lowerer.coerceToExpected(expression.args[1]!, DYN),
                  actualReceiver,
                ],
              }
            : expression,
      });
    return [
      {
        kind: "if",
        cond: {
          kind: "dynScalarEq",
          left: instance,
          right: actualReceiver,
          negated: true,
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "dyn.reflectDefine",
              args: [actualReceiver, lowerer.coerceToExpected(key, DYN), varRef("p.1", DYN, loc)],
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      },
      ...transformStmtList(body, {
        stmt: (statement) =>
          statement.kind === "return" && !statement.value
            ? { ...statement, value: { kind: "boolLit", value: true, type: BOOL, loc } }
            : statement,
        expr: (expression) => expression,
      }),
    ];
  }

  /** Whether the program can delete an error's own `stack`: it holds a
   * `delete` of a member named `stack` or of a key it computes, or names
   * `deleteProperty`. Every error is created with an own `stack`, which
   * shadows a `stack` accessor its class declares until it is deleted
   * (`delete this.stack` in the constructor exposes the accessor pair). The
   * instance keeps no mark of the deletion, so a class that declares the
   * accessor answers a read by name through it only in a program that can
   * delete, and with the instance's stack in every other program. Asked
   * only for such a class, and once. */
  private mayDeleteOwnStack(lowerer: Lowerer): boolean {
    if (this.deletesOwnStack !== undefined) return this.deletesOwnStack;
    let deletes = false;
    for (const sf of lowerer.program.getImplementationSourceFiles()) {
      if (deletes) break;
      if (sf.isDeclarationFile || !ts.sourceTextIncludes(sf, "delete")) continue;
      ts.walkPreorder(sf, (node) => {
        if (ts.isDeleteExpression(node)) {
          const target = withoutParenthesesTypeWrappers(node.expression);
          if (ts.isPropertyAccessExpression(target)) {
            if (target.name.text === "stack") deletes = true;
          } else if (ts.isElementAccessExpression(target)) {
            const key = withoutParenthesesTypeWrappers(target.argumentExpression);
            if (!ts.isStringLiteralLike(key) || key.text === "stack") deletes = true;
          }
        } else if (ts.isPropertyAccessExpression(node) && node.name.text === "deleteProperty") {
          deletes = true;
        }
        return undefined;
      });
    }
    this.deletesOwnStack = deletes;
    return deletes;
  }

  private propertyBody(
    lowerer: Lowerer,
    dispatch: PropertyDispatch,
    info: ClassInfo,
    receiver: IrExpr,
  ): IrStmt[] {
    const { name, write } = dispatch;
    const loc = dispatch.fn.loc;
    // The inherited EventTarget/Event members of a subclass instance, and
    // the inherited Date methods of an instance of a class declared
    // `extends Date`: the runtime's capsule view answers the accessors and
    // method values.
    if (eventTargetInheritedMember(info, name) || dateInheritedMember(lowerer, info, name)) {
      const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
      if (!write)
        return [
          {
            kind: "return",
            value: {
              kind: "dynKeyGet",
              value: lowerer.coerceToExpected(receiver, DYN),
              key,
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      if (name !== "returnValue" && name !== "cancelBubble")
        return [
          {
            kind: "runtimeFence",
            code: "SC2020",
            message: `writing the inherited member '${name}' through an untyped value is not supported`,
            loc,
          },
        ];
      return [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "event.set",
            args: [receiver, key, varRef("p.1", DYN, loc)],
            type: VOID,
            loc,
          },
          loc,
        },
        { kind: "return", value: null, loc },
      ];
    }
    // fs.ReadStream / fs.WriteStream's members (undefined on other
    // streams, as in Node).
    if (
      info.builtinStream !== undefined &&
      !write &&
      (name === "bytesRead" || name === "bytesWritten" || name === "pending" || name === "path")
    ) {
      return [
        {
          kind: "return",
          value: {
            kind: "libCall",
            fn: "fs.fsStreamPropDyn",
            args: [receiver, { kind: "strLit", value: name, type: STRING, loc }],
            type: DYN,
            loc,
          },
          loc,
        },
      ];
    }
    if (info.builtinStream !== undefined && streamProperty(name)) {
      if (write)
        return [
          {
            kind: "runtimeFence",
            code: "SC2020",
            message: `writing stream property '${name}' through an untyped value is not supported`,
            loc,
          },
        ];
      const getter = STREAM_STATE_GETTERS.get(name);
      // The runtime answers by the stream's class: undefined where Node's
      // prototype does not define the getter.
      if (getter !== undefined)
        return [
          {
            kind: "return",
            value: {
              kind: "libCall",
              fn: "stream.stateDyn",
              args: [receiver, numLit(getter, loc)],
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      return [
        {
          kind: "return",
          value: lowerer.coerceToExpected(
            {
              kind: "libCall",
              fn: "stream.prop",
              args: [receiver, { kind: "strLit", value: name, type: STRING, loc }],
              type: STREAM_BOOL_PROPERTIES.has(name) ? BOOL : F64,
              loc,
            },
            DYN,
          ),
          loc,
        },
      ];
    }
    // An Error's own `stack`: a string is the native error's stack, which
    // typed reads share; any other value is kept with the instance's own
    // properties, which a read checks first. A `stack` accessor a class in
    // the chain declares is a prototype member the instance's own `stack`
    // shadows, so it answers only in a program that can delete the own one
    // (the accessor code below).
    if (
      name === "stack" &&
      !info.fields.has(name) &&
      lowerer.isSubclassOf(info.def.name, "%Error") &&
      ((!findMethodOn(lowerer, info, "get:stack") && !findMethodOn(lowerer, info, "set:stack")) ||
        !this.mayDeleteOwnStack(lowerer))
    ) {
      const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
      const error = lowerer.upcastTo(receiver, "%Error");
      if (write) {
        const helper = classPropertiesHelper(lowerer, loc);
        this.generated.add(helper);
        const store: IrStmt = {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.keySet",
            args: [
              {
                kind: "call",
                callee: helper.name,
                args: [lowerer.coerceToExpected(receiver, DYN)],
                type: DYN,
                loc,
              },
              key,
              varRef("p.1", DYN, loc),
            ],
            type: VOID,
            loc,
          },
          loc,
        };
        return [
          {
            kind: "if",
            cond: {
              kind: "dynTest",
              test: "string",
              value: varRef("p.1", DYN, loc),
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "error.setStack",
                  args: [error, lowerer.coerceToExpected(varRef("p.1", DYN, loc), STRING)],
                  type: VOID,
                  loc,
                },
                loc,
              },
              {
                kind: "if",
                cond: this.readBagHas(
                  lowerer,
                  "dyn.hasKey",
                  this.branchPropertyBag(lowerer, info, receiver, false, loc),
                  key,
                  loc,
                ),
                then: [store],
                else_: null,
                loc,
              },
            ],
            else_: [store],
            loc,
          },
          { kind: "return", value: null, loc },
        ];
      }
      const bag = this.branchPropertyBag(lowerer, info, receiver, false, loc);
      return [
        {
          kind: "return",
          value: {
            kind: "ternary",
            cond: this.readBagHas(lowerer, "dyn.hasKey", bag, key, loc),
            then: {
              kind: "libCall",
              fn: "dyn.bagGet",
              args: [bag, key, lowerer.coerceToExpected(receiver, DYN)],
              type: DYN,
              loc,
            },
            else_: lowerer.coerceToExpected(
              { kind: "libCall", fn: "error.stack", args: [error], type: STRING, loc },
              DYN,
            ),
            type: DYN,
            loc,
          },
          loc,
        },
      ];
    }
    // An Error's own `cause`: the constructor's `{ cause }` option is kept
    // by the native error, where typed reads find it; a value the program
    // wrote by name is kept with the instance's own properties, which a
    // read checks first. A write keeps the bag, and a class that declares
    // `cause` answers with its field.
    if (
      name === "cause" &&
      !write &&
      !info.fields.has(name) &&
      lowerer.isSubclassOf(info.def.name, "%Error")
    ) {
      const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
      const bag = this.branchPropertyBag(lowerer, info, receiver, false, loc);
      return [
        {
          kind: "return",
          value: {
            kind: "ternary",
            cond: this.readBagHas(lowerer, "dyn.hasKey", bag, key, loc),
            then: {
              kind: "libCall",
              fn: "dyn.bagGet",
              args: [bag, key, lowerer.coerceToExpected(receiver, DYN)],
              type: DYN,
              loc,
            },
            else_: {
              kind: "libCall",
              fn: "error.cause",
              args: [lowerer.upcastTo(receiver, "%Error")],
              type: DYN,
              loc,
            },
            type: DYN,
            loc,
          },
          loc,
        },
      ];
    }
    if ((name === "message" || name === "name") && lowerer.isSubclassOf(info.def.name, "%Error"))
      return write
        ? [
            errorPropertyWrite(
              lowerer,
              receiver,
              lowerer.coerceToExpected(varRef("p.1", DYN, loc), STRING),
              name,
            ),
            { kind: "return", value: null, loc },
          ]
        : [
            {
              kind: "return",
              value: lowerer.coerceToExpected(errorPropertyRead(lowerer, receiver, name), DYN),
              loc,
            },
          ];
    const field = info.fields.get(name);
    const member = `${write ? "set" : "get"}:${name}`;
    const accessor = field ? null : findMethodOn(lowerer, info, member);
    const fence = (): IrStmt[] => [
      {
        kind: "runtimeFence",
        code: "SC2020",
        message: `${write ? "writing" : "reading"} '${name}' on this native class through an untyped value is not supported yet`,
        loc,
      },
    ];
    const getRecord = (id: string) => lowerer.shapes.get(id);
    const getUnion = (id: string) => lowerer.unions.get(id);
    if (!write) {
      if (
        name === "constructor" &&
        !field &&
        !accessor &&
        info.decl &&
        !info.generic &&
        !info.localClass &&
        !info.classDecorators
      ) {
        this.constructors.set(info.def.name, info);
        const bag = this.branchPropertyBag(lowerer, info, receiver, false, loc);
        const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
        // `constructor` is an own property of every class prototype, so an
        // ancestor's prototype answers for an instance of this class only
        // after the program deletes the class's own: the instance's own
        // property answers, then the class's prototype (inheritedConstructor).
        const answered = this.readBagHasOwn(lowerer, bag, key, loc);
        return [
          {
            kind: "return",
            value: {
              kind: "ternary",
              cond: answered,
              then: {
                kind: "libCall",
                fn: "dyn.bagGet",
                args: [bag, key, lowerer.coerceToExpected(receiver, DYN)],
                type: DYN,
                loc,
              },
              else_: this.inheritedConstructor(
                lowerer,
                info,
                key,
                lowerer.coerceToExpected(receiver, DYN),
                loc,
              ),
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      }
      if (name === "toString" && findMethodOn(lowerer, info, name)?.declarer.builtinError) {
        return [{ kind: "return", value: errorToStringMethod(lowerer, receiver), loc }];
      }
      if (!field && !accessor && info.decl) {
        const declared = findMethodOn(lowerer, info, name);
        // An abstract declaration emits no prototype function, so it has no
        // value of its own: an instance of a class below reads that class's
        // implementation (the nearest arm answers), and an instance with no
        // implementation below reads the nearest concrete declaration above
        // (or undefined when no class declares one), as JavaScript's
        // prototype chain does.
        const abstractHere = declared?.sig.abstract === true;
        // Untyped dispatch considers native classes that may never reach
        // this lookup. Libraries cannot expose fibers or promises through
        // those speculative branches. Direct typed references still reach
        // the ordinary graph-wide async_free diagnostic.
        if (this.asyncFree && (declared?.sig.gen || declared?.sig.async)) {
          return [
            {
              kind: "runtimeFence",
              code: "SC4005",
              message: `reading async or generator method '${name}' through an untyped library lookup is not supported`,
              loc,
            },
          ];
        }
        const generic = findGenericMethodOn(lowerer, info, name);
        // A computed lookup has branches for every visible name. Generic
        // methods need a concrete specialization before they can escape;
        // refuse only if this runtime branch is selected.
        if (
          generic &&
          (!generic.info.implicitParams ||
            !generic.declarer.decl ||
            lowerer.overrideBelow(info, name) ||
            genericOverrideBelow(info, name))
        )
          return fence();
        // An abstract declaration's slot holds no implementation: the value
        // of a receiver whose class declares it that way is whatever the
        // prototype chain answers above, walked past the abstract
        // re-declarations that emit no member (null when none answers).
        const method = abstractHere
          ? this.inheritedMethodValue(lowerer, info.decl, info, name, loc)
          : classMethodValue(lowerer, info.decl, info, name, loc);
        if (abstractHere || (method && canConvertToDyn(method.type, getRecord, getUnion))) {
          // A capsule may have the base ABI even when its native object is
          // a subclass (for example an inherited iterator returning this).
          // Select the method declaration at extraction, before detaching it.
          const overrides = [...lowerer.classes.values()].filter(
            (candidate) =>
              candidate !== info &&
              lowerer.classCanBeConstructed(candidate) &&
              lowerer.isSubclassOf(candidate.def.name, info.def.name) &&
              (candidate.methods.has(name) || candidate.genericMethods?.has(name)) &&
              // An abstract re-declaration adds no prototype member: an
              // instance of that class reads the arm below it, or the
              // fallback above, exactly as this branch would.
              findMethodOn(lowerer, candidate, name)?.sig.abstract !== true,
          );
          overrides.sort((a, b) =>
            lowerer.isSubclassOf(a.def.name, b.def.name)
              ? -1
              : lowerer.isSubclassOf(b.def.name, a.def.name)
                ? 1
                : 0,
          );
          const body: IrStmt[] = [];
          const symbol = symbolMemberKey(lowerer, info, name, loc);
          // An Array subclass instance keeps its named properties in the
          // array's own table, which the instance answers as its bag: an own
          // property written under a method's name shadows the method. It
          // keeps no other prototype data behind the array, so when no own
          // property answers, the method is the class's. Other classes read
          // their bag through the prototype chain, where an inherited member
          // may answer too.
          const ownName = isClassOwnEnumerableFieldName(name) && !name.startsWith("sym:");
          if (info.extendsArray !== undefined ? ownName : symbol || ownName) {
            const prototypeMethod =
              info.extendsArray === undefined &&
              observedPrototypeMethod(lowerer, info, name, loc, receiver);
            // Selecting the method must not give the object own storage. A
            // string key is looked up through the chain (dyn.hasKey, then a
            // read with the instance as receiver), so an instance without
            // own properties reads its prototype instead of a fresh bag.
            const bag = this.branchPropertyBag(
              lowerer,
              info,
              receiver,
              false,
              loc,
              info.extendsArray === undefined && !symbol,
            );
            const key: IrExpr = symbol ?? { kind: "strLit", value: name, type: STRING, loc };
            body.push({
              kind: "if",
              cond:
                info.extendsArray !== undefined
                  ? this.readBagHasOwn(lowerer, bag, key, loc)
                  : this.readBagHas(
                      lowerer,
                      symbol ? "dyn.hasOwnComputed" : "dyn.hasKey",
                      bag,
                      key,
                      loc,
                    ),
              then: [
                {
                  kind: "return",
                  value:
                    info.extendsArray !== undefined
                      ? // The array's own table answers this name: read it as
                        // a dynamic key does, which resolves the instance's
                        // view when the value is a checked class reference.
                        { kind: "dynKeyGet", value: bag, key, type: DYN, loc }
                      : {
                          kind: "libCall",
                          fn: symbol ? "dyn.reflectGet" : "dyn.bagGet",
                          args: [bag, key, lowerer.coerceToExpected(receiver, DYN)],
                          type: DYN,
                          loc,
                        },
                  loc,
                },
              ],
              else_: null,
              loc,
            });
            if (prototypeMethod) {
              body.push({ kind: "return", value: dynUndefinedExpr(loc), loc });
              return body;
            }
          }
          for (const candidate of overrides) {
            const selected = classMethodValue(lowerer, info.decl, candidate, name, loc);
            const branch: IrStmt[] =
              selected && canConvertToDyn(selected.type, getRecord, getUnion)
                ? [
                    {
                      kind: "return",
                      value: { kind: "dynFrom", value: selected, type: DYN, loc },
                      loc,
                    },
                  ]
                : fence();
            body.push({
              kind: "if",
              cond: {
                kind: "instanceOf",
                value: receiver,
                className: candidate.def.name,
                type: BOOL,
                loc,
              },
              then: branch,
              else_: null,
              loc,
            });
          }
          if (method && !canConvertToDyn(method.type, getRecord, getUnion)) body.push(...fence());
          else if (
            !method &&
            !INHERITED_OBJECT_METHODS.has(name) &&
            builtinSuppliesMethod(lowerer, declared!.declarer, name)
          )
            // No program class implements it, but a built-in above the
            // abstract re-declaration does (Date.prototype.getTime under
            // `extends Date`): its function is not undefined, and this
            // lookup has no value for it.
            body.push(...fence());
          else
            body.push({
              kind: "return",
              value: method
                ? { kind: "dynFrom", value: method, type: DYN, loc }
                : INHERITED_OBJECT_METHODS.has(name)
                  ? // No class in the chain implements an abstractly
                    // re-declared Object.prototype method: the chain ends at
                    // Object.prototype, which answers its own function.
                    objectPrototypeMethod(name, loc)
                  : dynUndefinedExpr(loc),
              loc,
            });
          return body;
        }
      }
      if (!field && !accessor) {
        const instance = lowerer.coerceToExpected(receiver, DYN);
        const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc);
        const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
        const own: IrExpr = {
          kind: "libCall",
          fn: "dyn.bagGet",
          args: [bag, key, instance],
          type: DYN,
          loc,
        };
        // An Object.prototype method no class in the chain declares: an
        // own property shadows it, otherwise the read answers the same
        // interned value `Object.prototype.<name>` reads.
        if (INHERITED_OBJECT_METHODS.has(name) && !findMethodOn(lowerer, info, name)) {
          return [
            {
              kind: "return",
              value: {
                kind: "ternary",
                cond: this.readBagHas(lowerer, "dyn.hasKey", bag, key, loc),
                then: own,
                else_: objectPrototypeMethod(name, loc),
                type: DYN,
                loc,
              },
              loc,
            },
          ];
        }
        return [{ kind: "return", value: own, loc }];
      }
      const type = field ?? accessor!.sig.ret;
      if (!canConvertToDyn(type, getRecord, getUnion)) return fence();
      const value: IrExpr = field
        ? { kind: "fieldGet", obj: receiver, className: info.def.name, field: name, type, loc }
        : accessorCall(lowerer, info.def.name, member, receiver, [], type, loc);
      const boxed = lowerer.coerceToExpected(value, DYN);
      const mutable = (t: IrType): boolean =>
        streamTypedRefEligible(t) ||
        (t.kind === "union" && (getUnion(t.unionId)?.arms.some(mutable) ?? false));
      if (boxed.kind === "dynFrom" && mutable(boxed.value.type)) boxed.liveRef = true;
      if (accessor) {
        const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc);
        const key: IrExpr = { kind: "strLit", value: name, type: STRING, loc };
        // A name the program reflects on some class prototype: the shared
        // prototype view may hold a replaced accessor (Object.defineProperty
        // on the prototype), so the read runs from the view with the
        // instance as the receiver, after the instance's own properties.
        const viewStart = prototypeViewStart(lowerer, info, accessor.declarer);
        let prototype =
          lowerer.prototypeMethodAccesses.has(name) && prototypeViewable(accessor.declarer)
            ? reflectClassPrototype(
                lowerer,
                viewStart,
                loc,
                lowerer.coerceToExpected(receiver, DYN),
              )
            : null;
        if (prototype && viewStart.prototypeReflectionRefusal !== undefined) prototype = null;
        const answer: IrExpr = prototype
          ? {
              kind: "libCall",
              fn: "dyn.reflectGet",
              args: [
                prototype,
                lowerer.coerceToExpected(key, DYN),
                lowerer.coerceToExpected(receiver, DYN),
              ],
              type: DYN,
              loc,
            }
          : boxed;
        return [
          {
            kind: "if",
            cond: { kind: "libCall", fn: "dyn.hasOwn", args: [bag, key], type: BOOL, loc },
            then: [
              {
                kind: "return",
                value: {
                  kind: "libCall",
                  fn: "dyn.bagGet",
                  args: [bag, key, lowerer.coerceToExpected(receiver, DYN)],
                  type: DYN,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          { kind: "return", value: answer, loc },
        ];
      }
      if (field && info.def.tracksOwnFields) {
        const instance = lowerer.coerceToExpected(receiver, DYN);
        const bag = this.branchPropertyBag(lowerer, info, receiver, true, loc);
        const symbol = symbolMemberKey(lowerer, info, name, loc);
        const key: IrExpr = symbol ?? { kind: "strLit", value: name, type: STRING, loc };
        return [
          {
            kind: "return",
            value: {
              kind: "ternary",
              cond: {
                kind: "libCall",
                fn: symbol ? "dyn.hasOwnComputed" : "dyn.hasOwn",
                args: [bag, key],
                type: BOOL,
                loc,
              },
              then: boxed,
              else_: {
                kind: "libCall",
                fn: symbol ? "dyn.reflectGet" : "dyn.bagGet",
                args: [bag, key, instance],
                type: DYN,
                loc,
              },
              type: DYN,
              loc,
            },
            loc,
          },
        ];
      }
      return [{ kind: "return", value: boxed, loc }];
    }
    if (
      !field &&
      !accessor &&
      isClassOwnEnumerableFieldName(name) &&
      !name.startsWith("sym:") &&
      !findMethodOn(lowerer, info, `get:${name}`)
    ) {
      const bag: IrExpr = {
        kind: "call",
        callee: this.propertyBag!.name,
        args: [lowerer.coerceToExpected(receiver, DYN)],
        type: DYN,
        loc,
      };
      const statements: IrStmt[] = [];
      if (streamRooted(info)) {
        /* A stream-rooted class instance's own underscore hook is what
         * Node's machinery reads when it calls the hook: define the value
         * on the stream's hook state (and the class view its reads use),
         * exactly as an own property. A non-function value shadows a
         * prototype hook without being called, and a later delete restores
         * the prototype. */
        const hookNames = STREAM_HOOK_NAMES;
        if (hookNames.has(name)) {
          const descriptor: IrExpr = {
            kind: "dynObjLit",
            type: DYN,
            loc,
            fields: [
              {
                key: { kind: "strLit", value: "value", type: STRING, loc },
                value: varRef("p.1", DYN, loc),
              },
              ...["writable", "enumerable", "configurable"].map((flag) => ({
                key: { kind: "strLit" as const, value: flag, type: STRING, loc },
                value: {
                  kind: "dynFrom" as const,
                  value: { kind: "boolLit" as const, value: true, type: BOOL, loc },
                  type: DYN,
                  loc,
                },
              })),
            ],
          };
          statements.push({
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.defineProperty",
              args: [
                lowerer.coerceToExpected(receiver, DYN),
                lowerer.coerceToExpected({ kind: "strLit", value: name, type: STRING, loc }, DYN),
                descriptor,
              ],
              type: DYN,
              loc,
            },
            loc,
          });
        }
      }
      statements.push(
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.bagSet",
            args: [
              bag,
              { kind: "strLit", value: name, type: STRING, loc },
              varRef("p.1", DYN, loc),
              lowerer.coerceToExpected(receiver, DYN),
            ],
            type: VOID,
            loc,
          },
          loc,
        },
        { kind: "return", value: null, loc },
      );
      return statements;
    }
    if (!field && !accessor)
      return [
        {
          kind: "throw",
          value: {
            kind: "libCall",
            fn: "error.new",
            args: [
              {
                kind: "strLit",
                value: `Cannot set property ${name} of #<${info.def.jsName ?? info.def.name}> which has only a getter`,
                type: STRING,
                loc,
              },
            ],
            type: { kind: "object", className: "%TypeError" },
            loc,
          },
          loc,
        },
      ];
    const type = field ?? accessor!.sig.params[0]!.type;
    const checkable = (t: IrType): boolean =>
      isDynTypedRefType(t) ||
      isUnitType(t) ||
      (t.kind === "union"
        ? (getUnion(t.unionId)?.arms.every(checkable) ?? false)
        : canDynCheckTo(t, getRecord, getUnion));
    if (!checkable(type)) return fence();
    const value = lowerer.coerceToExpected(varRef("p.1", DYN, loc), type);
    if (!typeEquals(value.type, type)) return fence();
    // A name the program reflects on some class prototype: a replaced
    // setter (or a data property the definition put there) answers through
    // the shared prototype view, with the instance as the receiver.
    const viewStart =
      accessor === null ? null : prototypeViewStart(lowerer, info, accessor.declarer);
    let prototype =
      !field &&
      lowerer.prototypeMethodAccesses.has(name) &&
      accessor !== null &&
      prototypeViewable(accessor.declarer)
        ? reflectClassPrototype(lowerer, viewStart!, loc, lowerer.coerceToExpected(receiver, DYN))
        : null;
    if (prototype && viewStart && viewStart.prototypeReflectionRefusal !== undefined)
      prototype = null;
    const store: IrStmt = field
      ? { kind: "fieldSet", obj: receiver, className: info.def.name, field: name, value, loc }
      : prototype
        ? {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "dyn.reflectSet",
              args: [
                prototype,
                lowerer.coerceToExpected({ kind: "strLit", value: name, type: STRING, loc }, DYN),
                lowerer.coerceToExpected(value, DYN),
                lowerer.coerceToExpected(receiver, DYN),
              ],
              type: BOOL,
              loc,
            },
            loc,
          }
        : {
            kind: "exprStmt",
            expr: accessorCall(lowerer, info.def.name, member, receiver, [value], VOID, loc),
            loc,
          };
    return [store, { kind: "return", value: null, loc }];
  }

  /** The value `name` has on `info`'s prototype chain above `info`: abstract
   * declarations emit no prototype member, so the walk passes them the way
   * the chain does. Null when no class above `info` implements the member,
   * which the chain answers with undefined. */
  private inheritedMethodValue(
    lowerer: Lowerer,
    blame: ts.Node,
    info: ClassInfo,
    name: string,
    loc: SrcLoc,
  ): IrExpr | null {
    for (let current: ClassInfo | null = info.base; current;) {
      const declared = findMethodOn(lowerer, current, name);
      const generic = declared ? null : findGenericMethodOn(lowerer, current, name);
      const declarer = declared?.declarer ?? generic?.declarer ?? null;
      if (!declarer) return null;
      if (declared?.sig.abstract !== true)
        return classMethodValue(lowerer, blame, declarer, name, loc);
      current = declarer.base;
    }
    return null;
  }

  /** EventEmitter.prototype's introspection and bookkeeping members on an
   * emitter seen through an untyped value: Node's results over the native
   * listener registry. */
  private emitterIntrospection(lowerer: Lowerer, dispatch: Dispatch, receiver: IrExpr): IrStmt[] {
    const { method, loc } = dispatch.source;
    const incoming = dispatch.source.args.map((_, i) => varRef(`p.${i + 1}`, DYN, loc));
    const ret = (value: IrExpr): IrStmt[] => [
      { kind: "return", value: lowerer.coerceToExpected(value, DYN), loc },
    ];
    const call = (fn: IrLibFn, args: IrExpr[], type: IrType): IrExpr => ({
      kind: "libCall",
      fn,
      args: [receiver, ...args],
      type,
      loc,
    });
    // Node indexes _events with the argument itself: an omitted name is
    // the key "undefined", and a symbol argument keys by its identity (the
    // checked-dynamic name conversion, not a string coercion).
    const eventName = (): IrExpr =>
      incoming.length
        ? { kind: "libCall", fn: "emitter.nameDyn", args: [incoming[0]!], type: STRING, loc }
        : { kind: "strLit", value: "undefined", type: STRING, loc };
    switch (method) {
      case "listenerCount":
        return ret(
          incoming.length >= 2
            ? call("emitter.countDyn", [eventName(), incoming[1]!], F64)
            : call("emitter.count", [eventName()], F64),
        );
      case "eventNames":
        return ret(call("emitter.names", [], DYN));
      case "removeAllListeners":
        return ret(
          incoming.length
            ? call(
                "emitter.removeAll",
                [eventName(), { kind: "boolLit", value: false, type: BOOL, loc }],
                receiver.type,
              )
            : call(
                "emitter.removeAll",
                [
                  { kind: "strLit", value: "", type: STRING, loc },
                  { kind: "boolLit", value: true, type: BOOL, loc },
                ],
                receiver.type,
              ),
        );
      case "listeners":
      case "rawListeners":
        return ret(call("emitter.listenersDyn", [eventName()], DYN));
      case "setMaxListeners":
        return ret(
          call("emitter.setMaxChk", [incoming[0] ?? dynUndefinedExpr(loc)], receiver.type),
        );
      default:
        return ret(call("emitter.getMax", [], F64));
    }
  }

  private methodBody(
    lowerer: Lowerer,
    dispatch: Dispatch,
    info: ClassInfo,
    receiver: IrExpr,
  ): IrStmt[] {
    const { method, loc } = dispatch.source;
    const fence = (): IrStmt[] => [
      {
        kind: "runtimeFence",
        code: "SC2020",
        message: `calling '${method}' on this native class through an untyped value is not supported yet`,
        loc,
      },
    ];
    if (
      emitterRooted(lowerer, info) &&
      !streamRooted(info) &&
      EMITTER_INTROSPECTION_METHODS.has(method) &&
      !findMethodOn(lowerer, info, method)
    ) {
      return this.emitterIntrospection(lowerer, dispatch, receiver);
    }
    if (
      info.builtinStream ||
      (emitterRooted(lowerer, info) &&
        EMITTER_METHODS.has(method) &&
        !findMethodOn(lowerer, info, method))
    ) {
      const incoming = dispatch.source.args.map((_, i) => varRef(`p.${i + 1}`, DYN, loc));
      const registering = [
        "on",
        "addListener",
        "once",
        "prependListener",
        "prependOnceListener",
      ].includes(method);
      const removing = method === "off" || method === "removeListener";
      const ret = (value: IrExpr): IrStmt[] => [
        { kind: "return", value: lowerer.coerceToExpected(value, DYN), loc },
      ];
      // The event name keys Node's table: a symbol by its identity, any
      // other value by its property key. A stream keeps the string-only
      // coercion (its fixed events carry typed payload ABIs).
      const eventKey = (value: IrExpr): IrExpr =>
        streamRooted(info)
          ? lowerer.coerceToExpected(value, STRING)
          : { kind: "libCall", fn: "emitter.nameDyn", args: [value], type: STRING, loc };
      if (method === "emit") {
        if (!incoming.length) return fence();
        const event = eventKey(incoming[0]!);
        const bridged = streamRooted(info)
          ? null
          : lowerDynamicEmitterEmit(lowerer, receiver, event, incoming.slice(1), loc);
        return ret(
          bridged ?? {
            kind: "libCall",
            fn: "emitter.emitAny",
            args: [receiver, event, ...incoming.slice(1)],
            type: BOOL,
            loc,
          },
        );
      }
      if (registering || removing) {
        if (incoming.length < 2) return fence();
        const event = eventKey(incoming[0]!);
        const cb = incoming[1]!;
        const bridged =
          registering && !streamRooted(info)
            ? lowerDynamicEmitterOn(
                lowerer,
                receiver,
                event,
                cb,
                method === "once" || method === "prependOnceListener",
                method.startsWith("prepend"),
                loc,
              )
            : null;
        if (bridged) return ret(bridged);
        return [
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "emitter.checkListener", args: [cb], type: VOID, loc },
            loc,
          },
          ...ret({
            kind: "libCall",
            fn: registering
              ? info.builtinStream
                ? "stream.onDyn"
                : "emitter.onAny"
              : "emitter.offDyn",
            args: [
              receiver,
              event,
              cb,
              ...(registering
                ? [
                    {
                      kind: "boolLit" as const,
                      value: method === "once" || method === "prependOnceListener",
                      type: BOOL,
                      loc,
                    },
                    {
                      kind: "boolLit" as const,
                      value: method.startsWith("prepend"),
                      type: BOOL,
                      loc,
                    },
                  ]
                : []),
            ],
            type: receiver.type,
            loc,
          }),
        ];
      }
      if (method === "read")
        return ret({
          kind: "libCall",
          fn: "readable.readDyn",
          args: [receiver, incoming[0] ?? dynUndefinedExpr(loc)],
          type: DYN,
          loc,
        });
      if (method === "pause" || method === "resume" || method === "isPaused")
        return ret({
          kind: "libCall",
          fn:
            method === "pause"
              ? "readable.pause"
              : method === "resume"
                ? "readable.resume"
                : "readable.isPaused",
          args: [receiver],
          type: method === "isPaused" ? BOOL : receiver.type,
          loc,
        });
      if (STREAM_OPERATORS.has(method) && info.builtinStream && info.builtinStream !== "w") {
        // The Readable operators over a checked-dynamic receiver: every
        // argument is already a checked value.
        const arg = (i: number): IrExpr => incoming[i] ?? dynUndefinedExpr(loc);
        const readableT: IrType = { kind: "object", className: "%Readable" };
        const op = (fn: string, args: IrExpr[], type: IrType): IrStmt[] =>
          ret({ kind: "libCall", fn: fn as IrLibFn, args: [receiver, ...args], type, loc });
        // Node passes every callback its { signal }; the callback's
        // declared parameters are not known here.
        const sig = (): IrExpr => operatorSignalOptions(lowerer, arg(1), loc);
        switch (method) {
          case "map":
            return op("readable.opMap", [arg(0), arg(1), sig()], readableT);
          case "filter":
            return op("readable.opFilter", [arg(0), arg(1), sig()], readableT);
          case "flatMap":
            return op("readable.opFlatMap", [arg(0), arg(1), sig()], readableT);
          case "drop":
            return op("readable.opDrop", [arg(0), arg(1)], readableT);
          case "take":
            return op("readable.opTake", [arg(0), arg(1)], readableT);
          case "toArray":
            return op("readable.opToArray", [arg(0)], { kind: "promise", inner: DYN });
          case "forEach":
            return op("readable.opForEach", [arg(0), arg(1), sig()], {
              kind: "promise",
              inner: VOID,
            });
          case "some":
            return op("readable.opSome", [arg(0), arg(1), sig()], { kind: "promise", inner: BOOL });
          case "every":
            return op("readable.opEvery", [arg(0), arg(1), sig()], {
              kind: "promise",
              inner: BOOL,
            });
          case "find":
            return op("readable.opFind", [arg(0), arg(1), sig()], { kind: "promise", inner: DYN });
          case "reduce": {
            // the dispatch function's locals: there is no function
            // context while dispatch bodies are built
            const setup = reduceSignalSetup(lowerer, arg(2), loc, (name, type) => {
              const local = {
                id: `${name}.${dispatch.fn.locals.length}`,
                name,
                type,
                mutable: false,
              };
              dispatch.fn.locals.push(local);
              return local;
            });
            return [
              ...setup.stmts,
              ...op(
                "readable.opReduceSignal",
                [
                  arg(0),
                  arg(1),
                  { kind: "boolLit", value: dispatch.source.args.length >= 2, type: BOOL, loc },
                  arg(2),
                  { kind: "numLit", value: 0, type: F64, loc },
                  setup.abort,
                  setup.cbOpts,
                ],
                { kind: "promise", inner: DYN },
              ),
            ];
          }
        }
      }
      if (method === "destroy" && (!incoming.length || incoming[0]?.kind === "unitLit"))
        return ret({
          kind: "libCall",
          fn: "stream.destroy",
          args: [receiver],
          type: receiver.type,
          loc,
        });
      return fence();
    }
    const nearest = findMethodOn(lowerer, info, method);
    // An abstract declaration with no implementation below the receiver's
    // class emits no prototype member: the call reaches the implementation
    // above it directly, the way the prototype chain does.
    const inherited =
      nearest?.sig.abstract === true && !lowerer.overrideBelow(info, method)
        ? findImplementationOn(lowerer, nearest.declarer.base, method)
        : null;
    // No program class implements it, but a built-in above the abstract
    // re-declaration does (Date.prototype.getTime under `extends Date`):
    // the call reaches that function, which this dispatch does not lower.
    if (
      nearest?.sig.abstract === true &&
      !inherited &&
      !lowerer.overrideBelow(info, method) &&
      builtinSuppliesMethod(lowerer, nearest.declarer, method)
    )
      return fence();
    const methodInfo = inherited ?? nearest;
    if (this.asyncFree && (methodInfo?.sig.gen || methodInfo?.sig.async)) {
      return [
        {
          kind: "runtimeFence",
          code: "SC4005",
          message: `calling async or generator method '${method}' through an untyped library value is not supported`,
          loc,
        },
      ];
    }
    if (methodInfo?.declarer.builtinError && method === "toString") {
      return [
        {
          kind: "return",
          value: { kind: "dynFrom", value: errorToStringCall(lowerer, receiver), type: DYN, loc },
          loc,
        },
      ];
    }
    const generic = methodInfo ? null : findGenericMethodOn(lowerer, info, method);
    let params: ParamShape[];
    let result: IrType;
    let callee: string;
    let virtual = false;
    let owner: ClassInfo;
    /** Erased instances of subclasses that redeclare a generic method. */
    const overrides: { cls: ClassInfo; callee: string }[] = [];
    if (methodInfo) {
      owner = methodInfo.declarer;
      params = methodInfo.sig.params;
      // An untyped async method's `dyn` result is its promise's payload; the
      // call answers the promise. An async generator method answers its
      // generator object, which its signature already returns. A method
      // whose declaration is a runtime fence (an async override of a sync
      // method in an untyped module, say) has no async body behind it: the
      // function stands for the refused construct and answers the slot's
      // type, so the arm calls that and asks for no promise.
      const fenced = owner.methodEntryFences?.has(method) === true;
      result =
        methodInfo.sig.async === true &&
        !methodInfo.sig.gen &&
        methodInfo.sig.ret.kind !== "promise" &&
        !fenced
          ? { kind: "promise", inner: methodInfo.sig.ret }
          : methodInfo.sig.ret;
      callee = `%${owner.def.name}.${method}`;
      virtual =
        inherited === null &&
        (lowerer.overrideBelow(owner, method) || methodInfo.sig.abstract === true);
    } else if (
      generic?.info.implicitParams &&
      generic.declarer.decl &&
      !lowerer.overrideBelow(info, method) &&
      !genericOverrideBelow(info, method)
    ) {
      owner = generic.declarer;
      // A failed eager specialization leaves a signature in the instance
      // cache, but no body. Later dispatch arities must retain the fence
      // instead of turning that cached signature into an unresolved call.
      const instance = implicitDefaultInstance(lowerer, generic.declarer.decl, generic.info);
      if (!lowerer.implicitFns.some((fn) => fn.name === instance.name)) return fence();
      params = instance.params;
      result = instance.returnType;
      callee = instance.name;
    } else if (
      generic &&
      !generic.info.implicitParams &&
      generic.info.typeParams.length > 0 &&
      // A refused generic member has no instance: the call keeps the fence.
      generic.info.refused === undefined &&
      generic.declarer.decl &&
      // An async generator has no checked-dynamic form: one that leaves
      // through an untyped value can neither be iterated there nor checked
      // back into its type. A generic async generator method called by
      // name keeps the fence instead of answering such a value.
      !isAsyncGenerator(generic.info.decl) &&
      !lowerer.overrideBelow(info, method)
    ) {
      // A generic method called by name runs its erased instance; a
      // subclass that redeclares it runs its own, selected by the
      // receiver's runtime class (most derived first).
      owner = generic.declarer;
      const instance = erasedGenericInstance(lowerer, generic.declarer.decl, generic.info);
      params = instance.params;
      result = instance.returnType;
      callee = instance.name;
      if (genericOverrideBelow(info, method)) {
        const subclasses: ClassInfo[] = [];
        const collect = (c: ClassInfo): void => {
          for (const sub of c.subclasses) {
            collect(sub);
            if (sub.genericMethods?.has(method) && lowerer.classCanBeConstructed(sub))
              subclasses.push(sub);
          }
        };
        collect(info);
        for (const sub of subclasses) {
          const own = sub.genericMethods!.get(method)!;
          if (
            !sub.decl ||
            own.implicitParams ||
            own.typeParams.length === 0 ||
            own.refused ||
            isAsyncGenerator(own.decl)
          )
            return fence();
          const subInstance = erasedGenericInstance(lowerer, sub.decl, own);
          if (
            subInstance.params.length !== params.length ||
            subInstance.params.some((p, i) => !typeEquals(p.type, params[i]!.type)) ||
            !typeEquals(subInstance.returnType, result)
          )
            return fence();
          overrides.push({ cls: sub, callee: subInstance.name });
        }
      }
    } else return fence();
    const incoming = dispatch.source.args.map((_, i) => varRef(`p.${i + 1}`, DYN, loc));
    // A spread call passes one packed array at each spread position; expand
    // the full argument list left-to-right before binding any fixed, rest,
    // or arguments parameter so a spread pack never binds whole to a fixed
    // parameter and every spread iterable is drained in source order.
    const spreadAt = new Map((dispatch.source.spreads ?? []).map((s) => [s.arg, s.what]));
    const args: IrExpr[] = [];
    const prepStmts: IrStmt[] = [];
    const pendingLocals: IrLocal[] = [];
    const nextLocalId = (prefix: string): string =>
      `${prefix}.${dispatch.fn.locals.length + pendingLocals.length}`;
    if (spreadAt.size > 0) {
      const pack: IrLocal = {
        id: nextLocalId("%spreadPack"),
        name: "%spreadPack",
        type: DYN,
        mutable: true,
      };
      pendingLocals.push(pack);
      const packRef = (): IrExpr => varRef(pack.id, DYN, loc);
      prepStmts.push({
        kind: "varDecl",
        localId: pack.id,
        init: { kind: "dynArrLit", elems: [], type: DYN, loc },
        loc,
      });
      for (let i = 0; i < incoming.length; i++) {
        const what = spreadAt.get(i);
        prepStmts.push({
          kind: "exprStmt",
          expr:
            what === undefined
              ? {
                  kind: "libCall",
                  fn: "dyn.packPush",
                  args: [packRef(), incoming[i]!],
                  type: VOID,
                  loc,
                }
              : {
                  kind: "libCall",
                  fn: "dyn.packPushSpread",
                  args: [packRef(), incoming[i]!, varRef(`p.spreadWhat.${i}`, STRING, loc)],
                  type: VOID,
                  loc,
                },
          loc,
        });
      }
      const sliceFrom = (startIndex: number): IrExpr => {
        if (startIndex === 0) return packRef();
        const restPack: IrLocal = {
          id: nextLocalId("%restPack"),
          name: "%restPack",
          type: DYN,
          mutable: true,
        };
        const restLen: IrLocal = {
          id: nextLocalId("%restLen"),
          name: "%restLen",
          type: F64,
          mutable: false,
        };
        const restIdx: IrLocal = {
          id: nextLocalId("%restIdx"),
          name: "%restIdx",
          type: F64,
          mutable: true,
        };
        pendingLocals.push(restPack, restLen, restIdx);
        prepStmts.push(
          {
            kind: "varDecl",
            localId: restPack.id,
            init: { kind: "dynArrLit", elems: [], type: DYN, loc },
            loc,
          },
          {
            kind: "varDecl",
            localId: restLen.id,
            init: { kind: "libCall", fn: "dyn.arrLen", args: [packRef()], type: F64, loc },
            loc,
          },
          {
            kind: "varDecl",
            localId: restIdx.id,
            init: { kind: "numLit", value: startIndex, type: F64, loc },
            loc,
          },
          {
            kind: "while",
            cond: {
              kind: "bin",
              op: "<",
              left: varRef(restIdx.id, F64, loc),
              right: varRef(restLen.id, F64, loc),
              type: BOOL,
              loc,
            },
            body: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "dyn.packPush",
                  args: [
                    varRef(restPack.id, DYN, loc),
                    {
                      kind: "libCall",
                      fn: "dyn.arrAt",
                      args: [packRef(), varRef(restIdx.id, F64, loc)],
                      type: DYN,
                      loc,
                    },
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              },
              {
                kind: "assign",
                localId: restIdx.id,
                value: {
                  kind: "bin",
                  op: "+",
                  left: varRef(restIdx.id, F64, loc),
                  right: { kind: "numLit", value: 1, type: F64, loc },
                  type: F64,
                  loc,
                },
                loc,
              },
            ],
            loc,
          },
        );
        return varRef(restPack.id, DYN, loc);
      };
      let index = 0;
      for (const param of params) {
        if (param.mode === "dynRest" && param.type.kind === "dyn") {
          args.push(sliceFrom(index));
          break;
        }
        if (param.mode === "arguments" && param.type.kind === "dyn") {
          args.push(packRef());
          continue;
        }
        if (param.mode === "rest" && param.type.kind === "array") {
          const restDyn = sliceFrom(index);
          const converted = lowerer.coerceToExpected(restDyn, param.type);
          if (!typeEquals(converted.type, param.type)) return fence();
          const argLocal: IrLocal = {
            id: nextLocalId("%spreadArg"),
            name: "%spreadArg",
            type: param.type,
            mutable: false,
          };
          pendingLocals.push(argLocal);
          prepStmts.push({ kind: "varDecl", localId: argLocal.id, init: converted, loc });
          args.push(varRef(argLocal.id, param.type, loc));
          break;
        }
        if (param.mode !== "required" && param.mode !== "omittable") return fence();
        const elemExpr: IrExpr = {
          kind: "libCall",
          fn: "dyn.arrAt",
          args: [packRef(), { kind: "numLit", value: index++, type: F64, loc }],
          type: DYN,
          loc,
        };
        let bound: IrExpr;
        if (param.callDefault !== undefined) {
          const rawLocal: IrLocal = {
            id: nextLocalId("%spreadRaw"),
            name: "%spreadRaw",
            type: DYN,
            mutable: false,
          };
          pendingLocals.push(rawLocal);
          prepStmts.push({ kind: "varDecl", localId: rawLocal.id, init: elemExpr, loc });
          const converted = lowerer.coerceToExpected(varRef(rawLocal.id, DYN, loc), param.type);
          if (!typeEquals(converted.type, param.type)) return fence();
          bound = {
            kind: "ternary",
            cond: {
              kind: "dynTest",
              test: "undefined",
              value: varRef(rawLocal.id, DYN, loc),
              type: BOOL,
              loc,
            },
            then: param.callDefault,
            else_: converted,
            type: param.type,
            loc,
          };
        } else {
          bound = lowerer.coerceToExpected(elemExpr, param.type);
          if (!typeEquals(bound.type, param.type)) return fence();
        }
        const argLocal: IrLocal = {
          id: nextLocalId("%spreadArg"),
          name: "%spreadArg",
          type: param.type,
          mutable: false,
        };
        pendingLocals.push(argLocal);
        prepStmts.push({ kind: "varDecl", localId: argLocal.id, init: bound, loc });
        args.push(varRef(argLocal.id, param.type, loc));
      }
    } else {
      let index = 0;
      for (const param of params) {
        if ((param.mode === "dynRest" || param.mode === "arguments") && param.type.kind === "dyn") {
          args.push({
            kind: "dynArrLit",
            elems: param.mode === "arguments" ? incoming : incoming.slice(index),
            type: DYN,
            loc,
          });
          index = incoming.length;
          continue;
        }
        if (param.mode === "rest" && param.type.kind === "array") {
          const element = param.type.elem;
          const elems = incoming
            .slice(index)
            .map((value) => lowerer.coerceToExpected(value, element));
          if (elems.some((value) => !typeEquals(value.type, element))) return fence();
          args.push({ kind: "arrayLit", elems, type: param.type, loc });
          index = incoming.length;
          continue;
        }
        if (param.mode !== "required" && param.mode !== "omittable") return fence();
        const value = incoming[index++] ?? param.callDefault ?? dynUndefinedExpr(loc);
        const converted = lowerer.coerceToExpected(value, param.type);
        if (!typeEquals(converted.type, param.type)) return fence();
        args.push(converted);
      }
    }
    let call: IrExpr = virtual
      ? {
          kind: "virtualCall",
          className: owner.def.name,
          method,
          args: [upcastTo(lowerer, receiver, owner.def.name), ...args],
          type: result,
          loc,
        }
      : {
          kind: "call",
          callee,
          args: [upcastTo(lowerer, receiver, owner.def.name), ...args],
          type: result,
          loc,
        };
    // A void method dispatches its overrides with statements: a ternary
    // has no void form.
    let voidDispatch: IrStmt[] = [{ kind: "exprStmt", expr: call, loc }];
    for (const override of overrides.toReversed()) {
      const subType: IrType = { kind: "object", className: override.cls.def.name };
      const isOverride: IrExpr = {
        kind: "instanceOf",
        value: receiver,
        className: override.cls.def.name,
        type: BOOL,
        loc,
      };
      const overrideCall: IrExpr = {
        kind: "call",
        callee: override.callee,
        args: [{ kind: "downcast", value: receiver, type: subType, loc }, ...args],
        type: result,
        loc,
      };
      if (result.kind === "void") {
        voidDispatch = [
          {
            kind: "if",
            cond: isOverride,
            then: [{ kind: "exprStmt", expr: overrideCall, loc }],
            else_: voidDispatch,
            loc,
          },
        ];
        continue;
      }
      call = {
        kind: "ternary",
        cond: isOverride,
        then: overrideCall,
        else_: call,
        type: result,
        loc,
      };
    }
    let body: IrStmt[];
    if (result.kind === "void")
      body = [...prepStmts, ...voidDispatch, { kind: "return", value: dynUndefinedExpr(loc), loc }];
    else {
      const boxed = lowerer.coerceToExpected(call, DYN);
      if (boxed.type.kind !== "dyn") return fence();
      body = [...prepStmts, { kind: "return", value: boxed, loc }];
    }
    if (pendingLocals.length > 0) dispatch.fn.locals.push(...pendingLocals);
    if (methodInfo) {
      if (virtual) lowerer.noteVirtualEdge(owner, method);
      else lowerer.noteEdge(callee);
    }
    if (isClassCallback(lowerer, info, method)) {
      const descriptor = varRef("p.callback", DYN, loc);
      body.unshift({
        kind: "if",
        cond: {
          kind: "dynTest",
          test: "undefined",
          negated: true,
          value: descriptor,
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "return",
            value: {
              kind: "dynCall",
              callee: {
                kind: "dynKeyGet",
                value: descriptor,
                key: { kind: "strLit", value: "value", type: STRING, loc },
                type: DYN,
                loc,
              },
              receiver: varRef("p.0", DYN, loc),
              args: incoming,
              calleeName: dispatch.source.calleeName,
              calleeNameValue: varRef("p.calleeName", STRING, loc),
              type: DYN,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      });
    }
    return body;
  }
}

/** Object.prototype methods every class instance inherits unless its class
 * chain declares them. */
const INHERITED_OBJECT_METHODS: ReadonlySet<string> = new Set([
  "valueOf",
  "toString",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
]);

/** The interned value `Object.prototype.<name>` reads. */
function objectPrototypeMethod(name: string, loc: SrcLoc): IrExpr {
  return {
    kind: "libCall",
    fn: "dyn.builtinMethod",
    args: [
      { kind: "strLit", value: "Object", type: STRING, loc },
      { kind: "strLit", value: name, type: STRING, loc },
    ],
    type: DYN,
    loc,
  };
}

/** Whether a class or one of its bases has a heritage evaluated at run
 * time, whose prototype chain may reach Error.prototype. */
function hasRuntimeHeritage(info: ClassInfo): boolean {
  for (let current: ClassInfo | null = info; current; current = current.base)
    if (current.callableBase) return true;
  return false;
}

/** `async *f()`: a declaration whose calls answer an async generator. */
function isAsyncGenerator(decl: GenericFnInfo["decl"]): boolean {
  return (
    !ts.isArrowFunction(decl) &&
    !ts.isAccessor(decl) &&
    decl.asteriskToken !== undefined &&
    decl.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true
  );
}

/** Inserts the class's registration with the Node island runtime after its
 * class statement in the module's %init (the class value exists there):
 * `nodeIsland.classMethodsOf(value, builder, ctor)`, whose result is
 * discarded — the call is the island's record of how to construct the class
 * and answer its method tables. */
function insertIslandClassRegistration(
  lowerer: Lowerer,
  info: ClassInfo,
  functions: readonly IrFunction[],
  builder: IrExpr,
  ctor: IrExpr,
): boolean {
  const decl = info.decl;
  if (!decl) return false;
  const sf = ts.getSourceFileOfNode(decl);
  const initName = lowerer.initNameOf.get(sf);
  if (initName === undefined) return false;
  const init = functions.find((candidate) => candidate.name === initName);
  if (!init) return false;
  const loc = locOf(decl);
  const call: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "nodeIsland.classMethodsOf",
      args: [lowerer.coerceToExpected(classValueRef(lowerer, info, decl), DYN), builder, ctor],
      type: DYN,
      loc,
    },
    loc,
  };
  // The class's own statement sits in the statement list the module body was
  // wrapped in (a CommonJS module's %init runs its body in a tryCatch that
  // records a failed evaluation), so the registration goes right after the
  // statement that holds the class: an island call later in the same body
  // then constructs the class. The search stays in that list and never
  // descends into a statement's own blocks: a user `try`/`catch` before the
  // class would otherwise take the registration into its branch, where
  // normal execution never runs it.
  const anchor = classStatementAnchor(decl);
  const body = moduleBodyOf(init.body);
  body.splice(registrationIndexAfter(body, sf.fileName, anchor), 0, call);
  return true;
}

/** The statement list the module's own statements run in: the body of the
 * bookkeeping tryCatch that wraps a CommonJS module's %init (it records a
 * failed evaluation around the module's statements), or %init's body itself.
 * The class's own declaration-time statement can sit AFTER that wrapper in
 * %init; the registration belongs where the module's statements run. */
function moduleBodyOf(body: readonly IrStmt[]): IrStmt[] {
  for (const statement of body) {
    if (statement.kind !== "tryCatch") continue;
    const first = statement.tryBody[0];
    if (first !== undefined && moduleEnterStatement(first)) return statement.tryBody;
  }
  return body as IrStmt[];
}

/** Whether `statement` is the bookkeeping's `module.enter` call. */
function moduleEnterStatement(statement: IrStmt): boolean {
  return (
    statement.kind === "exprStmt" &&
    statement.expr.kind === "libCall" &&
    statement.expr.fn === "module.enter"
  );
}

/** The statement that declares the class value: the class declaration
 * itself, or the statement a class expression initializes
 * (`const A = class { ... };`). */
function classStatementAnchor(decl: ts.ClassLikeDeclaration): ts.Node {
  if (!ts.isClassExpression(decl)) return decl;
  let anchor: ts.Node = decl;
  while (
    anchor.parent !== undefined &&
    !ts.isSourceFile(anchor.parent) &&
    !ts.isBlock(anchor.parent) &&
    !ts.isModuleBlock(anchor.parent)
  )
    anchor = anchor.parent;
  return anchor;
}

/** Where the registration goes in the module body's statement list: right
 * after the statement that holds the class, else just before the first
 * module statement that follows it (a statement the module lowering
 * synthesised with a zero-width location does not count), else at the end. */
function registrationIndexAfter(body: readonly IrStmt[], file: string, anchor: ts.Node): number {
  const start = ts.tokenStartOfNode(anchor);
  const end = anchor.end;
  let containing = -1;
  let firstAfter = -1;
  for (let i = 0; i < body.length; i++) {
    const statement = body[i]!;
    if (statement.loc.file !== file) continue;
    if (statement.loc.start <= start && start < statement.loc.end) {
      containing = i;
      continue;
    }
    if (firstAfter < 0 && statement.loc.start >= end) firstAfter = i;
  }
  if (containing >= 0) return containing + 1;
  if (firstAfter >= 0) return firstAfter;
  return body.length;
}
