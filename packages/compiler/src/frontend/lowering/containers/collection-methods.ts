import { keyedHelperName } from "../stable-names.js";
import { primitiveElement } from "../array-values.js";
import {
  nodeThrowExpr,
  boolLit,
  countedFor,
  dynUndefinedExpr,
  numLit,
  strLit,
  varRef,
} from "../../../ir/build.js";
import { InternalCompilerError } from "../../../errors.js";
import * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";
import type { ClassInfo } from "../lower-classes.js";
import {
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrMapIntrinsicMethod,
  type IrParam,
  type IrSetIntrinsicMethod,
  type IrStmt,
  type IrType,
  RUNTIME_ERROR_CLASSES,
  STRING,
  type SrcLoc,
  VOID,
  arrayOf,
  funcOf,
  isPrimitiveCollectionKey,
  isUnitType,
  NULL_T,
  typeEquals,
  UNDEFINED_T,
} from "../../../ir/ir.js";
import {
  COLLECTION_ITERATOR_METHODS,
  type DynCollectionClass,
  MAP_METHODS,
  SET_COMBINE_METHODS,
  SET_METHODS,
} from "../surfaces.js";
import { tryLowerExpression } from "../expressions/try-lower-expression.js";
import {
  isReadOnlyEvaluation,
  isSafeToDiscard,
  isSafeToRepeat,
} from "../expressions/evaluation-safety.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { lowerDynDispatchMethodCall } from "../lower-calls.js";
import { typeKey } from "../../type-mapper.js";
import { defaultAfterUndefined, lowerStaticallyUndefinedArgument } from "../optional-arguments.js";
import {
  collectionInput,
  collectionDestinationMatches,
  dynCollectionSeed,
  ingestCollection,
  lowerCollectionInput,
} from "../collection-ingestion.js";
import { strCharsCall } from "./array-construction.js";
import { arrayElementRead } from "./array-iteration.js";
import { isMimeParamsIterable } from "../builtins/mime.js";
import { isSearchParamsIterable } from "../builtins/url.js";
import { classGeneratorIterable } from "../class-iterables.js";
import { generatorDrain, lowerCollectionIteratorValue } from "../iterator-adapters.js";
import { MAP_STORE_FIELD, mapInheritedMember, mapRootOf } from "../builtins/map-classes.js";
import { resultIsDiscarded } from "../call-position.js";
import { collectionMemberGranted, shadowedCollectionMember } from "../handle-properties.js";

/** `<collection>.forEach(...)` in a JavaScript source whose call form the
 * typed desugar cannot express (a non-callable or differently shaped
 * callback, a thisArg the lib does not lower, a missing callback): the
 * checked-dynamic forEach, which brand-checks the receiver, throws Node's
 * `<value> is not a function` for a non-callable callback, and visits with
 * (value, key, collection) for a Map and (value, value, collection) for a
 * Set. `fnArg` is the already-lowered callback when the caller has one.
 * Null when a value of the call cannot be a checked-dynamic one. */
function lowerCollectionForEachDyn(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  klass: DynCollectionClass,
  fnArg: IrExpr | null,
): IrExpr | null {
  const loc = locOf(call);
  const receiverNode = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.expression
    : call.expression;
  const rtReceiver =
    receiver.type.kind === "dyn" ? receiver : lowerer.coerceInto(receiverNode, receiver, DYN);
  if (rtReceiver.type.kind !== "dyn") return null;
  let rtCallback: IrExpr;
  const callbackNode = call.arguments.nodes[0];
  if (!callbackNode) rtCallback = dynUndefinedExpr(loc);
  else if (ts.isSpreadElement(callbackNode)) return null;
  else {
    const lowered = fnArg ?? lowerer.lowerExpr(callbackNode);
    rtCallback =
      lowered.type.kind === "dyn" ? lowered : lowerer.coerceInto(callbackNode, lowered, DYN);
    if (rtCallback.type.kind !== "dyn") return null;
  }
  const thisNode = call.arguments.nodes[1];
  let rtThis: IrExpr;
  if (thisNode === undefined) rtThis = dynUndefinedExpr(loc);
  else if (ts.isSpreadElement(thisNode)) return null;
  else {
    rtThis = lowerer.coerceInto(thisNode, lowerer.lowerExpr(thisNode), DYN);
    if (rtThis.type.kind !== "dyn") return null;
  }
  return {
    kind: "libCall",
    fn: "dyn.collectionForEach",
    args: [rtReceiver, strLit(klass, loc), rtCallback, rtThis],
    type: VOID,
    loc,
  };
}

/** The collection arm of a unit-armed union — `Map | undefined`, the
 * layout of a JS class field first assigned below the constructor's top
 * level. Null unless the non-unit arm is exactly one Map (or Set) and every
 * other arm is a unit: the runtime presence check below then narrows it. */
function unitArmedCollectionArm(
  lowerer: Lowerer,
  type: IrType | null | undefined,
  kind: "map" | "set",
): IrType | null {
  if (type?.kind !== "union") return null;
  const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
  const arm = arms.find((a) => a.kind === kind);
  return arm && arms.every((a) => a === arm || isUnitType(a)) ? arm : null;
}

/** The arms of `type`, or the type itself when it is not a union. */
function lookupArms(lowerer: Lowerer, type: IrType): IrType[] {
  return type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
}

/** The unit value an arm of a lookup argument carries when a collection
 * keyed at `keyType` cannot hold it — the tag-only `null`/`undefined` itself,
 * a `void`-typed call's undefined — or null for an arm the key type can
 * match. */
function unheldUnit(lowerer: Lowerer, keyType: IrType, arm: IrType): IrType | null {
  if (!isUnitType(arm) && arm.kind !== "void") return null;
  const unit = arm.kind === "nullT" ? NULL_T : UNDEFINED_T;
  const holds =
    keyType.kind === "union"
      ? lowerer.armTag(keyType.unionId, unit) >= 0
      : typeEquals(keyType, unit);
  return holds ? null : unit;
}

/** The checker's type for a lookup argument, mapped as the lowering maps it,
 * `"dynamic"` when only the runtime knows what the value holds (`any`, which
 * has no mapped storage shape), or null when it has no mapping and the
 * ordinary key lowering decides. */
function argumentTypeOf(lowerer: Lowerer, node: ts.Expression): IrType | "dynamic" | null {
  try {
    const checkerType = lowerer.typeOf(node);
    const mapped = lowerer.mapTypeOf(checkerType);
    // Context-free `any` maps to nothing: the value's storage is the lowering
    // site's choice, and this site stores it as the checked-dynamic value.
    if (mapped === null && (checkerType.flags & ts.TypeFlags.Any) !== 0) return "dynamic";
    return mapped;
  } catch (error) {
    // An unmappable argument type keeps its ordinary lowering.
    if (error instanceof InternalCompilerError) return null;
    throw error;
  }
}

/** The undefined value of `type`: a plain unit literal, the union's undefined
 * arm, or the checked-dynamic undefined. */
function undefinedMiss(lowerer: Lowerer, type: IrType, loc: SrcLoc): IrExpr {
  if (type.kind === "dyn") return dynUndefinedExpr(loc);
  const unit: IrExpr = { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  if (type.kind !== "union") return unit;
  const tag = lowerer.armTag(type.unionId, UNDEFINED_T);
  return tag < 0 ? unit : { kind: "unionWrap", unionId: type.unionId, tag, value: unit, type, loc };
}

/** The checked-dynamic kind test that recognizes a key of one IR type, for
 * the arms of a key type a dynamic argument may hold. */
type DynKindTest = Extract<IrExpr, { kind: "dynTest" }>["test"];

/** The runtime kind that fills each primitive key type's slot, keyed by the
 * type's kind. A key type outside this table is a reference type: the
 * checked-dynamic layer has no kind test that recognizes one. */
const PRIMITIVE_KEY_KIND_TEST: Partial<Record<IrType["kind"], DynKindTest>> = {
  string: "string",
  f64: "number",
  bigint: "bigint",
  bool: "boolean",
  symbol: "symbol",
  nullT: "null",
  undefinedT: "undefined",
};

/** The checked-dynamic kind tests an argument of dynamic type must pass for a
 * key of `keyType` to hold it — one per distinct runtime kind among the key
 * type's arms — or null when an arm has no kind test (a reference key type,
 * which the kind tests cannot recognize). */
function dynKeyTests(lowerer: Lowerer, keyType: IrType): DynKindTest[] | null {
  const tests: DynKindTest[] = [];
  for (const arm of lookupArms(lowerer, keyType)) {
    const test = PRIMITIVE_KEY_KIND_TEST[arm.kind];
    if (test === undefined) return null;
    if (!tests.includes(test)) tests.push(test);
  }
  return tests.length === 0 ? null : tests;
}

/** A collection lookup whose argument has dynamic type — an `any` key, or one
 * a generic key type left dynamic: the value carries no tags to test, so its
 * runtime kind decides. A value of any other kind cannot equal a key of
 * `keyType`, so it answers the miss the wrapper passes; a value of a kind the
 * key type holds goes through the ordinary checked conversion, which the
 * branch has already proven cannot throw. */
function lowerDynCollectionLookup(
  lowerer: Lowerer,
  node: ts.Expression,
  keyType: IrType,
  tests: DynKindTest[],
  receiver: IrExpr,
  miss: (loc: SrcLoc) => IrExpr,
  lower: (receiver: IrExpr, key: IrExpr) => IrExpr,
): IrExpr {
  const loc = locOf(node);
  const value = lowerer.coerceInto(node, lowerer.lowerExpr(node), DYN);
  const stmts: IrStmt[] = [];
  const snapshot = (name: string, expr: IrExpr): IrExpr => {
    const slot = lowerer.declareHiddenLocal(name, expr.type);
    stmts.push({ kind: "varDecl", localId: slot.id, init: expr, loc });
    return varRef(slot.id, expr.type, loc);
  };
  // The branch reads the receiver after the argument has been evaluated, so a
  // receiver the argument may write is read first, as lowerCollectionLookup
  // does for a tagged argument.
  const boundReceiver =
    isSafeToRepeat(receiver) && isReadOnlyEvaluation(value)
      ? receiver
      : snapshot("%lookupReceiver", receiver);
  // The kind tests and the conversion both read the argument: one that is not
  // a plain read is evaluated once into a slot.
  const arg = isSafeToRepeat(value) ? value : snapshot("%lookupKey", value);
  let tested: IrExpr | null = null;
  for (const test of tests) {
    const is: IrExpr = { kind: "dynTest", test, value: arg, type: BOOL, loc };
    tested =
      tested === null
        ? is
        : { kind: "logical", op: "||", left: tested, right: is, type: BOOL, loc };
  }
  const result = miss(loc);
  // A value of the key type's own kind is the only one that can equal a
  // stored key: it takes the lookup, proven, and every other kind answers the
  // miss without a conversion.
  const branch: IrExpr = {
    kind: "ternary",
    cond: tested!,
    then: lower(boundReceiver, lowerer.coerceInto(node, arg, keyType)),
    else_: result,
    type: result.type,
    loc,
  };
  return stmts.length === 0
    ? branch
    : { kind: "seqExpr", stmts, result: branch, type: branch.type, loc };
}

/** A collection lookup's argument, lowered so a value the key type cannot
 * hold answers the method's miss result instead of throwing.
 *
 * `Set.prototype.has`/`delete` and `Map.prototype.has`/`delete` answer false,
 * and `Map.prototype.get` answers undefined, for an argument that cannot
 * equal any key, null and undefined included: ECMAScript compares the
 * argument with the stored keys and never converts it. The key lowering would
 * otherwise coerce the argument into the key type with a checked narrowing
 * that throws on exactly those arms.
 *
 * A nullish arm the key type cannot hold takes a tested branch that answers
 * `miss`, and the remaining arms narrow to the key `lower` takes with the
 * receiver. An argument with no arm the collection could hold evaluates its
 * receiver and itself for their effects, then answers `miss`. An argument
 * whose arms the key type can all hold keeps the ordinary lowering. A
 * dynamic argument has no arms to inspect, so its runtime kind decides: a
 * value the key type cannot hold of a primitive-keyed collection answers
 * `miss`, and a dynamic argument against a reference key type keeps the
 * ordinary lowering. */
function lowerCollectionLookup(
  lowerer: Lowerer,
  node: ts.Expression,
  keyType: IrType,
  receiver: IrExpr,
  miss: (loc: SrcLoc) => IrExpr,
  lower: (receiver: IrExpr, key: IrExpr) => IrExpr,
): IrExpr {
  const loc = locOf(node);
  const plain = (): IrExpr => lower(receiver, lowerer.lowerCollectionKey(node, keyType));
  // A checked-dynamic key slot holds every value, nullish ones included.
  if (keyType.kind === "dyn") return plain();
  const argumentType = argumentTypeOf(lowerer, node);
  if (argumentType === null) return plain();
  // A dynamic argument carries no tags: its runtime kind decides.
  if (typeof argumentType === "string" || argumentType.kind === "dyn") {
    const tests = dynKeyTests(lowerer, keyType);
    return tests === null
      ? plain()
      : lowerDynCollectionLookup(lowerer, node, keyType, tests, receiver, miss, lower);
  }
  let nullish = 0;
  let mappable = 0;
  for (const arm of lookupArms(lowerer, argumentType)) {
    if (unheldUnit(lowerer, keyType, arm) === null) mappable++;
    else nullish++;
  }
  if (nullish === 0) return plain();
  const value = lowerer.lowerExpr(node);
  const stmts: IrStmt[] = [];
  const snapshot = (name: string, expr: IrExpr): IrExpr => {
    const slot = lowerer.declareHiddenLocal(name, expr.type);
    stmts.push({ kind: "varDecl", localId: slot.id, init: expr, loc });
    return varRef(slot.id, expr.type, loc);
  };
  // A receiver the tested branch skips must still be evaluated first, and an
  // argument the branch tests must not be evaluated twice.
  const bind = (name: string, expr: IrExpr): IrExpr =>
    isSafeToRepeat(expr) ? expr : snapshot(name, expr);
  // The branch reads the receiver after the argument has been evaluated, so a
  // receiver the argument may write is read first and the branch uses that
  // value: `s.has(key())` looks in the Set `s` held when the call started, even
  // when `key` reassigns `s` or replaces the field it was read from. A
  // read-only argument cannot change what a plain read yields, so it keeps the
  // direct receiver.
  const boundReceiver =
    isSafeToRepeat(receiver) && isReadOnlyEvaluation(value)
      ? receiver
      : snapshot("%lookupReceiver", receiver);
  const result = miss(loc);
  const wrap = (expr: IrExpr): IrExpr =>
    stmts.length === 0 ? expr : { kind: "seqExpr", stmts, result: expr, type: expr.type, loc };
  // The lowered value keeps the union the checker named, and its tags are the
  // ones the branch tests. A value lowered to a checked-dynamic one holds no
  // tags to test: when no arm of the argument could equal a key it is only
  // evaluated, and otherwise the ordinary conversion answers it.
  const kept: number[] = [];
  const missing: number[] = [];
  if (value.type.kind === "union")
    lookupArms(lowerer, value.type).forEach((arm, tag) => {
      (unheldUnit(lowerer, keyType, arm) === null ? kept : missing).push(tag);
    });
  const unionId = value.type.kind === "union" ? value.type.unionId : null;
  if (unionId === null || missing.length === 0 || kept.length === 0) {
    if (mappable === 0) {
      // No arm of the argument can equal a key: the call evaluates its
      // operands and answers the miss.
      if (!isSafeToDiscard(value)) stmts.push({ kind: "exprStmt", expr: value, loc });
      return wrap(result);
    }
    return wrap(lower(boundReceiver, lowerer.coerceInto(node, value, keyType)));
  }
  const arg = bind("%lookupKey", value);
  let tested: IrExpr | null = null;
  for (const tag of missing) {
    const is: IrExpr = {
      kind: "unionIsTag",
      unionId,
      tag,
      negated: false,
      value: arg,
      type: BOOL,
      loc,
    };
    tested =
      tested === null
        ? is
        : { kind: "logical", op: "||", left: tested, right: is, type: BOOL, loc };
  }
  // One arm of the argument is the key type itself: project it, which reads
  // its payload without retesting the tag the branch just tested.
  const only = kept.length === 1 ? kept[0]! : -1;
  const key: IrExpr =
    only >= 0 && typeEquals(lookupArms(lowerer, value.type)[only]!, keyType)
      ? { kind: "unionNarrow", unionId, tag: only, value: arg, type: keyType, loc }
      : lowerer.coerceInto(node, arg, keyType);
  return wrap({
    kind: "ternary",
    cond: tested!,
    then: result,
    else_: lower(boundReceiver, key),
    type: result.type,
    loc,
  });
}

/** Ambient Map method calls. `get`/`set`/`has`/`delete`/`clear` lower to
 * mapIntrinsic; `forEach` desugars to a direct call of a synthetic loop
 * function over the iteration primitives (lowerMapForEachCall). Null when
 * this isn't an ambient Map method call. tsc has already checked arity
 * and argument types against ambient/scriptc.d.ts. */
/** Whether any class in the program that descends from `info` declares
 * `name`. The program's class map is the census (a ClassInfo's own
 * subclasses fill in as classes collect, so the map is what a call site
 * asked before every class collected can rely on). */
function descendantDeclares(lowerer: Lowerer, info: ClassInfo, name: string): boolean {
  const declares = (cls: ClassInfo): boolean =>
    cls.methods.has(name) || cls.genericMethods?.has(name) === true || cls.fields.has(name);
  for (const other of lowerer.classes.values()) {
    if (other === info) continue;
    for (let c: ClassInfo | null = other; c; c = c.base) {
      if (c !== info) continue;
      if (declares(other)) return true;
      break;
    }
  }
  return false;
}

export function lowerMapMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const name = access.name.text;
  if (!MAP_METHODS.has(name)) return null;
  let receiverIr = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  let probedUntyped = false;
  // A class declared `extends Map` that does not declare `name` inherits
  // Map.prototype's method: it runs over the instance's hidden map, with
  // the same lowering as a Map value. A method the class DOES declare is
  // its own and reaches the class path below.
  let inheritedRoot: ReturnType<typeof mapRootOf> = null;
  if (receiverIr?.kind !== "map") {
    const recvMapped = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
    if (recvMapped?.kind === "object") {
      const info = lowerer.classes.get(recvMapped.className);
      const root = info ? mapRootOf(info) : null;
      if (info && root !== null && mapInheritedMember(info, name)) {
        // A subclass in the program may declare the member: the runtime
        // class then decides which method runs, and the hidden map this
        // lowering reads is not the answer. Refuse by name rather than
        // answer from the storage (call it on a value typed as the class
        // that declares it).
        if (descendantDeclares(lowerer, info, name)) {
          lowerer.unsupported(
            "SC1090",
            access,
            `an inherited Map.${name} call through '${info.def.jsName || info.def.name}' while a subclass declares '${name}' (the runtime class decides which method runs, so the receiver's class must decide here; call it on a value typed as the class that declares '${name}')`,
          );
        }
        inheritedRoot = root;
        receiverIr = {
          kind: "map",
          key: root.extendsMap!.key,
          value: root.extendsMap!.value,
        };
      }
    }
  }
  if (receiverIr?.kind !== "map" && isJsSourceFile(ts.getSourceFileOfNode(access))) {
    const probed = tryLowerExpression(lowerer, access.expression);
    if (probed?.type.kind === "map") {
      receiverIr = probed.type;
      probedUntyped = true;
    }
  }
  if (receiverIr?.kind !== "map") receiverIr = unitArmedCollectionArm(lowerer, receiverIr, "map");
  if (receiverIr?.kind !== "map") return null;
  // Collection views can refine has() while retaining its native ABI.
  if (!probedUntyped && !lowerer.isStdlibMember(access) && name !== "has") return null;
  // An own member the program's JavaScript gave the collection (a grant) is
  // not the builtin method: the call keeps the ordinary lowering, which
  // dispatches through the handle's box.
  if (shadowedCollectionMember(lowerer, access)) return null;
  const loc = locOf(call);
  let value = lowerer.lowerExpr(access.expression);
  if (inheritedRoot !== null) {
    if (value.type.kind !== "object" || value.type.className === undefined) return null;
    value = {
      kind: "fieldGet",
      obj: lowerer.upcastTo(value, inheritedRoot.def.name),
      className: inheritedRoot.def.name,
      field: MAP_STORE_FIELD,
      type: receiverIr,
      loc,
    };
    // An inherited set() returns `this`, the MAP SUBCLASS instance Node
    // hands back, not the hidden map value this lowering carries. Keep
    // the honest refusal when the result is observed; a discarded call
    // (the common `lru.set(k, v);` statement) has no result to get wrong.
    if (name === "set" && !resultIsDiscarded(call))
      lowerer.unsupported(
        "SC1090",
        call,
        "using the result of an inherited Map.set() through a class that extends Map (the call returns the instance; declare set() on the class to return `this`)",
      );
  }
  // A receiver the checker types `Map<any, any>` (inference residue of an
  // untyped `new Map()`) whose value has a concrete layout: its keys and
  // values convert into that layout.
  if (
    value.type.kind === "map" &&
    receiverIr.key.kind === "dyn" &&
    receiverIr.value.kind === "dyn" &&
    value.type.key.kind !== "dyn" &&
    value.type.value.kind !== "dyn"
  )
    receiverIr = value.type;
  // The converse: a JavaScript receiver the lowering built with a
  // checked-dynamic slot where the checker still names a concrete one
  // (`new Map([["a", xs], ["b", ys]])` takes V from the first entry, so the
  // entries after it store boxed — lower-classes' seed rule). The intrinsic
  // reads and writes the map the program built, so its key and value slots
  // direct the argument and result types.
  if (
    value.type.kind === "map" &&
    (!typeEquals(value.type.key, receiverIr.key) ||
      !typeEquals(value.type.value, receiverIr.value)) &&
    (value.type.key.kind === "dyn" || value.type.value.kind === "dyn")
  )
    receiverIr = value.type;
  let receiver =
    lowerer.runtimeOptionalPropertyReceiver(access.expression, value, receiverIr, name) ?? value;
  if (receiver.type.kind !== "map") {
    // A receiver an expression carries (`(cache ??= new Map())`, `(a = new
    // Map())`, a conditional or a comma expression) lowers to a union of the
    // map and the member's unit arm. Evaluate it once into a temp and
    // dispatch on the map arm; a unit value throws Node's member TypeError.
    const arm = unitArmedCollectionArm(lowerer, value.type, "map");
    const narrowed =
      arm === null ? null : lowerer.unionMemberReceiver(access.expression, value, arm, name);
    if (narrowed !== null && narrowed.type.kind === "map") {
      receiver = narrowed;
      receiverIr = narrowed.type;
    }
  }
  if (receiver.type.kind !== "map") {
    lowerer.noLowering(
      "chained Map method calls",
      access.expression,
      "the lowered set() produces no value — call each set(k, v) as its own statement",
    );
  }
  // The lib declares a thisArg parameter on forEach: the callback and an
  // optional thisArg lower; a longer call stays a truthful refusal.
  if (name === "forEach" && call.arguments.nodes.length > 2) {
    lowerer.noLowering(
      `.forEach with ${call.arguments.nodes.length} arguments`,
      call,
      "the supported form takes the callback and an optional thisArg",
    );
  }

  if (name === "get") {
    // The checker types the call `V | undefined`, which interns the
    // result union. `undefined` sorts LAST among all possible arm
    // typeKeys, so when V is itself a union its arms keep their tags in
    // the result union — the backend leans on that (docs/ir.md).
    // instanceof on a readonly view can erase the checker's value type
    // to any. Recover that case from native storage; otherwise preserve
    // the contextual return mapping for recursive and generic values.
    const erased = (lowerer.typeOf(call).flags & ts.TypeFlags.Any) !== 0;
    const type =
      receiverIr.value.kind === "dyn"
        ? DYN
        : erased
          ? (lowerer.withUndefinedArmOf(receiverIr.value) ??
            lowerer.withUndefinedArm(receiverIr.value))
          : lowerer.irTypeOf(call);
    if (type.kind !== "union" && type.kind !== "dyn") lowerer.badType(call, lowerer.typeOf(call));
    return lowerCollectionLookup(
      lowerer,
      call.arguments.nodes[0]!,
      receiverIr.key,
      receiver,
      (at) => undefinedMiss(lowerer, type, at),
      (recv, k) => ({ kind: "mapIntrinsic", method: "get", receiver: recv, args: [k], type, loc }),
    );
  }
  if (name === "set") {
    const k = lowerer.lowerCollectionKey(call.arguments.nodes[0]!, receiverIr.key);
    const v =
      receiverIr.value.kind === "dyn"
        ? lowerer.lowerCollectionKey(call.arguments.nodes[1]!, receiverIr.value)
        : lowerer.lowerExprExpecting(call.arguments.nodes[1]!, receiverIr.value);
    // A discarded set result needs no second receiver read or identity
    // owner. Keep the ordinary operand order: receiver, key, then value.
    let parent: ts.Node | undefined = call.parent;
    while (ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (ts.isExpressionStatement(parent)) {
      return { kind: "mapIntrinsic", method: "set", receiver, args: [k, v], type: VOID, loc };
    }
    const slot = lowerer.declareHiddenLocal("%mapSetReceiver", receiver.type);
    const ref = varRef(slot.id, receiver.type, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: slot.id, init: receiver, loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "mapIntrinsic",
            method: "set",
            receiver: ref,
            args: [k, v],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      result: ref,
      type: receiver.type,
      loc,
    };
  }
  if (name === "has" || name === "delete") {
    return lowerCollectionLookup(
      lowerer,
      call.arguments.nodes[0]!,
      receiverIr.key,
      receiver,
      (at) => boolLit(false, at),
      (recv, k) => ({
        kind: "mapIntrinsic",
        method: name,
        receiver: recv,
        args: [k],
        type: BOOL,
        loc,
      }),
    );
  }
  if (name === "clear") {
    return { kind: "mapIntrinsic", method: "clear", receiver, args: [], type: VOID, loc };
  }
  if (COLLECTION_ITERATOR_METHODS.has(name)) {
    return lowerMapIterDrainCall(
      lowerer,
      call,
      receiver,
      receiverIr,
      name as "keys" | "values" | "entries",
    );
  }
  // forEach
  return lowerMapForEachCall(lowerer, call, receiver, receiverIr, probedUntyped);
}

/** Stored collection iterators retain the native collection by reference. The
 * checked-value runtime supplies the live cursor without embedding an engine. */
function lowerCollectionIteratorCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  method: string,
): IrExpr {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access))
    throw new InternalCompilerError("collection iterator requires a member call");
  const boxed = lowerer.coerceInto(access.expression, receiver, DYN);
  const result = lowerDynDispatchMethodCall(lowerer, call, access, boxed, false);
  if (!result) throw new InternalCompilerError(`missing collection iterator dispatch: ${method}`);
  // Only this call is the builtin method; the iterator-slot adapter may
  // rewrite it into a native walk (iterator-adapters.ts). The same
  // `dynInvoke` shape also comes from a member the program gave the
  // collection, whose result must stay the program's own iterator.
  lowerer.builtinCollectionIteratorCalls.add(result);
  return result;
}

/** `[...m.keys()]` / `[...m.values()]` / `[...m.entries()]` — the iterator
 * methods use an optimized drain as the operand of a spread inside an array
 * literal, where JS drains the iterator on the spot. The call desugars to
 * a direct call of a synthetic drain function whose loop walks the same
 * iteration primitives as the forEach desugar and pushes each live entry
 * into a fresh array — key, value, or `[K, V]` tuple record per method.
 * No user code runs mid-drain (and nothing here mutates the map), so no
 * compaction can shift indices: the enter/exit bracket is unnecessary and
 * the snapshot IS what JS's immediate drain observes. Other contexts keep
 * a live iterator through the native checked-value runtime. */
function lowerMapIterDrainCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  mapT: IrType & { kind: "map" },
  method: "keys" | "values" | "entries",
): IrExpr {
  const loc = locOf(call);
  const inArraySpread =
    ts.isSpreadElement(call.parent) && ts.isArrayLiteralExpression(call.parent.parent);
  if (!inArraySpread) return lowerCollectionIteratorCall(lowerer, call, receiver, method);
  // The pushed element type. For entries the checker's own element type —
  // the [K, V] tuple behind MapIterator<[K, V]> — carries the interned
  // tuple shape the surrounding literal will intern too.
  let elemT: IrType;
  let tupleT: (IrType & { kind: "record" }) | null = null;
  if (method === "keys") elemT = mapT.key;
  else if (method === "values") elemT = mapT.value;
  else {
    const iterT = lowerer.typeOf(call);
    const targ = lowerer.checker.getTypeArguments(iterT as ts.TypeReference)[0];
    const mapped = targ ? lowerer.mapTypeOf(targ) : null;
    const shape = mapped?.kind === "record" ? lowerer.shapes.get(mapped.shapeId) : null;
    if (
      mapped?.kind !== "record" ||
      !shape?.tuple ||
      shape.fields.length !== 2 ||
      !typeEquals(shape.fields.find((f) => f.name === "0")!.type, mapT.key) ||
      !typeEquals(shape.fields.find((f) => f.name === "1")!.type, mapT.value)
    ) {
      lowerer.badType(call, lowerer.typeOf(call)); // defensive: the lib declares [K, V]
    }
    tupleT = mapped as IrType & { kind: "record" }; // narrowed by the check above
    elemT = tupleT!;
  }
  const key = `${method}:${typeKey(mapT.key)}:${typeKey(mapT.value)}`;
  let helper = lowerer.mapHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, `%map.${method}`, key);
    lowerer.mapHofHelpers.set(key, helper);
    lowerer.liftedFns.push(buildMapIterDrainFn(helper, mapT, method, elemT, tupleT, loc));
  }
  return { kind: "call", callee: helper, args: [receiver], type: arrayOf(elemT), loc };
}

/** The drain loop, from existing IR nodes:
 *
 *   out = [];
 *   for (i = 0; i < m.iterCount; i++) {
 *     if (m.iterLive(i)) out.push(<key | value | [key, value]>);
 *   }
 *   return out;
 */
function buildMapIterDrainFn(
  name: string,
  mapT: IrType & { kind: "map" },
  method: "keys" | "values" | "entries",
  elemT: IrType,
  tupleT: (IrType & { kind: "record" }) | null,
  loc: SrcLoc,
): IrFunction {
  const outT = arrayOf(elemT);

  const iter = (
    m: "iterCount" | "iterLive" | "iterKey" | "iterValue",
    args: IrExpr[],
    type: IrType,
  ): IrExpr => ({
    kind: "mapIntrinsic",
    method: m,
    receiver: varRef("m.0", mapT, loc),
    args,
    type,
    loc,
  });
  const keyRead = iter("iterKey", [varRef("i.0", F64, loc)], mapT.key);
  const valRead = iter("iterValue", [varRef("i.0", F64, loc)], mapT.value);
  const pushed: IrExpr =
    method === "keys"
      ? keyRead
      : method === "values"
        ? valRead
        : {
            kind: "recordLit",
            fields: [
              { name: "0", value: keyRead },
              { name: "1", value: valRead },
            ],
            type: tupleT!,
            loc,
          };
  const body: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "out.0",
      init: { kind: "arrayLit", elems: [], type: outT, loc },
      loc,
    },
    countedFor(loc, iter("iterCount", [], F64), () => [
      {
        kind: "if",
        cond: iter("iterLive", [varRef("i.0", F64, loc)], BOOL),
        then: [
          {
            kind: "exprStmt",
            expr: {
              kind: "arrIntrinsic",
              method: "push",
              receiver: varRef("out.0", outT, loc),
              args: [pushed],
              type: F64,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      },
    ]),
    { kind: "return", value: varRef("out.0", outT, loc), loc },
  ];
  return {
    name,
    params: [{ localId: "m.0", name: "m", type: mapT }],
    returnType: outT,
    locals: [
      { id: "m.0", name: "m", type: mapT, mutable: true },
      { id: "out.0", name: "out", type: outT, mutable: false },
      { id: "i.0", name: "i", type: F64, mutable: true },
    ],
    body,
    loc,
  };
}

/** An immediate Map spread observes the same entry order as entries().
 * Each pair is new; its key and value retain their original identities. */
export function mapEntriesArray(lowerer: Lowerer, receiver: IrExpr): IrExpr {
  const mapT = receiver.type;
  if (mapT.kind !== "map") throw new InternalCompilerError("Map entries require a map");
  const tupleT: IrType & { kind: "record" } = {
    kind: "record",
    shapeId: lowerer.shapes.intern(
      [
        { name: "0", type: mapT.key },
        { name: "1", type: mapT.value },
      ],
      true,
    ),
  };
  const key = `entries:${typeKey(mapT.key)}:${typeKey(mapT.value)}`;
  let helper = lowerer.mapHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%map.entries", key);
    lowerer.mapHofHelpers.set(key, helper);
    lowerer.liftedFns.push(
      buildMapIterDrainFn(helper, mapT, "entries", tupleT, tupleT, receiver.loc),
    );
  }
  return {
    kind: "call",
    callee: helper,
    args: [receiver],
    type: arrayOf(tupleT),
    loc: receiver.loc,
  };
}

/** Snapshot a collection for immediate iteration. Array reads and callback
 * parameters may retain an undefined arm even when the checker spells a
 * bare collection. Observe that arm before touching native storage. */
export function lowerCollectionSpread(
  lowerer: Lowerer,
  source: IrExpr,
  node: ts.Expression,
): IrExpr | null {
  if (source.type.kind === "map") return mapEntriesArray(lowerer, source);
  if (source.type.kind === "set")
    return {
      kind: "setIntrinsic",
      method: "toArray",
      receiver: source,
      args: [],
      type: arrayOf(source.type.elem),
      loc: source.loc,
    };
  if (source.type.kind !== "union") return null;
  const arms = lowerer.unions.get(source.type.unionId)?.arms;
  const tag = arms?.findIndex((arm) => arm.kind === "map" || arm.kind === "set") ?? -1;
  const collection = arms?.[tag];
  if (
    (collection?.kind !== "map" && collection?.kind !== "set") ||
    !arms?.every((arm, index) => index === tag || isUnitType(arm))
  )
    return null;
  const loc = locOf(node);
  const slot = lowerer.declareHiddenLocal("%collectionSpread", source.type);
  const value = varRef(slot.id, source.type, loc);
  const narrowed: IrExpr = {
    kind: "unionNarrow",
    unionId: source.type.unionId,
    tag,
    value,
    type: collection,
    loc,
  };
  const entries: IrExpr =
    collection.kind === "map"
      ? mapEntriesArray(lowerer, narrowed)
      : {
          kind: "setIntrinsic",
          method: "toArray",
          receiver: narrowed,
          args: [],
          type: arrayOf(collection.elem),
          loc,
        };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: slot.id, init: source, loc }],
    result: {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId: source.type.unionId,
        tag,
        value,
        negated: false,
        type: BOOL,
        loc,
      },
      then: entries,
      else_: nodeThrowExpr(1, "", `${ts.getTextOfNode(node)} is not iterable`, entries.type, loc),
      type: entries.type,
      loc,
    },
    type: entries.type,
    loc,
  };
}

/** `m.forEach(fn)` desugars to a direct call of a synthetic module
 * function — one per key/value type + callback arity, interned — whose
 * body is an index loop over the map's ITERATION PRIMITIVES: read
 * iterCount fresh every pass (entries appended by the callback are
 * visited), skip tombstones with iterLive (deleted entries are skipped),
 * and bracket the loop with iterEnter/iterExit inside try/finally so the
 * runtime never compacts indices out from under it — even when the
 * callback throws. That is JS's live-iteration contract, Node-verified
 * (SEMANTICS.md). The callback receives (value, key) like JS; declaring
 * fewer parameters — (value) or () — is ordinary TS and supported. */
export function lowerMapForEachCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  mapT: IrType & { kind: "map" },
  bindUntyped = false,
): IrExpr {
  const loc = locOf(call);
  const jsSource = isJsSourceFile(ts.getSourceFileOfNode(call));
  const argNode = call.arguments.nodes[0];
  if (jsSource && (call.arguments.nodes.length !== 1 || !argNode || ts.isSpreadElement(argNode))) {
    const dynamic = lowerCollectionForEachDyn(lowerer, call, receiver, "Map", null);
    if (dynamic) return dynamic;
  }
  if (!argNode) lowerer.unsupported("SC1090", call, "this call form"); // tsc-guarded
  const previousRuntime: { symbol: ts.Symbol; type: IrType | undefined }[] = [];
  const previousImplicit = lowerer.implicitParamTypes;
  let contextualTs: Map<ts.Symbol, ts.Type> | null = null;
  if (bindUntyped && (ts.isArrowFunction(argNode) || ts.isFunctionExpression(argNode))) {
    const expected = [mapT.value, mapT.key];
    argNode.parameters.nodes.slice(0, 2).forEach((param, i) => {
      const type = expected[i];
      if (
        type === undefined ||
        !ts.isIdentifier(param.name) ||
        param.type ||
        param.initializer ||
        param.dotDotDotToken
      )
        return;
      const checkerType = lowerer.checker.getTypeAtLocation(param.name);
      if ((checkerType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0) return;
      const symbol = lowerer.checker.getSymbolAtLocation(param.name);
      if (!symbol) return;
      previousRuntime.push({ symbol, type: lowerer.runtimeOptionalBindingTypes.get(symbol) });
      lowerer.runtimeOptionalBindingTypes.set(symbol, type);
      const primitive =
        type.kind === "string"
          ? lowerer.checker.getStringType()
          : type.kind === "f64"
            ? lowerer.checker.getNumberType()
            : type.kind === "bool"
              ? lowerer.checker.getBooleanType()
              : null;
      if (primitive !== null) {
        contextualTs ??= new Map(previousImplicit ?? []);
        contextualTs.set(symbol, primitive);
      }
    });
  }
  if (contextualTs !== null) lowerer.implicitParamTypes = contextualTs;
  let fnArg: IrExpr;
  try {
    fnArg = lowerer.lowerExpr(argNode);
  } finally {
    lowerer.implicitParamTypes = previousImplicit;
    for (const { symbol, type } of previousRuntime) {
      if (type === undefined) lowerer.runtimeOptionalBindingTypes.delete(symbol);
      else lowerer.runtimeOptionalBindingTypes.set(symbol, type);
    }
  }
  if (
    fnArg.type.kind !== "func" ||
    fnArg.type.params.length > 2 ||
    (fnArg.type.params.length >= 1 && !typeEquals(fnArg.type.params[0]!, mapT.value)) ||
    (fnArg.type.params.length === 2 && !typeEquals(fnArg.type.params[1]!, mapT.key))
  ) {
    // A JavaScript source lowers the call anyway: a non-callable callback
    // throws Node's `<value> is not a function`, and a callback of another
    // shape is called with (value, key, map) at run time. A callback
    // that is a checked-dynamic function in a TypeScript source
    // (`map.forEach(console.log)`) takes the same call.
    if (jsSource || fnArg.type.kind === "dyn") {
      const dynamic = lowerCollectionForEachDyn(lowerer, call, receiver, "Map", fnArg);
      if (dynamic) return dynamic;
    }
    lowerer.badType(argNode, lowerer.typeOf(argNode));
  }
  // A void-returning contextual type accepts callbacks returning anything
  // (TS void-assignability), so the callback's ACTUAL return type rides
  // the helper signature — the desugared call discards the result like
  // JS's forEach does.
  const arity = fnArg.type.params.length;
  const fnRet = fnArg.type.ret;
  const thisArg = collectionForEachThisArg(lowerer, call);
  const key = `${typeKey(mapT.key)}:${typeKey(mapT.value)}:${arity}:${typeKey(fnRet)}${thisArg ? ":this" : ""}`;
  let helper = lowerer.mapHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%map.forEach", key);
    lowerer.mapHofHelpers.set(key, helper);
    lowerer.liftedFns.push(
      buildCollectionForEachFn(helper, mapT, arity, fnRet, loc, thisArg !== null),
    );
  }
  return {
    kind: "call",
    callee: helper,
    args: [receiver, fnArg, ...(thisArg ? [thisArg] : [])],
    type: VOID,
    loc,
  };
}

/** True when an arrow's expression body is lowered as a statement: the
 * function being lowered returns void (`xs.forEach((x) => s.add(x))`) and
 * the arrow's contextual signature returns void. An arrow that returns the
 * Set (`(n) => s.add(n)`, a `map` callback) or a body inlined into a
 * caller that reads its value is not. */
function setAddArrowResultVoid(lowerer: Lowerer, arrow: ts.ArrowFunction): boolean {
  if (lowerer.ctx.returnType.kind !== "void") return false;
  const contextual = lowerer.checker.getContextualType(arrow);
  if (contextual === undefined) return false;
  const signatures = lowerer.checker.getCallSignatures(
    lowerer.checker.getNonNullableType(contextual),
  );
  return (
    signatures.length === 1 &&
    (lowerer.checker.getReturnTypeOfSignature(signatures[0]!).flags & ts.TypeFlags.Void) !== 0
  );
}

/** True when nothing reads an add() call's result: an expression
 * statement, the expression body of an arrow whose result is void, a `void`
 * operand, a for header's initializer or incrementor, a comma's left
 * operand, or a conditional or comma result that is itself discarded. */
function setAddResultDiscarded(lowerer: Lowerer, call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  for (;;) {
    let parent = node.parent;
    while (parent !== undefined && ts.isParenthesizedExpression(parent)) {
      node = parent;
      parent = parent.parent;
    }
    if (parent === undefined) return false;
    if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return true;
    if (ts.isArrowFunction(parent))
      return parent.body === node && setAddArrowResultVoid(lowerer, parent);
    if (ts.isForStatement(parent))
      return parent.initializer === node || parent.incrementor === node;
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      if (parent.left === node) return true;
      node = parent;
      continue;
    }
    if (ts.isConditionalExpression(parent) && parent.condition !== node) {
      node = parent;
      continue;
    }
    return false;
  }
}

/** Ambient Set method calls — Map's lowering with the value slot gone.
 * `add`/`has`/`delete`/`clear` lower to setIntrinsic; `forEach` desugars
 * like Map's over the shared iteration primitives. Null when this isn't
 * an ambient Set method call. */
export function lowerSetMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const name = access.name.text;
  if (!SET_METHODS.has(name) && !SET_COMBINE_METHODS.has(name)) return null;
  let receiverIr = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  let probedUntyped = false;
  // The identity-Set idiom (JS): the CHECKER type is an unmappable
  // Set<union-of-signatures>, but the VALUE lowered as a real Set (the
  // new-Set probe) — the lowered receiver's type is the honest dispatch
  // key.
  if (receiverIr?.kind !== "set" && isJsSourceFile(ts.getSourceFileOfNode(access))) {
    const probed = tryLowerExpression(lowerer, access.expression);
    if (probed?.type.kind === "set") {
      receiverIr = probed.type;
      probedUntyped = true;
    }
  }
  if (receiverIr?.kind !== "set") receiverIr = unitArmedCollectionArm(lowerer, receiverIr, "set");
  if (receiverIr?.kind !== "set") return null;
  // A collection interface may refine has() into a type predicate.
  // Type mapping checked that view's native ABI; the value check below
  // still rejects structural mocks and assertions over other objects.
  if (!probedUntyped && !lowerer.isStdlibMember(access) && name !== "has") return null;
  // An own member the program's JavaScript gave the set (a grant) is not the
  // builtin method: the call keeps the ordinary lowering, which dispatches
  // through the handle's box.
  if (shadowedCollectionMember(lowerer, access)) return null;
  const loc = locOf(call);
  const value = lowerer.lowerExpr(access.expression);
  let receiver =
    lowerer.runtimeOptionalPropertyReceiver(access.expression, value, receiverIr, name) ?? value;
  if (receiver.type.kind !== "set") {
    // The Map path's union receiver: evaluate once, then dispatch on the
    // set arm.
    const arm = unitArmedCollectionArm(lowerer, value.type, "set");
    const narrowed =
      arm === null ? null : lowerer.unionMemberReceiver(access.expression, value, arm, name);
    if (narrowed !== null && narrowed.type.kind === "set") {
      receiver = narrowed;
      receiverIr = narrowed.type;
    }
  }
  // A used add() result lowers to its receiver (below), so a chained
  // receiver is a Set; anything else lowering to a non-Set stays fenced.
  if (receiver.type.kind !== "set") {
    lowerer.noLowering(
      "chained Set method calls",
      access.expression,
      "the lowered add() produces no value — call each add(v) as its own statement",
    );
  }
  if (name === "forEach" && call.arguments.nodes.length > 2) {
    lowerer.noLowering(
      `.forEach with ${call.arguments.nodes.length} arguments`,
      call,
      "the supported form takes the callback and an optional thisArg",
    );
  }
  if (COLLECTION_ITERATOR_METHODS.has(name)) {
    return lowerCollectionIteratorCall(lowerer, call, receiver, name);
  }
  if (SET_COMBINE_METHODS.has(name)) {
    return lowerSetCombineCall(lowerer, call, name, receiver, receiverIr, access.expression);
  }
  if (name === "add") {
    const v = lowerer.lowerCollectionKey(call.arguments.nodes[0]!, receiverIr.elem);
    if (setAddResultDiscarded(lowerer, call)) {
      return { kind: "setIntrinsic", method: "add", receiver, args: [v], type: VOID, loc };
    }
    // add() returns its Set: a used result (`s.add(a).add(b)`,
    // `s.add(x) === s`) reads the receiver once into a slot, adds, and
    // answers the slot, as Map's set() does.
    const slot = lowerer.declareHiddenLocal("%setAddReceiver", receiver.type);
    const ref = varRef(slot.id, receiver.type, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: slot.id, init: receiver, loc },
        {
          kind: "exprStmt",
          expr: { kind: "setIntrinsic", method: "add", receiver: ref, args: [v], type: VOID, loc },
          loc,
        },
      ],
      result: ref,
      type: receiver.type,
      loc,
    };
  }
  if (name === "has" || name === "delete") {
    return lowerCollectionLookup(
      lowerer,
      call.arguments.nodes[0]!,
      receiverIr.elem,
      receiver,
      (at) => boolLit(false, at),
      (recv, v) => ({
        kind: "setIntrinsic",
        method: name,
        receiver: recv,
        args: [v],
        type: BOOL,
        loc,
      }),
    );
  }
  if (name === "clear") {
    return { kind: "setIntrinsic", method: "clear", receiver, args: [], type: VOID, loc };
  }
  // forEach
  return lowerer.lowerSetForEachCall(call, receiver, receiverIr);
}

/** `s.forEach(fn)` — Map's desugar shape over the set primitives. JS
 * passes (value, value, set): the second parameter IS the element again,
 * so both one- and two-parameter callbacks receive elem-typed arguments
 * (iterKey read once, passed twice). Same live-iteration bracketing. */
export function lowerSetForEachCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  setT: IrType & { kind: "set" },
): IrExpr {
  const loc = locOf(call);
  const jsSource = isJsSourceFile(ts.getSourceFileOfNode(call));
  const argNode = call.arguments.nodes[0];
  if (jsSource && (call.arguments.nodes.length > 1 || !argNode || ts.isSpreadElement(argNode))) {
    const dynamic = lowerCollectionForEachDyn(lowerer, call, receiver, "Set", null);
    if (dynamic) return dynamic;
  }
  if (!argNode) lowerer.unsupported("SC1090", call, "this call form"); // tsc-guarded
  const fnArg = lowerer.lowerExpr(argNode);
  if (
    fnArg.type.kind !== "func" ||
    fnArg.type.params.length > 2 ||
    !fnArg.type.params.every((p) => typeEquals(p, setT.elem))
  ) {
    // A JavaScript source lowers the call anyway: a non-callable callback
    // throws Node's `<value> is not a function`, a callback of another shape
    // is called with (value, value, set) at run time, and forEach's optional
    // thisArg crosses too, so a callback reading `this` sees what Node
    // passes. A callback that is a checked-dynamic function in a
    // TypeScript source (`set.forEach(console.log)`) takes the same call.
    if (jsSource || fnArg.type.kind === "dyn") {
      const dynamic = lowerCollectionForEachDyn(lowerer, call, receiver, "Set", fnArg);
      if (dynamic) return dynamic;
    }
    lowerer.badType(argNode, lowerer.typeOf(argNode));
  }
  const arity = fnArg.type.params.length;
  const fnRet = fnArg.type.ret;
  const thisArg = collectionForEachThisArg(lowerer, call);
  const key = `${typeKey(setT.elem)}:${arity}:${typeKey(fnRet)}${thisArg ? ":this" : ""}`;
  let helper = lowerer.setHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%set.forEach", key);
    lowerer.setHofHelpers.set(key, helper);
    lowerer.liftedFns.push(
      buildCollectionForEachFn(helper, setT, arity, fnRet, loc, thisArg !== null),
    );
  }
  return {
    kind: "call",
    callee: helper,
    args: [receiver, fnArg, ...(thisArg ? [thisArg] : [])],
    type: VOID,
    loc,
  };
}

/** The ES2025 Set composition methods (union/intersection/difference/
 * symmetricDifference/isSubsetOf/isSupersetOf/isDisjointFrom): one
 * set-like argument, desugared to an interned two-collection helper loop.
 * A real Set of the receiver's element type, or a real Map whose key type
 * is that element type, lowers: the desugar substitutes the builtin
 * has/size/keys for the spec's observable calls, which is exact for both
 * (a Map's set record reads its keys). A custom { has, size, keys } object
 * fences. */
function lowerSetCombineCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  name: string,
  receiver: IrExpr,
  setT: IrType & { kind: "set" },
  receiverNode: ts.Expression,
): IrExpr {
  const loc = locOf(call);
  const argNode = call.arguments.nodes[0];
  if (call.arguments.nodes.length !== 1 || argNode === undefined || ts.isSpreadElement(argNode)) {
    lowerer.noLowering(
      `Set.prototype.${name} with ${call.arguments.nodes.length} arguments`,
      call,
      "exactly one Set argument is the supported form",
    );
  }
  const other = lowerer.lowerExpr(argNode);
  const otherT = other.type;
  const staticArgument =
    (otherT.kind === "set" || otherT.kind === "map") &&
    typeEquals(otherT.kind === "set" ? otherT.elem : otherT.key, setT.elem);
  if (!staticArgument) {
    // A JavaScript source lowers the spec's set-like protocol instead: the
    // runtime reads size/has/keys off the argument and may call a user
    // `has`, which the typed desugar cannot express.
    if (isJsSourceFile(ts.getSourceFileOfNode(call))) {
      const rtReceiver =
        receiver.type.kind === "dyn" ? receiver : lowerer.coerceInto(receiverNode, receiver, DYN);
      const rtOther = otherT.kind === "dyn" ? other : lowerer.coerceInto(argNode, other, DYN);
      if (rtReceiver.type.kind === "dyn" && rtOther.type.kind === "dyn") {
        return {
          kind: "libCall",
          fn: "dyn.setCombine",
          args: [rtReceiver, strLit(name, loc), rtOther],
          type: DYN,
          loc,
        };
      }
    }
    if (otherT.kind !== "set" && otherT.kind !== "map") {
      lowerer.noLowering(
        `Set.prototype.${name} over a set-like argument of type '${lowerer.checker.typeToString(lowerer.typeOf(argNode))}'`,
        argNode,
        "only a real Set or Map lowers (the argument's has/size/keys must be the builtins) — build one first: new Set(...)",
      );
    }
    lowerer.noLowering(
      `Set.prototype.${name} across element types`,
      call,
      "both sides must share ONE element type — annotate the sets to a common Set<T>",
    );
  }
  const predicate = name === "isSubsetOf" || name === "isSupersetOf" || name === "isDisjointFrom";
  const resultT: IrType = predicate ? BOOL : setT;
  const key = `${name}:${typeKey(setT.elem)}:${typeKey(otherT)}`;
  let helper = lowerer.setHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, `%set.${name}`, key);
    lowerer.setHofHelpers.set(key, helper);
    lowerer.liftedFns.push(buildSetCombineFn(helper, name, setT, otherT, loc));
  }
  return { kind: "call", callee: helper, args: [receiver, other], type: resultT, loc };
}

/** The two-collection helper bodies (`b` is a Set, or a Map walked and
 * tested by key). No user code runs mid-walk (has/add are the builtins), so the loops skip the live-iteration enter/exit
 * bracketing — nothing can compact the entries underneath them. The
 * spec's iteration orders are kept where observable: union appends the
 * receiver's elements then the argument's; intersection walks the
 * SMALLER side (the result's insertion order follows the walked side,
 * per spec's size branch); difference/symmetricDifference walk
 * receiver-then-argument. The predicates return at the first
 * counterexample.
 *
 *   union(a, b):               r = new Set; for v of a: r.add(v); for v of b: r.add(v); return r
 *   intersection(a, b):        r = new Set; walk the smaller side, keep what the other has
 *   difference(a, b):          r = new Set; for v of a: if (!b.has(v)) r.add(v)
 *   symmetricDifference(a, b): a's not-in-b, then b's not-in-a
 *   isSubsetOf(a, b):          for v of a: if (!b.has(v)) return false; return true
 *   isSupersetOf(a, b):        for v of b: if (!a.has(v)) return false; return true
 *   isDisjointFrom(a, b):      for v of a: if (b.has(v)) return false; return true
 */
function buildSetCombineFn(
  name: string,
  method: string,
  setT: IrType & { kind: "set" },
  otherT: IrType & { kind: "set" | "map" },
  loc: SrcLoc,
): IrFunction {
  const elem = setT.elem;
  const predicate =
    method === "isSubsetOf" || method === "isSupersetOf" || method === "isDisjointFrom";

  const setOp = (
    recv: string,
    m: IrSetIntrinsicMethod & IrMapIntrinsicMethod,
    args: IrExpr[],
    type: IrType,
  ): IrExpr =>
    recv === "b.0" && otherT.kind === "map"
      ? { kind: "mapIntrinsic", method: m, receiver: varRef(recv, otherT, loc), args, type, loc }
      : {
          kind: "setIntrinsic",
          method: m,
          receiver: varRef(recv, recv === "b.0" ? otherT : setT, loc),
          args,
          type,
          loc,
        };
  const locals: IrLocal[] = [
    { id: "a.0", name: "a", type: setT, mutable: true },
    { id: "b.0", name: "b", type: otherT, mutable: true },
  ];
  let nextLocal = 0;
  /* for (i = 0; i < src.iterCount; i++) if (src.iterLive(i)) { v = src.iterKey(i); <visit(v)> } */
  const loopOver = (src: string, visit: (v: IrExpr) => IrStmt[]): IrStmt => {
    const iId = `i.${nextLocal}`;
    const vId = `v.${nextLocal}`;
    nextLocal += 1;
    locals.push({ id: iId, name: "i", type: F64, mutable: true });
    locals.push({ id: vId, name: "v", type: elem, mutable: false });
    const v = varRef(vId, elem, loc);
    return {
      kind: "for",
      init: { kind: "varDecl", localId: iId, init: numLit(0, loc), loc },
      cond: {
        kind: "bin",
        op: "<",
        left: varRef(iId, F64, loc),
        right: setOp(src, "iterCount", [], F64),
        type: BOOL,
        loc,
      },
      update: {
        kind: "assign",
        localId: iId,
        value: {
          kind: "bin",
          op: "+",
          left: varRef(iId, F64, loc),
          right: numLit(1, loc),
          type: F64,
          loc,
        },
        loc,
      },
      body: [
        {
          kind: "if",
          cond: setOp(src, "iterLive", [varRef(iId, F64, loc)], BOOL),
          then: [
            {
              kind: "varDecl",
              localId: vId,
              init: setOp(src, "iterKey", [varRef(iId, F64, loc)], elem),
              loc,
            },
            ...visit(v),
          ],
          else_: null,
          loc,
        },
      ],
      loc,
    };
  };
  const has = (src: string, v: IrExpr): IrExpr => setOp(src, "has", [v], BOOL);
  const not = (e: IrExpr): IrExpr => ({ kind: "unary", op: "!", operand: e, type: BOOL, loc });
  const addTo = (v: IrExpr): IrStmt => ({
    kind: "exprStmt",
    expr: {
      kind: "setIntrinsic",
      method: "add",
      receiver: varRef("r.0", setT, loc),
      args: [v],
      type: VOID,
      loc,
    },
    loc,
  });
  const addIf = (cond: IrExpr, v: IrExpr): IrStmt[] => [
    { kind: "if", cond, then: [addTo(v)], else_: null, loc },
  ];
  const returnIf = (cond: IrExpr, value: boolean): IrStmt[] => [
    {
      kind: "if",
      cond,
      then: [{ kind: "return", value: boolLit(value, loc), loc }],
      else_: null,
      loc,
    },
  ];
  const body: IrStmt[] = [];
  if (!predicate) {
    locals.push({ id: "r.0", name: "r", type: setT, mutable: false });
    body.push({ kind: "varDecl", localId: "r.0", init: { kind: "setNew", type: setT, loc }, loc });
  }
  switch (method) {
    case "union":
      body.push(loopOver("a.0", (v) => [addTo(v)]));
      body.push(loopOver("b.0", (v) => [addTo(v)]));
      break;
    case "intersection":
      body.push({
        kind: "if",
        cond: {
          kind: "bin",
          op: "<=",
          left: setOp("a.0", "size", [], F64),
          right: setOp("b.0", "size", [], F64),
          type: BOOL,
          loc,
        },
        then: [loopOver("a.0", (v) => addIf(has("b.0", v), v))],
        else_: [loopOver("b.0", (v) => addIf(has("a.0", v), v))],
        loc,
      });
      break;
    case "difference":
      body.push(loopOver("a.0", (v) => addIf(not(has("b.0", v)), v)));
      break;
    case "symmetricDifference":
      body.push(loopOver("a.0", (v) => addIf(not(has("b.0", v)), v)));
      body.push(loopOver("b.0", (v) => addIf(not(has("a.0", v)), v)));
      break;
    case "isSubsetOf":
      body.push(loopOver("a.0", (v) => returnIf(not(has("b.0", v)), false)));
      break;
    case "isSupersetOf":
      body.push(loopOver("b.0", (v) => returnIf(not(has("a.0", v)), false)));
      break;
    case "isDisjointFrom":
      body.push(loopOver("a.0", (v) => returnIf(has("b.0", v), false)));
      break;
    default:
      throw new InternalCompilerError(`lowerer bug: unknown set combine method ${method}`);
  }
  body.push({
    kind: "return",
    value: predicate ? boolLit(true, loc) : varRef("r.0", setT, loc),
    loc,
  });
  return {
    name,
    params: [
      { localId: "a.0", name: "a", type: setT },
      { localId: "b.0", name: "b", type: otherT },
    ],
    returnType: predicate ? BOOL : setT,
    locals,
    body,
    loc,
  };
}

/** Whether a JavaScript source file writes `Set.prototype`: a direct
 * assignment or update of a member, a `delete`, or an install through
 * Object.assign/Object.defineProperty(Object|Properties)/Reflect.set(
 * defineProperty). Such a program makes the constructor's `add` lookup
 * observable (Set([ iterable ]) step 7), so `new Set(seed)` takes the
 * checked-dynamic constructor, which consults the prototype and steps the
 * iterable (and closes it when `add` throws). Every other program keeps the
 * bulk native construction. */

export function jsSourcePatchesSetPrototype(lowerer: Lowerer, node: ts.Node): boolean {
  return jsSourcePatchesCollectionPrototype(lowerer, node, "Set");
}

/** Whether a JavaScript source file writes `<Class>.prototype` for any of
 * the keyed-collection classes: a direct assignment or update of a member, a
 * `delete`, or an install through Object.assign/Object.defineProperty(Object|
 * Properties)/Reflect.set(defineProperty). Such a program makes the
 * constructor's adder lookup observable (Set([ iterable ]) step 7, Map
 * ([ iterable ]) step 8), so `new Set(seed)` / `new Map(seed)` takes the
 * checked-dynamic constructor, which consults the prototype and steps the
 * iterable (and closes it when the adder throws). Every other program keeps
 * the bulk native construction. */
export function jsSourcePatchesCollectionPrototype(
  lowerer: Lowerer,
  node: ts.Node,
  klass: DynCollectionClass,
): boolean {
  const file = ts.getSourceFileOfNode(node);
  if (!isJsSourceFile(file)) return false;
  let cached = lowerer.collectionPrototypePatches.get(file);
  if (cached === undefined) {
    cached = new Map();
    lowerer.collectionPrototypePatches.set(file, cached);
  }
  // Both answers are cached: a file with many constructors that never
  // patches the prototype scans it once, not once per constructor.
  const known = cached.get(klass);
  if (known !== undefined) return known;
  const isPrototype = (expr: ts.Node | undefined): boolean => {
    if (!expr) return false;
    let node: ts.Node = expr;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    return (
      ts.isPropertyAccessExpression(node) &&
      !node.questionDotToken &&
      lowerer.stdlibGlobalMember(node, klass) === "prototype"
    );
  };
  // A write target below or at %Set.prototype%.
  const writesPrototype = (expr: ts.Node): boolean => {
    let node: ts.Node = expr;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      return isPrototype(node.expression);
    return isPrototype(node);
  };
  const installsOnto = (expr: ts.Node): boolean => {
    let node: ts.Node = expr;
    while (ts.isParenthesizedExpression(node)) node = node.expression;
    if (!ts.isCallExpression(node)) return false;
    const callee = node.expression;
    if (!ts.isPropertyAccessExpression(callee)) return false;
    const name = callee.name.text;
    if (
      name !== "assign" &&
      name !== "defineProperty" &&
      name !== "defineProperties" &&
      name !== "set"
    )
      return false;
    const first = node.arguments.nodes[0];
    return !!first && !ts.isSpreadElement(first) && isPrototype(first);
  };
  let patched = false;
  const visit = (child: ts.Node): void => {
    if (patched) return;
    if (
      (ts.isBinaryExpression(child) &&
        ts.isAssignmentOperator(child.operatorToken.kind) &&
        writesPrototype(child.left)) ||
      (ts.isDeleteExpression(child) && writesPrototype(child.expression)) ||
      ((ts.isPrefixUnaryExpression(child) || ts.isPostfixUnaryExpression(child)) &&
        (child.operator === ts.SyntaxKind.PlusPlusToken ||
          child.operator === ts.SyntaxKind.MinusMinusToken) &&
        writesPrototype(child.operand)) ||
      installsOnto(child)
    ) {
      patched = true;
      return;
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(file, visit);
  cached.set(klass, patched);
  return patched;
}

/** A Set seed whose checked-dynamic representation keeps the value the
 * program observes: dynamic values and the scalars, bytes (retained views)
 * and scalar arrays the to-dyn walker boxes without copying identity. */
function dynCollectionsSeedPreservesIdentity(t: IrType): boolean {
  const scalar = (arm: IrType): boolean =>
    arm.kind === "dyn" || arm.kind === "f64" || arm.kind === "string" || arm.kind === "bool";
  if (scalar(t) || t.kind === "bytes") return true;
  return t.kind === "array" && scalar(t.elem);
}

/** `new Set(dyn ?? fallback)` / `new Map(dyn ?? fallback)`: the checked-
 * dynamic left selects the lazy fallback exactly when it is nullish and
 * otherwise seeds from the dynamic iterable. The left lowers once. */
function dynSeedOrFallback(
  lowerer: Lowerer,
  source: IrExpr,
  destination: IrType & { kind: "map" | "set" },
  fallback: () => IrExpr | null,
  loc: SrcLoc,
): IrExpr | null {
  const other = fallback();
  if (!other) return null;
  const saved = lowerer.declareHiddenLocal("%dynSeed", DYN);
  const ref = varRef(saved.id, DYN, loc);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: saved.id, init: source, loc }],
    result: {
      kind: "ternary",
      cond: { kind: "dynTest", test: "nullish", value: ref, type: BOOL, loc },
      then: other,
      else_: dynCollectionSeed(lowerer, ref, destination, loc),
      type: destination,
      loc,
    },
    type: destination,
    loc,
  };
}

/** Consume a Set seed immediately, including optional inherited sets used
 * by compiler tables. Nullish seeds construct empty sets; a lazy fallback
 * consumes its evaluated branch even when it reassigns the source binding. */
export function lowerSetSeedNew(
  lowerer: Lowerer,
  node: ts.Expression,
  setT: IrType & { kind: "set" },
): IrExpr | null {
  if (ts.isSpreadElement(node)) return null;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  const loc = locOf(node);
  const undefinedSeed = lowerStaticallyUndefinedArgument(lowerer, node);
  if (undefinedSeed)
    return defaultAfterUndefined(undefinedSeed, { kind: "setNew", type: setT, loc });
  // A program that patches Set.prototype owns `add`, so the constructor
  // must run it per iterated value instead of bulk-adding the seed. A
  // literal seed is checked at the element type it is built at.
  const literalSeed =
    ts.isArrayLiteralExpression(node) && !node.elements.nodes.some(ts.isSpreadElement);
  const seedIr = literalSeed ? setT.elem : lowerer.mapTypeOf(lowerer.typeOf(node));
  if (
    seedIr &&
    dynCollectionsSeedPreservesIdentity(seedIr) &&
    jsSourcePatchesSetPrototype(lowerer, node)
  ) {
    const constructed: IrExpr = {
      kind: "libCall",
      fn: "dyn.collectionConstruct",
      args: [strLit("Set", loc), lowerer.lowerExprExpecting(node, DYN)],
      type: DYN,
      loc,
    };
    if (setT.elem.kind === "dyn") return { kind: "dynCheck", value: constructed, type: setT, loc };
    // A native Set destination keeps its element ABI: read the values the
    // program's own `add` inserted back and add them in order.
    return {
      kind: "setNew",
      seed: {
        kind: "dynCheck",
        value: { kind: "libCall", fn: "dyn.setValues", args: [constructed], type: DYN, loc },
        type: arrayOf(setT.elem),
        loc,
      },
      type: setT,
      loc,
    };
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    const undefinedLeft = lowerStaticallyUndefinedArgument(lowerer, node.left);
    const fallback = node.right;
    if (undefinedLeft) {
      const selected = lowerSetSeedNew(lowerer, fallback, setT);
      return selected ? defaultAfterUndefined(undefinedLeft, selected) : null;
    }
    const source = lowerer.lowerExpr(node.left);
    if (isUnitType(source.type)) {
      const selected = lowerSetSeedNew(lowerer, fallback, setT);
      return selected ? defaultAfterUndefined(source, selected) : null;
    }
    if (source.type.kind === "dyn")
      return dynSeedOrFallback(
        lowerer,
        source,
        setT,
        () => lowerSetSeedNew(lowerer, fallback, setT),
        loc,
      );
    return setFromSeedValue(lowerer, source, setT, () => lowerSetSeedNew(lowerer, fallback, setT));
  }
  if (ts.isConditionalExpression(node)) {
    const yes = lowerSetSeedNew(lowerer, node.whenTrue, setT);
    const no = lowerSetSeedNew(lowerer, node.whenFalse, setT);
    return yes && no
      ? {
          kind: "ternary",
          cond: lowerer.lowerCondition(node.condition),
          then: yes,
          else_: no,
          type: setT,
          loc,
        }
      : null;
  }
  // Constructor contextual types include Iterable<T>, which has no value
  // representation. Build a literal at the actual Set element ABI instead.
  if (ts.isArrayLiteralExpression(node) && !node.elements.nodes.some(ts.isSpreadElement)) {
    const elems = node.elements.nodes.map((element) =>
      lowerer.lowerCollectionKey(element, setT.elem),
    );
    return {
      kind: "setNew",
      seed: { kind: "arrayLit", elems, type: arrayOf(setT.elem), loc },
      type: setT,
      loc,
    };
  }
  const input = collectionInput(lowerer, node);
  if (input && collectionDestinationMatches(lowerer, input, setT)) {
    const source = lowerCollectionInput(lowerer, input);
    if (source) return ingestCollection(lowerer, input, source, setT, loc);
  }
  const seedType = lowerer.typeOf(node);
  const declared = lowerer.mapTypeOf(seedType);
  const scalar = isPrimitiveCollectionKey(
    setT.elem,
    setT.elem.kind === "union" ? lowerer.unions.get(setT.elem.unionId)?.arms : undefined,
  );
  let source =
    !scalar && (declared?.kind === "array" || declared?.kind === "record")
      ? lowerer.lowerCollectionKey(node, declared, { seed: true })
      : lowerer.lowerExpr(node);
  if (declared?.kind === "string" && setT.elem.kind === "string" && source.type.kind === "dyn") {
    source = lowerer.coerceInto(node, source, STRING);
  }
  if (setT.elem.kind === "dyn" && lowerer.dynConvertible(source.type)) {
    return {
      kind: "dynCheck",
      value: {
        kind: "libCall",
        // Elements are dynamic values either way, so the checked-dynamic
        // constructor costs nothing beyond the patched-prototype protocol.
        fn: jsSourcePatchesSetPrototype(lowerer, node)
          ? "dyn.collectionConstruct"
          : "dyn.nativeSetNew",
        args: jsSourcePatchesSetPrototype(lowerer, node)
          ? [strLit("Set", loc), lowerer.coerceInto(node, source, DYN)]
          : [lowerer.coerceInto(node, source, DYN)],
        type: DYN,
        loc,
      },
      type: setT,
      loc,
    };
  }
  // A declared collection view whose element layout differs from the
  // destination cannot keep element identity, so refuse it rather than let
  // the dynamic seed convert (or fail) at run time. The Map seed refuses the
  // same shape (collection-ingestion's destination check).
  if (input && !collectionDestinationMatches(lowerer, input, setT)) return null;
  if (declared?.kind === "array" && typeEquals(declared.elem, setT.elem)) {
    // Preserve the existing checked scalar-iterable bridge. Reference
    // elements must retain identity and cannot enter via a copying exit.

    if (source.type.kind === "dyn" && scalar) {
      source = lowerer.coerceInto(
        node,
        {
          kind: "libCall",
          fn: "dyn.iterPack",
          args: [source, strLit(ts.getTextOfNode(node), loc)],
          type: DYN,
          loc,
        },
        arrayOf(setT.elem),
      );
    }
  }
  return setFromSeedValue(lowerer, source, setT, () => ({ kind: "setNew", type: setT, loc }));
}

function setFromSeedValue(
  lowerer: Lowerer,
  source: IrExpr,
  setT: IrType & { kind: "set" },
  missing: () => IrExpr | null,
): IrExpr | null {
  const loc = source.loc;
  if (isUnitType(source.type)) {
    const empty = missing();
    return empty ? defaultAfterUndefined(source, empty) : null;
  }
  if (source.type.kind === "union") {
    const unionId = source.type.unionId;
    const arms = lowerer.unions.get(unionId)?.arms;
    if (!arms) return null;
    const slot = lowerer.declareHiddenLocal("%setSeed", source.type);
    const ref = varRef(slot.id, source.type, loc);
    let result: IrExpr | null = null;
    for (let tag = arms.length - 1; tag >= 0; tag--) {
      const arm = arms[tag]!;
      const branch = isUnitType(arm)
        ? missing()
        : setFromSeedValue(
            lowerer,
            {
              kind: "unionNarrow",
              unionId,
              tag,
              value: ref,
              type: arm,
              loc,
            },
            setT,
            missing,
          );
      if (!branch) return null;
      result =
        result === null
          ? branch
          : {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId,
                tag,
                value: ref,
                negated: false,
                type: BOOL,
                loc,
              },
              then: branch,
              else_: result,
              type: setT,
              loc,
            };
    }
    return result
      ? {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: slot.id, init: source, loc }],
          result,
          type: setT,
          loc,
        }
      : null;
  }
  // A generator, or a class whose [Symbol.iterator] is a generator method:
  // the Set takes every value it yields, in order.
  const generator =
    classGeneratorIterable(lowerer, source) ?? (source.type.kind === "generator" ? source : null);
  if (generator) {
    const drained = generatorDrain(lowerer, generator, setT.elem, loc);
    return drained ? { kind: "setNew", seed: drained, type: setT, loc } : null;
  }
  // A checked-dynamic iterable: step the dynamic iterator protocol once and
  // add every value the element type checks into.
  if (source.type.kind === "dyn") return dynCollectionSeed(lowerer, source, setT, loc);
  let seed: IrExpr;
  if (source.type.kind === "set" && typeEquals(source.type, setT)) {
    return { kind: "setIntrinsic", method: "clone", receiver: source, args: [], type: setT, loc };
  } else if (source.type.kind === "string" && setT.elem.kind === "string") {
    seed = strCharsCall(source, loc);
  } else if (source.type.kind === "array" && typeEquals(source.type.elem, setT.elem)) {
    seed = source;
  } else if (
    source.type.kind === "array" &&
    primitiveElement(source.type.elem) &&
    setT.elem.kind === "union" &&
    lowerer.armTag(setT.elem.unionId, UNDEFINED_T) >= 0 &&
    typeEquals(lowerer.stripUndefinedArm(setT.elem), source.type.elem)
  ) {
    // A `(T | undefined)[]` stores T elements: its present undefined
    // elements copy as the Set's undefined.
    seed = lowerer.coerceToExpected(source, arrayOf(setT.elem));
    if (!typeEquals(seed.type, arrayOf(setT.elem))) return null;
  } else if (source.type.kind === "record") {
    const shape = lowerer.shapes.get(source.type.shapeId);
    if (!shape?.tuple || !shape.fields.every((field) => typeEquals(field.type, setT.elem)))
      return null;
    const arrayT: IrType & { kind: "array" } = { kind: "array", elem: setT.elem };
    const helper = lowerer.tupleArrayWidthHelper(source.type.shapeId, arrayT, loc);
    if (!helper) return null;
    seed = { kind: "call", callee: helper, args: [source], type: arrayT, loc };
  } else return null;
  return { kind: "setNew", seed, type: setT, loc };
}

/** Consume supported Map seeds: matching Maps and tuple arrays, plus
 * nullish values that construct an empty Map. Conditional/nullish seeds
 * select one lazy branch without representing a first-class iterable.
 * Copy loops preserve entry order and stored reference identities. */
export function lowerMapSeedNew(
  lowerer: Lowerer,
  argNode: ts.Expression,
  mapT: IrType & { kind: "map" },
): IrExpr | null {
  if (ts.isSpreadElement(argNode)) return null;
  // A JavaScript source that patches Map.prototype owns `set`, so the
  // constructor must run it per iterated entry instead of bulk-inserting the
  // seed (Map ( [ iterable ] ), step 8), and close the iterator when it
  // throws. The checked-dynamic constructor does that and returns the map it
  // built; a native key/value layout then re-seeds from the entries the
  // program's own `set` inserted, in order.
  if (
    isJsSourceFile(ts.getSourceFileOfNode(argNode)) &&
    jsSourcePatchesCollectionPrototype(lowerer, argNode, "Map")
  ) {
    const loc = locOf(argNode);
    const constructed: IrExpr = {
      kind: "libCall",
      fn: "dyn.collectionConstruct",
      args: [strLit("Map", loc), lowerer.lowerExprExpecting(argNode, DYN)],
      type: DYN,
      loc,
    };
    if (mapT.key.kind === "dyn" && mapT.value.kind === "dyn")
      return { kind: "dynCheck", value: constructed, type: mapT, loc };
    return mapFromSeedValue(lowerer, constructed, mapT);
  }
  const empty = lowerer.emptyCollectionFor(argNode, mapT);
  if (empty) return empty;
  while (ts.isParenthesizedExpression(argNode)) argNode = argNode.expression;
  // A constructor consumes either iterable branch immediately. It does
  // not need a first-class Map|array representation for `cached ?? []`.
  // Snapshot the left before the lazy fallback can mutate its binding.
  if (
    ts.isBinaryExpression(argNode) &&
    argNode.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    const source = lowerer.lowerExpr(argNode.left);
    if (isUnitType(source.type)) {
      const fallback = lowerMapSeedNew(lowerer, argNode.right, mapT);
      return fallback ? defaultAfterUndefined(source, fallback) : null;
    }
    if (source.type.kind === "dyn")
      return dynSeedOrFallback(
        lowerer,
        source,
        mapT,
        () => lowerMapSeedNew(lowerer, argNode.right, mapT),
        locOf(argNode),
      );
    if (source.type.kind !== "union") return mapFromSeedValue(lowerer, source, mapT);
    const arms = lowerer.unions.get(source.type.unionId)?.arms;
    if (!arms) return null;
    const loc = locOf(argNode);
    const saved = lowerer.declareHiddenLocal("%mapSeed", source.type);
    const ref = varRef(saved.id, source.type, loc);
    let result: IrExpr | null = null;
    for (let tag = arms.length - 1; tag >= 0; tag--) {
      const arm = arms[tag]!;
      const branch = isUnitType(arm)
        ? lowerMapSeedNew(lowerer, argNode.right, mapT)
        : mapFromSeedValue(
            lowerer,
            { kind: "unionNarrow", unionId: source.type.unionId, tag, value: ref, type: arm, loc },
            mapT,
          );
      if (!branch) return null;
      result =
        result === null
          ? branch
          : {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId: source.type.unionId,
                tag,
                value: ref,
                negated: false,
                type: BOOL,
                loc,
              },
              then: branch,
              else_: result,
              type: mapT,
              loc,
            };
    }
    return result
      ? {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: saved.id, init: source, loc }],
          result,
          type: mapT,
          loc,
        }
      : null;
  }
  if (ts.isConditionalExpression(argNode)) {
    const yes = lowerMapSeedNew(lowerer, argNode.whenTrue, mapT);
    const no = lowerMapSeedNew(lowerer, argNode.whenFalse, mapT);
    return yes && no
      ? {
          kind: "ternary",
          cond: lowerer.lowerCondition(argNode.condition),
          then: yes,
          else_: no,
          type: mapT,
          loc: locOf(argNode),
        }
      : null;
  }
  if (ts.isArrayLiteralExpression(argNode)) {
    if (
      isJsSourceFile(ts.getSourceFileOfNode(argNode)) &&
      argNode.elements.nodes.some((entry) => !ts.isArrayLiteralExpression(entry))
    ) {
      return mapFromSeedValue(lowerer, lowerer.lowerExprExpecting(argNode, DYN), mapT);
    }
    const tuple: IrType & { kind: "record" } = {
      kind: "record",
      shapeId: lowerer.shapes.intern(
        [
          { name: "0", type: mapT.key },
          { name: "1", type: mapT.value },
        ],
        true,
      ),
    };
    return mapFromSeedValue(
      lowerer,
      lowerer.lowerArrayLiteral(argNode, { kind: "array", elem: tuple }),
      mapT,
    );
  }
  // new Map(sp) / new Map(sp.entries()): the checked-dynamic view's live
  // pairs seed the map in order, and so do a MIMEParams's entries.
  if (isSearchParamsIterable(lowerer, argNode) || isMimeParamsIterable(lowerer, argNode)) {
    return mapFromSeedValue(lowerer, lowerer.lowerExprExpecting(argNode, DYN), mapT);
  }
  const input = collectionInput(lowerer, argNode);
  if (input) {
    if (!collectionDestinationMatches(lowerer, input, mapT)) return null;
    const source = lowerCollectionInput(lowerer, input);
    if (source) return ingestCollection(lowerer, input, source, mapT, locOf(argNode));
  }
  const seed = lowerer.lowerExpr(argNode);
  return mapFromSeedValue(lowerer, seed, mapT);
}

export function mapFromSeedValue(
  lowerer: Lowerer,
  seed: IrExpr,
  mapT: IrType & { kind: "map" },
): IrExpr | null {
  const loc = seed.loc;
  if (isUnitType(seed.type)) {
    return defaultAfterUndefined(seed, { kind: "mapNew", type: mapT, loc });
  }
  if (seed.type.kind === "union") {
    const arms = lowerer.unions.get(seed.type.unionId)?.arms;
    if (!arms) return null;
    const saved = lowerer.declareHiddenLocal("%mapSeed", seed.type);
    const ref = varRef(saved.id, seed.type, loc);
    let result: IrExpr | null = null;
    for (let tag = arms.length - 1; tag >= 0; tag--) {
      const arm = arms[tag]!;
      const branch: IrExpr | null = isUnitType(arm)
        ? { kind: "mapNew", type: mapT, loc }
        : mapFromSeedValue(
            lowerer,
            { kind: "unionNarrow", unionId: seed.type.unionId, tag, value: ref, type: arm, loc },
            mapT,
          );
      if (!branch) return null;
      result =
        result === null
          ? branch
          : {
              kind: "ternary",
              cond: {
                kind: "unionIsTag",
                unionId: seed.type.unionId,
                tag,
                value: ref,
                negated: false,
                type: BOOL,
                loc,
              },
              then: branch,
              else_: result,
              type: mapT,
              loc,
            };
    }
    return result
      ? {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: saved.id, init: seed, loc }],
          result,
          type: mapT,
          loc,
        }
      : null;
  }
  // A generator of entries, or a class whose [Symbol.iterator] is one: the
  // Map takes every [key, value] pair it yields, in order.
  const generator =
    classGeneratorIterable(lowerer, seed) ?? (seed.type.kind === "generator" ? seed : null);
  if (generator) {
    const entry: IrType = {
      kind: "record",
      shapeId: lowerer.shapes.intern(
        [
          { name: "0", type: mapT.key },
          { name: "1", type: mapT.value },
        ],
        true,
      ),
    };
    const drained = generatorDrain(lowerer, generator, entry, loc);
    return drained ? mapFromSeedValue(lowerer, drained, mapT) : null;
  }
  // A Set of [key, value] pairs walks its values like a generator of them.
  if (seed.type.kind === "set" && seed.type.elem.kind === "record") {
    const walk = lowerCollectionIteratorValue(
      lowerer,
      seed,
      "values",
      { kind: "generator", yieldT: seed.type.elem, retT: VOID, nextT: UNDEFINED_T },
      loc,
    );
    if (walk) return mapFromSeedValue(lowerer, walk, mapT);
    if (!collectionMemberGranted(lowerer, "Set", "values")) return null;
    // An own `values` member keeps the indexed walk from opening its native
    // cursor; the set's default iterator is still the builtin one, so the
    // boxed set seeds the map through the iterator protocol.
    return dynCollectionSeed(lowerer, lowerer.coerceToExpected(seed, DYN), mapT, loc);
  }
  if (seed.type.kind === "map") {
    if (!typeEquals(seed.type, mapT)) return null;
    return { kind: "mapIntrinsic", method: "clone", receiver: seed, args: [], type: mapT, loc };
  }

  // A checked-dynamic iterable: step the dynamic iterator protocol once and
  // set every entry's checked key and value into native storage.
  if (seed.type.kind === "dyn") return dynCollectionSeed(lowerer, seed, mapT, loc);

  if (
    seed.type.kind === "array" &&
    !(seed.type.elem.kind === "record" && lowerer.shapes.get(seed.type.elem.shapeId)?.tuple)
  ) {
    const key = `checked-seed:${typeKey(mapT)}`;
    let name = lowerer.mapHofHelpers.get(key);
    if (!name) {
      name = keyedHelperName(lowerer, "%map.checkedSeed", key);
      lowerer.mapHofHelpers.set(key, name);
      const source = varRef("source.0", DYN, loc);
      const entries = varRef("entries.0", DYN, loc);
      const entry = varRef("entry.0", DYN, loc);
      const target = varRef("target.0", mapT, loc);
      const keyValue = varRef("key.0", DYN, loc);
      const itemValue = varRef("value.0", DYN, loc);
      const checked = (value: IrExpr, type: IrType): IrExpr =>
        type.kind === "dyn" ? value : { kind: "dynCheck", value, type, loc };
      lowerer.liftedFns.push({
        name,
        params: [{ localId: "source.0", name: "source", type: DYN }],
        returnType: mapT,
        locals: [
          { id: "source.0", name: "source", type: DYN, mutable: false },
          { id: "entries.0", name: "entries", type: DYN, mutable: false },
          { id: "entry.0", name: "entry", type: DYN, mutable: false },
          { id: "key.0", name: "key", type: DYN, mutable: false },
          { id: "value.0", name: "value", type: DYN, mutable: false },
          { id: "target.0", name: "target", type: mapT, mutable: false },
          { id: "i.0", name: "i", type: F64, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "target.0", init: { kind: "mapNew", type: mapT, loc }, loc },
          {
            kind: "varDecl",
            localId: "entries.0",
            init: { kind: "libCall", fn: "dyn.mapSeedEntries", args: [source], type: DYN, loc },
            loc,
          },
          countedFor(
            loc,
            { kind: "libCall", fn: "dyn.arrLen", args: [entries], type: F64, loc },
            () => [
              {
                kind: "varDecl",
                localId: "entry.0",
                init: {
                  kind: "libCall",
                  fn: "dyn.mapSeedEntry",
                  args: [
                    {
                      kind: "libCall",
                      fn: "dyn.arrAt",
                      args: [entries, varRef("i.0", F64, loc)],
                      type: DYN,
                      loc,
                    },
                  ],
                  type: DYN,
                  loc,
                },
                loc,
              },
              {
                kind: "varDecl",
                localId: "key.0",
                init: { kind: "dynKeyGet", value: entry, key: strLit("0", loc), type: DYN, loc },
                loc,
              },
              {
                kind: "varDecl",
                localId: "value.0",
                init: { kind: "dynKeyGet", value: entry, key: strLit("1", loc), type: DYN, loc },
                loc,
              },
              {
                kind: "exprStmt",
                expr: {
                  kind: "mapIntrinsic",
                  method: "set",
                  receiver: target,
                  args: [checked(keyValue, mapT.key), checked(itemValue, mapT.value)],
                  type: VOID,
                  loc,
                },
                loc,
              },
            ],
          ),
          { kind: "return", value: target, loc },
        ],
        loc,
      });
    }
    const source: IrExpr = { kind: "dynFrom", value: seed, type: DYN, loc };
    return { kind: "call", callee: name, args: [source], type: mapT, loc };
  }
  if (seed.type.kind !== "array" || seed.type.elem.kind !== "record") return null;
  const elem = seed.type.elem;
  const shape = lowerer.shapes.get(elem.shapeId);
  if (!shape?.tuple || shape.fields.length !== 2) return null;
  const kT = shape.fields.find((f) => f.name === "0")!.type;
  const vT = shape.fields.find((f) => f.name === "1")!.type;
  // A destination slot the program types `unknown` holds checked-dynamic
  // values, and `set(key, value)` boxes the entry's own value into that slot.
  // A seed whose tuple slots differ only in such a slot therefore converts
  // the same way: box the field, one entry at a time. Any other difference is
  // a different typed reference layout, which cannot be re-laid-out without
  // copying the object, and stays refused.
  const keyBoxing: SlotBoxing | null = typeEquals(kT, mapT.key)
    ? "none"
    : dynSlotBoxing(lowerer, kT, mapT.key);
  const valueBoxing: SlotBoxing | null = typeEquals(vT, mapT.value)
    ? "none"
    : dynSlotBoxing(lowerer, vT, mapT.value);
  if (keyBoxing === null || valueBoxing === null) return null;
  const key = `seed:${typeKey(mapT.key)}:${typeKey(mapT.value)}:${elem.shapeId}`;
  let helper = lowerer.mapHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%map.seed", key);
    lowerer.mapHofHelpers.set(key, helper);
    lowerer.liftedFns.push(
      buildMapSeedFn(lowerer, mapT, helper, seed.type, elem, kT, vT, loc, keyBoxing, valueBoxing),
    );
  }
  return { kind: "call", callee: helper, args: [seed], type: mapT, loc };
}

/** How one tuple field enters a destination slot: read straight across, box
 * a copy (a primitive into a checked-dynamic slot), or box live (a
 * reference the collection hands back again). */
type SlotBoxing = "none" | "copy" | "live" | "namespace";

/** How a seed's own slot value enters a destination slot typed `unknown`.
 * A record, array or byte view boxes live: the collection exposes the stored
 * reference, and `set` keeps it, so the map's value IS the seeded object. An
 * Error snapshots its mutable fields on the way into checked storage, which
 * the slot would hand back as a different object, so the seed refuses
 * instead — the same boundary `set` draws for a checked collection slot. */
function dynSlotBoxing(lowerer: Lowerer, from: IrType, to: IrType): SlotBoxing | null {
  if (to.kind !== "dyn") return null;
  // A module namespace boxes as the runtime's namespace object, the same
  // value `const u: unknown = ns` builds — `dynFrom` has no arm for it.
  if (from.kind === "moduleNs")
    return from.moduleId.startsWith("file:") || from.moduleId.startsWith("builtin:")
      ? "namespace"
      : null;
  // Any other value with no checked-dynamic form (a generator, a handle)
  // cannot enter the slot at all: `dynFrom` would stop the compiler, so the
  // seed refuses here, before any lowering, like every other unsupported
  // seed.
  if (!lowerer.dynConvertible(from)) return null;
  const copiesReference = (type: IrType): boolean =>
    (type.kind === "object" &&
      (RUNTIME_ERROR_CLASSES.has(type.className) ||
        lowerer.isSubclassOf(type.className, "%Error"))) ||
    (type.kind === "union" &&
      (lowerer.unions.get(type.unionId)?.arms.some(copiesReference) ?? false));
  if (copiesReference(from)) return null;
  const hasLiveReference = (type: IrType): boolean =>
    type.kind === "record" ||
    type.kind === "array" ||
    type.kind === "bytes" ||
    (type.kind === "union" &&
      (lowerer.unions.get(type.unionId)?.arms.some(hasLiveReference) ?? false));
  return hasLiveReference(from) ? "live" : "copy";
}

/** The seeding loop, from existing IR nodes:
 *
 *   m = new Map();
 *   for (i = 0; i < a.length; i++) { e = a[i]; m.set(e[0], e[1]); }
 *   return m;
 *
 * No user code runs mid-loop (keys/values are plain reads), so the length
 * read's freshness is unobservable — it re-reads anyway, matching the
 * array iterator `new Map(arr)` drains in JS. */
function buildMapSeedFn(
  lowerer: Lowerer,
  mapT: IrType & { kind: "map" },
  name: string,
  arrT: IrType & { kind: "array" },
  tupleT: IrType & { kind: "record" },
  kT: IrType,
  vT: IrType,
  loc: SrcLoc,
  keyBoxing: SlotBoxing = "none",
  valueBoxing: SlotBoxing = "none",
): IrFunction {
  const e = varRef("e.0", tupleT, loc);
  // A slot the destination holds checked-dynamic takes the tuple's own value
  // boxed, as `set(key, value)` boxes it; the other slots read straight
  // across. A reference the slot hands back again boxes live, so the map's
  // value IS the seeded object.
  const field = (name: "0" | "1", type: IrType, boxing: SlotBoxing): IrExpr => {
    const read: IrExpr = {
      kind: "recordGet",
      obj: e,
      shapeId: tupleT.shapeId,
      field: name,
      type,
      loc,
    };
    if (boxing === "none") return read;
    if (boxing === "namespace") {
      const boxed = lowerer.moduleNamespaceDyn(
        read as IrExpr & { type: IrType & { kind: "moduleNs" } },
      );
      if (boxed === null)
        throw new InternalCompilerError("map seed: module namespace with no checked-dynamic form");
      return boxed;
    }
    return boxing === "live"
      ? { kind: "dynFrom", value: read, type: DYN, loc, liveRef: true }
      : { kind: "dynFrom", value: read, type: DYN, loc };
  };
  const body: IrStmt[] = [
    { kind: "varDecl", localId: "m.0", init: { kind: "mapNew", type: mapT, loc }, loc },
    countedFor(
      loc,
      {
        kind: "arrIntrinsic",
        method: "length",
        receiver: varRef("a.0", arrT, loc),
        args: [],
        type: F64,
        loc,
      },
      () => [
        { kind: "varDecl", localId: "e.0", init: arrayElementRead(arrT, tupleT, loc), loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "mapIntrinsic",
            method: "set",
            receiver: varRef("m.0", mapT, loc),
            args: [field("0", kT, keyBoxing), field("1", vT, valueBoxing)],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
    ),
    { kind: "return", value: varRef("m.0", mapT, loc), loc },
  ];
  return {
    name,
    params: [{ localId: "a.0", name: "a", type: arrT }],
    returnType: mapT,
    locals: [
      { id: "a.0", name: "a", type: arrT, mutable: true },
      { id: "m.0", name: "m", type: mapT, mutable: false },
      { id: "i.0", name: "i", type: F64, mutable: true },
      { id: "e.0", name: "e", type: tupleT, mutable: false },
    ],
    body,
    loc,
  };
}

/** The optional thisArg of a `forEach(callback, thisArg)` call, lowered as
 * the checked-dynamic value the helper passes as the callback's call-site
 * receiver. Null when the call has none, which keeps the two-slot helper
 * frame and the callback's ambient `this`, exactly as before. */
function collectionForEachThisArg(lowerer: Lowerer, call: ts.CallExpression): IrExpr | null {
  const node = call.arguments.nodes[1];
  return node === undefined ? null : lowerer.lowerExprExpecting(node, DYN);
}

/** Map and Set forEach share live iteration and exception cleanup. Preserve
 * Map's (value, key) reads and Set's repeated value argument; neither reads
 * an entry that the callback's declared arity does not consume. iterCount is
 * read on every loop condition so appended entries are visited. iterLive
 * skips deletions, and finally restores iteration depth even when a callback
 * throws or recursively iterates the same collection. */
function buildCollectionForEachFn(
  name: string,
  collectionT: IrType & ({ kind: "map" } | { kind: "set" }),
  arity: number,
  fnRet: IrType,
  loc: SrcLoc,
  withThis = false,
): IrFunction {
  const valueT = collectionT.kind === "map" ? collectionT.value : collectionT.elem;
  const fnT = funcOf(
    collectionT.kind === "map"
      ? arity === 0
        ? []
        : arity === 1
          ? [valueT]
          : [valueT, collectionT.key]
      : Array.from({ length: arity }, () => valueT),
    fnRet,
  );
  const receiver = varRef("m.0", collectionT, loc);
  const index = varRef("i.0", F64, loc);
  const iter = (
    method: "iterCount" | "iterLive" | "iterKey" | "iterEnter" | "iterExit",
    args: IrExpr[],
    type: IrType,
  ): IrExpr =>
    collectionT.kind === "map"
      ? { kind: "mapIntrinsic", method, receiver, args, type, loc }
      : { kind: "setIntrinsic", method, receiver, args, type, loc };
  const locals: IrLocal[] = [
    { id: "m.0", name: "m", type: collectionT, mutable: true },
    { id: "f.0", name: "f", type: fnT, mutable: true },
    { id: "i.0", name: "i", type: F64, mutable: true },
  ];
  const params: IrParam[] = [
    { localId: "m.0", name: "m", type: collectionT },
    { localId: "f.0", name: "f", type: fnT },
  ];
  if (withThis) {
    locals.push({ id: "t.0", name: "t", type: DYN, mutable: false });
    params.push({ localId: "t.0", name: "t", type: DYN });
  }
  const visitBody: IrStmt[] = [];
  const callArgs: IrExpr[] = [];
  if (arity >= 1) {
    locals.push({ id: "v.0", name: "v", type: valueT, mutable: false });
    visitBody.push({
      kind: "varDecl",
      localId: "v.0",
      init:
        collectionT.kind === "map"
          ? {
              kind: "mapIntrinsic",
              method: "iterValue",
              receiver,
              args: [index],
              type: valueT,
              loc,
            }
          : iter("iterKey", [index], valueT),
      loc,
    });
    const valueArity = collectionT.kind === "map" ? 1 : arity;
    for (let i = 0; i < valueArity; i++) callArgs.push(varRef("v.0", valueT, loc));
  }
  if (collectionT.kind === "map" && arity === 2) {
    locals.push({ id: "k.0", name: "k", type: collectionT.key, mutable: false });
    visitBody.push({
      kind: "varDecl",
      localId: "k.0",
      init: iter("iterKey", [index], collectionT.key),
      loc,
    });
    callArgs.push(varRef("k.0", collectionT.key, loc));
  }
  visitBody.push({
    kind: "exprStmt",
    expr: {
      kind: "callValue",
      callee: varRef("f.0", fnT, loc),
      args: callArgs,
      ...(withThis ? { receiver: varRef("t.0", DYN, loc) as IrExpr } : {}),
      type: fnRet,
      loc,
    },
    loc,
  });
  const loop = countedFor(loc, iter("iterCount", [], F64), () => [
    { kind: "if", cond: iter("iterLive", [index], BOOL), then: visitBody, else_: null, loc },
  ]);
  return {
    name,
    params,
    returnType: VOID,
    locals,
    body: [
      { kind: "exprStmt", expr: iter("iterEnter", [], VOID), loc },
      {
        kind: "tryCatch",
        tryBody: [loop],
        catchBody: null,
        catchLocalId: null,
        finallyBody: [{ kind: "exprStmt", expr: iter("iterExit", [], VOID), loc }],
        loc,
      },
    ],
    loc,
  };
}

/** super(...) in a class declared `extends Map`: build the hidden map from
 * the supported constructor seeds. Arguments after the first are evaluated
 * and ignored, as the Map constructor ignores them. */
export function mapSuperCall(
  lowerer: Lowerer,
  info: ClassInfo,
  thisRef: IrExpr,
  args: readonly ts.Expression[],
  superNode: ts.Node,
  loc: SrcLoc,
): IrStmt[] {
  const storage = info.extendsMap!;
  const mapT: IrType & { kind: "map" } = { kind: "map", key: storage.key, value: storage.value };
  if (args.some(ts.isSpreadElement))
    lowerer.unsupported("SC1090", superNode, "spreading super arguments into the Map constructor");
  const first = args[0];
  // The Map constructor adds a seed's entries with `this.set`, the
  // receiver's method (Map ( [ iterable ] ) step 8): a class that overrides
  // set, or has a subclass that does, runs that override during super()
  // before its own field initializers exist. The hidden-slot seed cannot
  // reproduce that dispatch, so keep the honest refusal.
  if (first !== undefined && mapSeedDispatchesToOverride(lowerer, info))
    lowerer.unsupported(
      "SC1090",
      superNode,
      "a seeded super(...) in a class (or a subclass of it) that declares set() (Node's Map constructor calls the receiver's set for every entry; call super() and then this.set for each entry yourself)",
    );
  const seed =
    first === undefined
      ? { kind: "mapNew" as const, type: mapT, loc }
      : lowerMapSeedNew(lowerer, first, mapT);
  if (seed === null)
    lowerer.unsupported(
      "SC1090",
      superNode,
      "super(arguments) of a class that extends Map (supported seeds: an array of [key, value] pairs, a [K, V][] value, a matching collection or its iterator, or null/undefined)",
    );
  const stmts: IrStmt[] = [];
  // Node evaluates every constructor argument, even the ones Map ignores.
  for (const extra of args.slice(1)) {
    stmts.push({ kind: "exprStmt", expr: lowerer.lowerExpr(extra), loc });
  }
  stmts.push({
    kind: "fieldSet",
    obj: thisRef,
    className: info.def.name,
    field: MAP_STORE_FIELD,
    value: seed,
    loc,
  });
  return stmts;
}

/** Whether a Map subclass's seeded super() would dispatch to an overridden
 * `set`: the class chain or any known subclass declares one. */
function mapSeedDispatchesToOverride(lowerer: Lowerer, info: ClassInfo): boolean {
  const declaresSet = (cls: ClassInfo): boolean =>
    cls.methods.has("set") || cls.genericMethods?.has("set") === true;
  for (let c: ClassInfo | null = info; c; c = c.base) if (declaresSet(c)) return true;
  for (const other of lowerer.classes.values()) {
    if (other === info) continue;
    for (let c: ClassInfo | null = other; c; c = c.base) {
      if (c !== info) continue;
      if (declaresSet(other)) return true;
      break;
    }
  }
  return false;
}
