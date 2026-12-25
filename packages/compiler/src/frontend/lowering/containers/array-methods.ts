import { keyedHelperName } from "../stable-names.js";
import { freshElementSpreadSource, liftedFreshSpread } from "../coercions/fresh-spread.js";
import { lowerArrayIteratorValue } from "../iterator-adapters.js";
import { identityPreservingWidening } from "../coercions/identity.js";
import { arrayConcatHelper } from "./array-concat.js";
import {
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
import {
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  arrayOf,
  canDynCheckTo,
  isRefCounted,
  isUnitType,
  sortArms,
  typeEquals,
} from "../../../ir/ir.js";
import { ARRAY_METHODS } from "../surfaces.js";
import { tryLowerExpression } from "../expressions/try-lower-expression.js";
import { isSafeToRepeat } from "../expressions/evaluation-safety.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { isValueListChain, lowerDynDispatchMethodCall } from "../lower-calls.js";
import {
  arrayIndexPresent,
  arrayValueRead,
  arrayValueStore,
  arrayValueType,
  elementPlaceholder,
  insertedValues,
  optionalElementValue,
  optionalSlotValue,
  primitiveElement,
  unionArmsView,
  unionTupleJoin,
} from "../array-values.js";
import { typeKey } from "../../type-mapper.js";
import {
  defaultAfterUndefined,
  lowerPositionArgument,
  lowerStaticallyUndefinedArgument,
  positionNumber,
} from "../optional-arguments.js";
import { lowerArrayCopyWithin, lowerArrayFill } from "../array-indexed-mutation.js";
import { checkedIteratorPack, widenedIterableType } from "../expressions/array-literals.js";
import { notIterableSpelling } from "../iterable-spelling.js";
import {
  lowerArrayUnionHofCall,
  lowerArraySortCall,
  lowerArrayHofCall,
  lowerArrayFindLikeCall,
  lowerArrayFlatMapCall,
  lowerArrayReduceCall,
  lowerTupleForEachCall,
  lowerTuplePredicateCall,
  lowerTupleReduceCall,
} from "./array-callbacks.js";
import {
  lowerArraySpreadItems,
  lowerArrayValueItems,
  widenArraySpread,
} from "./array-construction.js";
import { arrayLengthDeclaration } from "./array-iteration.js";
import {
  lowerArrayCallback,
  arrayCallbackNeedsDynamicView,
  callbackArrayElement,
  requireProducedArrayElement,
} from "./callback-arguments.js";

/** `a.push(v, ...)` where some argument is a runtime-optional read of the
 * element type (an unchecked array read or a hole-observing iteration
 * binding). Every argument evaluates before the first append; a present
 * value takes the ordinary push (and its inline dense fast path), while a
 * missing one appends a present-undefined slot at the current length,
 * exactly what Node stores. The result is the final length. Pure
 * receivers and arguments are repeated instead of copied into temporaries:
 * appends run no user code, so repeated reads observe the same values. */
function lowerOptionalArrayPush(
  lowerer: Lowerer,
  receiver: IrExpr,
  values: IrExpr[],
  elem: IrType,
  loc: SrcLoc,
): IrExpr {
  const stmts: IrStmt[] = [];
  const pure = isSafeToRepeat(receiver) && values.every(isSafeToRepeat);
  const stable = (value: IrExpr, name: string): IrExpr => {
    if (pure) return value;
    const temp = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: temp.id, init: value, loc });
    return varRef(temp.id, value.type, loc);
  };
  const target = stable(receiver, "%pushTarget");
  const args = values.map((value) => stable(value, "%pushValue"));
  const length = (): IrExpr => ({
    kind: "arrIntrinsic",
    method: "length",
    receiver: target,
    args: [],
    type: F64,
    loc,
  });
  const push = (value: IrExpr): IrStmt => ({
    kind: "exprStmt",
    expr: { kind: "arrIntrinsic", method: "push", receiver: target, args: [value], type: F64, loc },
    loc,
  });
  for (const value of args) {
    if (value.type.kind === "union" && lowerer.runtimeOptionalWidening(value.type, elem) !== null) {
      const unionId = value.type.unionId;
      stmts.push({
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId,
          tag: lowerer.armTag(unionId, UNDEFINED_T),
          negated: false,
          value,
          type: BOOL,
          loc,
        },
        then: [{ kind: "arraySetUndefined", arr: target, index: length(), loc }],
        else_: [push(lowerer.coerceToExpected(value, elem))],
        loc,
      });
    } else {
      stmts.push(push(lowerer.coerceToExpected(value, elem)));
    }
  }
  return { kind: "seqExpr", stmts, result: length(), type: F64, loc };
}

/** The checker type of `node` admits undefined. */
function checkerTypeAdmitsUndefined(lowerer: Lowerer, node: ts.Expression): boolean {
  const type = lowerer.typeOf(node);
  return (type.isUnionType() ? ts.constituentTypes(type) : [type]).some(
    (part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0,
  );
}

/** `a.splice(start, count, v)` where v may hold undefined at run time.
 * Receiver, start, count, and v evaluate once, in order; a present v is
 * inserted as a plain element literal (which a statement-position splice
 * then inserts without any temporary array), a missing one through the
 * present-undefined item array. Both arms return the removed elements. */
function lowerOptionalSpliceItem(
  lowerer: Lowerer,
  receiver: IrExpr,
  positions: IrExpr[],
  value: IrExpr,
  elem: IrType,
  arrType: IrType & { kind: "array" },
  loc: SrcLoc,
): IrExpr {
  const stmts: IrStmt[] = [];
  const repeatable = (e: IrExpr): boolean => e.kind === "numLit" || isSafeToRepeat(e);
  const pure = repeatable(receiver) && positions.every(repeatable) && repeatable(value);
  const stable = (e: IrExpr, name: string): IrExpr => {
    if (pure) return e;
    const temp = lowerer.declareHiddenLocal(name, e.type);
    stmts.push({ kind: "varDecl", localId: temp.id, init: e, loc });
    return varRef(temp.id, e.type, loc);
  };
  const target = stable(receiver, "%spliceTarget");
  const bounds = positions.map((position) => stable(position, "%splicePosition"));
  const item = stable(value, "%spliceValue");
  if (item.type.kind !== "union")
    throw new InternalCompilerError("runtime-optional splice item is not a union");
  const splice = (items: IrExpr): IrExpr => ({
    kind: "arrIntrinsic",
    method: "spliceInsert",
    receiver: target,
    args: [...bounds, items],
    type: arrType,
    loc,
  });
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "ternary",
      cond: {
        kind: "unionIsTag",
        unionId: item.type.unionId,
        tag: lowerer.armTag(item.type.unionId, UNDEFINED_T),
        negated: false,
        value: item,
        type: BOOL,
        loc,
      },
      then: splice(lowerArrayValueItems(lowerer, [item], elem, arrType, loc)),
      else_: splice({
        kind: "arrayLit",
        elems: [lowerer.coerceToExpected(item, elem)],
        type: arrType,
        loc,
      }),
      type: arrType,
      loc,
    },
    type: arrType,
    loc,
  };
}

function primitivePositionType(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "union") {
    return (
      lowerer.unions.get(type.unionId)?.arms.every((arm) => primitivePositionType(lowerer, arm)) ??
      false
    );
  }
  return (
    type.kind === "f64" ||
    type.kind === "string" ||
    type.kind === "bool" ||
    type.kind === "nullT" ||
    type.kind === "undefinedT"
  );
}

function lowerArrayPosition(
  lowerer: Lowerer,
  node: ts.Expression | undefined,
  defaultValue: IrExpr,
  subject: string,
): IrExpr {
  if (!node) return defaultValue;
  if (ts.isSpreadElement(node)) lowerer.noLowering(`${subject} with a spread argument`, node);
  const value = lowerPositionArgument(lowerer, node, defaultValue);
  if (!primitivePositionType(lowerer, value.type)) {
    lowerer.noLowering(`${subject} of '${lowerer.fmt(value.type)}' values`, node);
  }
  const loc = locOf(node);
  const local = lowerer.declareHiddenLocal("%arrayPosition", value.type);
  const ref = varRef(local.id, value.type, loc);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
    result: positionNumber(lowerer, ref, defaultValue, node, subject),
    type: F64,
    loc,
  };
}

/** `receiver.join(node)`: the separator defaults to "," for an absent or
 * undefined argument and is ToString of anything else. */
function lowerArrayJoin(
  lowerer: Lowerer,
  receiver: IrExpr,
  node: ts.Expression | undefined,
  loc: SrcLoc,
): IrExpr {
  const join = (sep: IrExpr): IrExpr => arrayJoin(receiver, sep, loc);
  const comma = strLit(",", loc);
  if (!node) return join(comma);
  const undefinedValue = lowerStaticallyUndefinedArgument(lowerer, node);
  if (undefinedValue) return join(defaultAfterUndefined(undefinedValue, comma));
  const value = lowerer.lowerExpr(node);
  if (value.type.kind === "nullT") return join(defaultAfterUndefined(value, strLit("null", loc)));
  const ternary = (cond: IrExpr, else_: IrExpr): IrExpr => ({
    kind: "ternary",
    cond,
    then: comma,
    else_,
    type: STRING,
    loc,
  });
  // The separator from its value: "," for the undefined value, ToString of
  // anything else (null prints "null", a symbol throws the catchable
  // TypeError).
  let separatorOf = (ref: IrExpr): IrExpr => lowerer.ensureString(ref, node);
  let held = false;
  if (value.type.kind === "union") {
    const unionId = value.type.unionId;
    const undefinedTag = lowerer.armTag(unionId, UNDEFINED_T);
    if (undefinedTag >= 0) {
      held = true;
      separatorOf = (ref) =>
        ternary(
          {
            kind: "unionIsTag",
            unionId,
            tag: undefinedTag,
            value: ref,
            negated: false,
            type: BOOL,
            loc,
          },
          lowerer.ensureString(ref, node),
        );
    }
  } else if (value.type.kind === "dyn") {
    held = true;
    separatorOf = (ref) =>
      ternary(
        { kind: "dynTest", test: "undefined", value: ref, type: BOOL, loc },
        { kind: "libCall", fn: "dyn.toStringCoerce", args: [ref], type: STRING, loc },
      );
  }
  if (!convertsWithoutCode(lowerer, value.type))
    return orderedSeparatorJoin(lowerer, receiver, value, separatorOf, loc);
  if (!held) return join(separatorOf(value));
  const local = lowerer.declareHiddenLocal("%joinSeparator", value.type);
  return join({
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: value, loc }],
    result: separatorOf(varRef(local.id, value.type, loc)),
    type: STRING,
    loc,
  });
}

/** Whether ToString of a `type` value runs no code of the program: primitives
 * and unions of them. */
function convertsWithoutCode(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "union")
    return (
      lowerer.unions.get(type.unionId)?.arms.every((arm) => convertsWithoutCode(lowerer, arm)) ??
      false
    );
  return (
    type.kind === "string" ||
    type.kind === "f64" ||
    type.kind === "bool" ||
    type.kind === "nullT" ||
    type.kind === "undefinedT"
  );
}

function arrayJoin(receiver: IrExpr, sep: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "arrIntrinsic", method: "join", receiver, args: [sep], type: STRING, loc };
}

/** `receiver.join(value)` where ToString of the separator value can run code
 * of the program (an object's toString, a checked-dynamic value).
 * Array.prototype.join reads the length before it converts the separator,
 * and that code can change the array, so the join covers exactly the
 * elements below that length: a longer array joins its first ones, and the
 * missing elements of a shorter one join as empty strings. */
function orderedSeparatorJoin(
  lowerer: Lowerer,
  receiver: IrExpr,
  value: IrExpr,
  separatorOf: (ref: IrExpr) => IrExpr,
  loc: SrcLoc,
): IrExpr {
  const array = lowerer.declareHiddenLocal("%joinArray", receiver.type);
  const separatorValue = lowerer.declareHiddenLocal("%joinSeparatorValue", value.type);
  const length = lowerer.declareHiddenLocal("%joinLength", F64);
  const separator = lowerer.declareHiddenLocal("%joinSeparator", STRING);
  const arrayRef = varRef(array.id, receiver.type, loc);
  const separatorValueRef = varRef(separatorValue.id, value.type, loc);
  const lengthRef = varRef(length.id, F64, loc);
  const separatorRef = varRef(separator.id, STRING, loc);
  const currentLength = (): IrExpr => ({
    kind: "arrIntrinsic",
    method: "length",
    receiver: arrayRef,
    args: [],
    type: F64,
    loc,
  });
  const compare = (op: "===" | ">", left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op,
    left,
    right,
    type: BOOL,
    loc,
  });
  const minus = (left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "bin",
    op: "-",
    left,
    right,
    type: F64,
    loc,
  });
  const repeat = (count: IrExpr): IrExpr => ({
    kind: "strIntrinsic",
    method: "repeat",
    receiver: separatorRef,
    args: [count],
    type: STRING,
    loc,
  });
  const ternary = (cond: IrExpr, then: IrExpr, else_: IrExpr): IrExpr => ({
    kind: "ternary",
    cond,
    then,
    else_,
    type: STRING,
    loc,
  });
  const first: IrExpr = {
    kind: "arrIntrinsic",
    method: "slice",
    receiver: arrayRef,
    args: [numLit(0, loc), lengthRef],
    type: receiver.type,
    loc,
  };
  const changed = ternary(
    compare(">", currentLength(), lengthRef),
    arrayJoin(first, separatorRef, loc),
    ternary(
      compare("===", currentLength(), numLit(0, loc)),
      repeat(minus(lengthRef, numLit(1, loc))),
      {
        kind: "strConcat",
        left: arrayJoin(arrayRef, separatorRef, loc),
        right: repeat(minus(lengthRef, currentLength())),
        type: STRING,
        loc,
      },
    ),
  );
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: array.id, init: receiver, loc },
      { kind: "varDecl", localId: separatorValue.id, init: value, loc },
      { kind: "varDecl", localId: length.id, init: currentLength(), loc },
      {
        kind: "varDecl",
        localId: separator.id,
        init: separatorOf(separatorValueRef),
        loc,
      },
    ],
    result: ternary(
      compare("===", currentLength(), lengthRef),
      arrayJoin(arrayRef, separatorRef, loc),
      changed,
    ),
    type: STRING,
    loc,
  };
}

/** A rest-parameter callback cannot ride a native array helper: the helper
 * passes only the parameters the callback declares, while the callback
 * expects every argument the method passes. Nor can the other callbacks
 * arrayCallbackNeedsDynamicView names. A list a method is handed runs on
 * the list's checked-dynamic view instead, where the method calls the
 * callback the way Node does, and answers what the method made there: a
 * checked-dynamic value, checked where it is used, as these lists answered
 * before they stayed native. Undefined when the callback is one the native
 * loop calls, which keeps the native list, and when the view has no
 * dispatch for the method (flatMap, findLastIndex, reduce, reduceRight and
 * toSorted in TypeScript sources): the native lowering then serves the
 * callback (a flatMap whose callback returns checked-dynamic values boxes
 * it) or refuses it by name (requireFixedArityCallback). */
function lowerRestCallbackOverProbedList(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  probe: IrExpr,
): IrExpr | undefined {
  if (
    !arrayCallbackNeedsDynamicView(lowerer, call) ||
    (!isJsSourceFile(ts.getSourceFileOfNode(access)) && !lowerer.isStdlibMember(access))
  )
    return undefined;
  const view = lowerer.coerceInto(access.expression, probe, DYN);
  return lowerDynDispatchMethodCall(lowerer, call, access, view, true) ?? undefined;
}

/** Ambient array method calls. `push`/`unshift`/`pop`/`reverse`/
 * `indexOf`/`includes`/`join`
 * lower to arrIntrinsic; the HOF family — `map`/`filter`/`forEach`/
 * `find`/`some`/`every`/`flatMap`/`reduce`/`reduceRight` — desugars to a
 * direct call of a synthetic loop function (see lowerArrayHofCall and
 * friends). Null when this isn't an ambient array method call. tsc has
 * already checked arity and argument types against ambient/scriptc.d.ts. */
/** Methods with native lowerings for arrays of checked-dynamic elements. */
const DYN_ELEMENT_METHODS = new Set([
  "copyWithin",
  "every",
  "fill",
  "filter",
  "findIndex",
  "findLastIndex",
  "flatMap",
  "forEach",
  "join",
  "map",
  "pop",
  "push",
  "reduce",
  "reduceRight",
  "reverse",
  "shift",
  "slice",
  "some",
  "sort",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "unshift",
  "with",
]);

/** Array methods that write the array they are called on. */
const RECEIVER_WRITING_METHODS = new Set([
  "copyWithin",
  "fill",
  "pop",
  "push",
  "reverse",
  "shift",
  "sort",
  "splice",
  "unshift",
]);

/** The element type a `concat` result holds. `elem` itself when every
 * argument's element type already enters it without a structural copy (the
 * case the helper copies, unchanged, as before); otherwise the union of
 * `elem` and the element types the checker gave the arguments, which JS's
 * reference copy can hold in one array. A contribution the union cannot
 * describe (a checked-dynamic or untyped argument, an arm that is itself
 * checked-dynamic) is left out and keeps the conversion the element needs. */
function widenedConcatElement(
  lowerer: Lowerer,
  elem: IrType,
  shape: (IrType | null | "dyn")[],
  elementCheckerTypes: (IrType | null)[],
): IrType {
  const arms = elem.kind === "union" ? [...lowerer.unions.get(elem.unionId)!.arms] : [elem];
  let widened = elem;
  let changed = false;
  const addArm = (arm: IrType): void => {
    if (identityPreservingWidening(lowerer, arm, widened, true)) return;
    if (arms.some((existing) => typeEquals(existing, arm))) return;
    arms.push(arm);
    widened = { kind: "union", unionId: lowerer.unions.intern(sortArms(arms)) };
    changed = true;
  };
  const contribute = (type: IrType | null): void => {
    if (type === null || type.kind === "dyn") return;
    if (type.kind === "union") {
      const union = lowerer.unions.get(type.unionId);
      if (union === undefined || union.arms.some((arm) => arm.kind === "dyn")) return;
      for (const arm of union.arms) addArm(arm);
      return;
    }
    addArm(type);
  };
  for (let i = 0; i < shape.length; i++) {
    const entry = shape[i];
    if (entry === null) contribute(elementCheckerTypes[i] ?? null);
    else if (entry !== undefined && entry !== "dyn") contribute(entry);
  }
  return changed ? widened : elem;
}

/** `[...s].reverse().join("")` and `Array.from(s).reverse().join("")` reverse
 * a fresh array of the string's code points and join it with nothing between:
 * scr_str_reverse_code_points reverses the string's own code points in one pass
 * and one allocation, with no array and no character strings. */
function reversedCodePointsJoin(
  receiver: IrExpr,
  separator: ts.Expression | undefined,
  loc: SrcLoc,
): IrExpr | null {
  if (
    separator === undefined ||
    !ts.isStringLiteral(separator) ||
    separator.text !== "" ||
    receiver.kind !== "arrIntrinsic" ||
    receiver.method !== "reverse" ||
    receiver.receiver.kind !== "libCall" ||
    receiver.receiver.fn !== "str.codePoints"
  )
    return null;
  return {
    kind: "libCall",
    fn: "str.reverseCodePoints",
    args: receiver.receiver.args,
    type: STRING,
    loc,
  };
}

export function lowerArrayMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const name = access.name.text;
  const iteratorMethod =
    (name === "values" || name === "keys" || name === "entries") &&
    call.arguments.nodes.length === 0;
  if (
    !ARRAY_METHODS.has(name) &&
    name !== "sort" &&
    name !== "shift" &&
    name !== "splice" &&
    !iteratorMethod
  )
    return null;
  let receiverIr = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  const checkerReceiver = lowerer.checker.getTypeAtLocation(access.expression);
  const implicitArrayReceiver =
    receiverIr?.kind === "array" &&
    (checkerReceiver.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
      lowerer.checkerAnyArrayType(checkerReceiver));
  // A checker-`any[]` receiver (the readonly-array Array.isArray quirk)
  // whose VALUE lowers to a real static array (maybeNarrow's isArray
  // bridge): ride the ordinary tables on the lowered element type — the
  // dyn-receiver string precedent (re-lowering is pure IR construction).
  // A checker-untyped receiver has no stdlib-declared member symbol, so
  // the isStdlibMember gate is skipped for probed receivers (nothing
  // user-declared can shadow a method on a value the checker calls any).
  let probedUntyped = false;
  if (implicitArrayReceiver) probedUntyped = true;
  if (
    (receiverIr === null ||
      receiverIr.kind === "dyn" ||
      (receiverIr.kind === "array" && receiverIr.elem.kind === "dyn")) &&
    (lowerer.checkerAnyArray(access.expression) ||
      // A checker-`any` CHAIN whose value lowers to a real static array
      // (`context.stack.split('\n').slice(2)` — the dyn-receiver string
      // machinery answered string[]): same rule, any-typed spelling.
      ((lowerer.typeOf(access.expression).flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !==
        0 &&
        isJsSourceFile(ts.getSourceFileOfNode(access))))
  ) {
    const probe = lowerer.lowerExpr(access.expression);
    if (probe.type.kind === "array") {
      const checkedDynamic = lowerRestCallbackOverProbedList(lowerer, call, access, probe);
      if (checkedDynamic !== undefined) return checkedDynamic;
      receiverIr = probe.type;
      probedUntyped = true;
    } else if (
      probe.type.kind === "dyn" &&
      !isJsSourceFile(ts.getSourceFileOfNode(access)) &&
      lowerer.isStdlibMember(access)
    ) {
      // An `unknown[]` (or `any[]`) array stored checked-dynamic — a
      // generic body instantiated at `unknown`, a spread of unknown
      // elements: the method runs on the runtime array (dynInvoke, JS
      // exact), and a typed result is checked like any member read.
      const dispatched = lowerDynDispatchMethodCall(lowerer, call, access, probe, true);
      if (!dispatched) return null;
      const result = lowerer.mapTypeOf(lowerer.typeOf(call));
      return result && result.kind !== "void" && result.kind !== "dyn"
        ? lowerer.coerceInto(call, dispatched, result)
        : dispatched;
    }
  }
  // A checker ARRAY type with no mapping whose VALUE lowers to a static
  // array: `Object.entries(value).filter(([, item]) => ...)` inside a
  // generic body, where the checker spells the entry element as a deferred
  // conditional over the lib overload's own type parameter
  // (`[string, keyof T extends never ? unknown : T[keyof T]]`) that no
  // bound-type-parameter resolver can decide, while the Object.entries
  // lowering answers the concrete tuple array the value actually has. Ride
  // the ordinary tables on the lowered element type, as the checker-untyped
  // probe above does (re-lowering is pure IR construction); the stdlib
  // member gate below still applies, because the checker does type this
  // receiver.
  if (receiverIr === null && lowerer.checker.isArrayType(checkerReceiver)) {
    const probe = lowerer.lowerExpr(access.expression);
    if (probe.type.kind === "array") {
      const checkedDynamic = lowerRestCallbackOverProbedList(lowerer, call, access, probe);
      if (checkedDynamic !== undefined) return checkedDynamic;
      receiverIr = probe.type;
    }
  }
  // A checker array of checked-dynamic elements (`object[]`) maps to the
  // checked-dynamic array, but a list nothing else can observe is a native
  // vector of its values: Object.values over a checked-dynamic object whose
  // result goes straight to an array method (consumesValueList), and the
  // lists the methods below build from one. Ride the ordinary tables on the
  // lowered element type, as the two probes above do. A value that lowers
  // to the checked-dynamic array was claimed by the dyn receiver path
  // before this one.
  if (receiverIr?.kind === "dyn" && lowerer.checker.isArrayType(checkerReceiver)) {
    const probe = lowerer.lowerExpr(access.expression);
    if (probe.type.kind === "array") {
      const checkedDynamic = lowerRestCallbackOverProbedList(lowerer, call, access, probe);
      if (checkedDynamic !== undefined) return checkedDynamic;
      receiverIr = probe.type;
    }
  }
  // A list a chain of these methods made from Object.values is native
  // whatever its element type (`Object.values(o).map((v) => v.n)` is a
  // number[], which no probe above looks at), and it was a checked-dynamic
  // array before the chain stayed native: it hands the same callbacks to
  // its view.
  if (
    receiverIr?.kind === "array" &&
    isValueListChain(access.expression) &&
    arrayCallbackNeedsDynamicView(lowerer, call)
  ) {
    const probe = lowerer.lowerExpr(access.expression);
    if (probe.type.kind === "array") {
      const checkedDynamic = lowerRestCallbackOverProbedList(lowerer, call, access, probe);
      if (checkedDynamic !== undefined) return checkedDynamic;
    }
  }
  if (receiverIr?.kind === "union") {
    const unionHof = lowerArrayUnionHofCall(lowerer, call, access, receiverIr);
    if (unionHof) return unionHof;
    // A union of tuples whose elements all have one type (the values of an
    // `as const` table): the method runs on the array the value converts
    // to, as it does behind an assertion to that array type.
    receiverIr = unionTupleJoin(lowerer, receiverIr) ?? receiverIr;
  }
  if (receiverIr?.kind !== "array") return null;
  if (!probedUntyped && !lowerer.isStdlibMember(access)) return null;
  let elem = receiverIr.elem;
  const loc = locOf(call);
  if (iteratorMethod) {
    const type = lowerer.mapTypeOf(lowerer.typeOf(call));
    const receiver = lowerer.lowerExpr(access.expression);
    // Only a static array resolves to a generator here; other lowered
    // values continue to their dedicated handling below.
    if (receiver.type.kind === "array") {
      const value = type ? lowerArrayIteratorValue(lowerer, receiver, name, type, loc) : null;
      if (value) return value;
      lowerer.unsupported("SC1090", call, `'${name}()' iterators over this array element type`);
    }
  }

  {
    const receiver = lowerer.lowerExpr(access.expression);
    if (receiver.type.kind === "union") {
      const arms = lowerer.unions.get(receiver.type.unionId)?.arms;
      const present = arms?.find((arm): boolean => arm.kind === "array");
      if (
        present?.kind === "array" &&
        arms?.every((arm) => typeEquals(arm, present) || isUnitType(arm))
      ) {
        // A predicate can narrow the element type without changing the
        // original array layout. Extract that stored array before choosing
        // a helper, then adapt callback arguments at their actual ABI.
        const array =
          lowerer.runtimeOptionalPropertyReceiver(access.expression, receiver, present, name) ??
          lowerer.coerceInto(access.expression, receiver, present);
        return lowerer.withExpressionOverride(access.expression, array, () =>
          lowerArrayMethodCall(lowerer, call, access),
        );
      }
      // A union of tuples and arrays that the checker reads as ONE array
      // (unionArmsView): the method runs on the arm the value holds, in
      // place. A method that writes its receiver has no single array to
      // write and refuses.
      const view = unionArmsView(
        lowerer,
        access.expression,
        receiver,
        receiverIr,
        locOf(access.expression),
      );
      if (view) {
        if (RECEIVER_WRITING_METHODS.has(name))
          lowerer.unsupported(
            "SC1090",
            call,
            `'.${name}()' on a union of tuples and arrays read as '${lowerer.fmt(receiverIr)}' (the call writes its receiver, and the value has no single array to write: narrow it to one arm first)`,
          );
        return lowerUnionArmsMethodCall(lowerer, call, access, view, receiverIr);
      }
    }
    if (receiver.type.kind === "record" && lowerer.shapes.get(receiver.type.shapeId)?.tuple) {
      return lowerTupleReadMethodCall(lowerer, call, access, receiver);
    }

    // An array-mapped CHECKER type whose VALUE lives in the checked-dynamic tree
    // (`Object.keys(dynObj).sort()` — the key-walk answers a dyn array):
    // the record family's array sibling. Methods with a runtime
    // receiver-kind dispatch ride dynInvoke — the real method runs on
    // the dyn array, JS-exact; the rest keep an honest fence instead of
    // handing a static array intrinsic a dyn receiver (the validator
    // ICE). Consumers validate the dyn result where a static type is
    // required (dynCheck — the member-read discipline).
    if (receiver.type.kind === "dyn") {
      const dispatched = lowerDynDispatchMethodCall(lowerer, call, access, receiver, true);
      if (dispatched) return dispatched;
      lowerer.noLowering(
        `.${name} on an array value held in a checked-dynamic binding`,
        call,
        "assign it to an array-typed binding first (the validated extraction), then call the method",
      );
    }
    // Flow predicates and evolving-any analysis can refine the checker
    // element type without changing the array's storage. Helpers and
    // callback array arguments must retain the original layout and
    // identity; element conversions happen at the callback boundary.
    if (receiver.type.kind === "array" && !typeEquals(receiverIr, receiver.type)) {
      receiverIr = receiver.type;
      elem = receiver.type.elem;
    }
    // Arrays of checked-dynamic elements (arrays of class-backed protocol
    // values) lower natively for the methods below. Other methods run on the
    // array's live checked-dynamic view, which shares its storage.
    if (elem.kind === "dyn" && !DYN_ELEMENT_METHODS.has(name)) {
      const view = lowerer.coerceInto(access.expression, receiver, DYN);
      const dispatched = lowerDynDispatchMethodCall(lowerer, call, access, view, true);
      if (!dispatched) return null;
      const result = lowerer.mapTypeOf(lowerer.typeOf(call));
      return result && result.kind !== "void" && result.kind !== "dyn"
        ? lowerer.coerceInto(call, dispatched, result)
        : dispatched;
    }
  }
  if (name === "sort" || name === "toSorted") {
    return lowerArraySortCall(lowerer, call, access, elem, receiverIr);
  }
  if (name === "toReversed") {
    if (call.arguments.nodes.length !== 0) {
      lowerer.noLowering(`.toReversed with ${call.arguments.nodes.length} arguments`, call);
    }
    return {
      kind: "arrIntrinsic",
      method: "toReversed",
      receiver: lowerer.lowerExpr(access.expression),
      args: [],
      type: receiverIr,
      loc,
    };
  }
  if (name === "reverse") {
    if (call.arguments.nodes.length !== 0) {
      lowerer.noLowering(`.reverse with ${call.arguments.nodes.length} arguments`, call);
    }
    return {
      kind: "arrIntrinsic",
      method: "reverse",
      receiver: lowerer.lowerExpr(access.expression),
      args: [],
      type: receiverIr,
      loc,
    };
  }
  if (name === "fill") {
    if (call.arguments.nodes.length > 3 || call.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(`.fill with ${call.arguments.nodes.length} arguments`, call);
    }
    const value = call.arguments.nodes[0]
      ? optionalSlotValue(lowerer, lowerer.lowerExpr(call.arguments.nodes[0]), receiverIr)
      : null;
    if (
      value &&
      value.type.kind === "dyn" &&
      isRefCounted(elem) &&
      elem.kind !== "string" &&
      !typeEquals(value.type, elem)
    ) {
      lowerer.noLowering(
        ".fill of a checked-dynamic reference into a static array",
        call.arguments.nodes[0]!,
      );
    }
    const writeUndefined =
      value === null || value.type.kind === "undefinedT" || value.type.kind === "void";
    return lowerArrayFill(
      lowerer,
      lowerer.lowerExpr(access.expression),
      value,
      writeUndefined,
      lowerArrayPosition(lowerer, call.arguments.nodes[1], numLit(0, loc), "array fill start"),
      lowerArrayPosition(lowerer, call.arguments.nodes[2], numLit(Infinity, loc), "array fill end"),
      receiverIr,
      loc,
    );
  }
  if (name === "copyWithin") {
    if (call.arguments.nodes.length > 3 || call.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(`.copyWithin with ${call.arguments.nodes.length} arguments`, call);
    }
    return lowerArrayCopyWithin(
      lowerer.lowerExpr(access.expression),
      lowerArrayPosition(
        lowerer,
        call.arguments.nodes[0],
        numLit(0, loc),
        "array copyWithin target",
      ),
      lowerArrayPosition(
        lowerer,
        call.arguments.nodes[1],
        numLit(0, loc),
        "array copyWithin start",
      ),
      lowerArrayPosition(
        lowerer,
        call.arguments.nodes[2],
        numLit(Infinity, loc),
        "array copyWithin end",
      ),
      receiverIr,
      loc,
    );
  }
  if (name === "with") {
    if (call.arguments.nodes.length !== 2 || call.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(`.with with ${call.arguments.nodes.length} arguments`, call);
    }
    const receiver = lowerer.lowerExpr(access.expression);
    const index = lowerPositionArgument(lowerer, call.arguments.nodes[0]!, numLit(0, loc));
    if (!primitivePositionType(lowerer, index.type)) {
      lowerer.noLowering(
        `.with index of '${lowerer.fmt(index.type)}' values`,
        call.arguments.nodes[0]!,
      );
    }
    const value = optionalSlotValue(
      lowerer,
      lowerer.lowerExpr(call.arguments.nodes[1]!),
      receiverIr,
    );
    const receiverLocal = lowerer.declareHiddenLocal("%withRecv", receiverIr);
    const indexLocal = lowerer.declareHiddenLocal("%withIndex", index.type);
    const valueLocal = lowerer.declareHiddenLocal("%withValue", value.type);
    const receiverRef = varRef(receiverLocal.id, receiverIr, loc);
    const indexRef = varRef(indexLocal.id, index.type, loc);
    const valueRef = varRef(valueLocal.id, value.type, loc);
    const numericIndex = positionNumber(
      lowerer,
      indexRef,
      numLit(0, loc),
      call.arguments.nodes[0]!,
      "array with index",
    );
    const stmts: IrStmt[] = [
      { kind: "varDecl", localId: receiverLocal.id, init: receiver, loc },
      { kind: "varDecl", localId: indexLocal.id, init: index, loc },
      { kind: "varDecl", localId: valueLocal.id, init: value, loc },
    ];
    if (value.type.kind === "union" && lowerer.runtimeOptionalWidening(value.type, elem) !== null) {
      // `.with()` validates its index and returns a fresh copy. Stabilize
      // all three operands, then select the scalar replacement or the
      // present-undefined copy without evaluating a read twice.
      const unionId = value.type.unionId;
      const undefTag = lowerer.armTag(unionId, UNDEFINED_T);
      const condition: IrExpr = {
        kind: "unionIsTag",
        unionId,
        tag: undefTag,
        negated: false,
        value: valueRef,
        type: BOOL,
        loc,
      };
      const missing: IrExpr = {
        kind: "arrIntrinsic",
        method: "withUndefined",
        receiver: receiverRef,
        args: [numericIndex],
        type: receiverIr,
        loc,
      };
      const present: IrExpr = {
        kind: "arrIntrinsic",
        method: "with",
        receiver: receiverRef,
        args: [numericIndex, lowerer.coerceToExpected(valueRef, elem)],
        type: receiverIr,
        loc,
      };
      return {
        kind: "seqExpr",
        stmts,
        result: {
          kind: "ternary",
          cond: condition,
          then: missing,
          else_: present,
          type: receiverIr,
          loc,
        },
        type: receiverIr,
        loc,
      };
    }
    const coercedValue = lowerer.coerceInto(call.arguments.nodes[1]!, valueRef, elem);
    return {
      kind: "seqExpr",
      stmts,
      result: {
        kind: "arrIntrinsic",
        method: "with",
        receiver: receiverRef,
        args: [numericIndex, coercedValue],
        type: receiverIr,
        loc,
      },
      type: receiverIr,
      loc,
    };
  }
  if (name === "toSpliced") {
    const receiver = lowerer.lowerExpr(access.expression);
    const start = lowerArrayPosition(
      lowerer,
      call.arguments.nodes[0],
      numLit(0, loc),
      "array toSpliced start",
    );
    const deleteCount = lowerArrayPosition(
      lowerer,
      call.arguments.nodes[1],
      numLit(call.arguments.nodes.length === 1 ? Infinity : 0, loc),
      "array toSpliced deleteCount",
    );
    const itemNodes = call.arguments.nodes.slice(2);
    const hasSpread = itemNodes.some(ts.isSpreadElement);
    const itemProbes = hasSpread ? [] : itemNodes.map((arg) => tryLowerExpression(lowerer, arg));
    const statefulItems = itemProbes.some(
      (probe) =>
        probe !== null &&
        (lowerer.runtimeOptionalWidening(probe.type, elem) !== null ||
          optionalElementValue(lowerer, probe, elem) ||
          (probe.type.kind === "dyn" && receiverIr.optionalElements === true)),
    );
    const items: IrExpr = hasSpread
      ? lowerArraySpreadItems(lowerer, itemNodes, elem, receiverIr, loc)
      : statefulItems
        ? lowerArrayValueItems(
            lowerer,
            itemNodes.map((arg) => optionalSlotValue(lowerer, lowerer.lowerExpr(arg), receiverIr)),
            elem,
            receiverIr,
            loc,
          )
        : {
            kind: "arrayLit",
            elems: itemNodes.map((arg) =>
              lowerer.coerceInto(
                arg,
                optionalSlotValue(lowerer, lowerer.lowerExpr(arg), receiverIr),
                elem,
              ),
            ),
            type: receiverIr,
            loc,
          };
    return {
      kind: "arrIntrinsic",
      method: "toSpliced",
      receiver,
      args: [start, deleteCount, items],
      type: receiverIr,
      loc,
    };
  }
  if (name === "flat") return lowerArrayFlatCall(lowerer, call, access, receiverIr);

  // The lib declares wider call forms than the lowered surface — the
  // predicate/mapping HOFs take a thisArg. Each unlowered form is fenced
  // per site (SC2020) instead of being truncated to the supported
  // arguments. push/unshift lower every declared form (variadic, 0 args
  // included — Node returns the unchanged length); reduce/reduceRight
  // lower both declared forms (with and without an initial value).
  const arity = {
    push: [0, Number.MAX_SAFE_INTEGER],
    unshift: [0, Number.MAX_SAFE_INTEGER],
    pop: [0, 0],
    indexOf: [1, 2],
    lastIndexOf: [1, 2],
    includes: [0, 2],
    join: [0, 1],
    concat: [0, Number.MAX_SAFE_INTEGER],
    slice: [0, 2],
    shift: [0, 0],
    splice: [0, Number.MAX_SAFE_INTEGER],
    at: [0, 1],
    map: [1, 2],
    filter: [1, 2],
    forEach: [1, 2],
    find: [1, 2],
    findIndex: [1, 2],
    some: [1, 2],
    findLast: [1, 2],
    findLastIndex: [1, 2],
    every: [1, 2],
    flatMap: [1, 2],
    reduce: [1, 2],
    reduceRight: [1, 2],
  }[
    name as
      | "push"
      | "unshift"
      | "pop"
      | "concat"
      | "indexOf"
      | "lastIndexOf"
      | "includes"
      | "join"
      | "slice"
      | "shift"
      | "splice"
      | "at"
      | "map"
      | "filter"
      | "forEach"
      | "find"
      | "findIndex"
      | "findLast"
      | "findLastIndex"
      | "some"
      | "every"
      | "flatMap"
      | "reduce"
      | "reduceRight"
  ];
  if (call.arguments.nodes.length < arity[0]! || call.arguments.nodes.length > arity[1]!) {
    // The predicate/mapping HOFs lower the callback plus an optional
    // thisArg; the lib declares no third parameter, so a longer call is a
    // per-site refusal rather than a truncated lowering.
    const hint =
      name === "map" ||
      name === "filter" ||
      name === "forEach" ||
      name === "find" ||
      name === "some" ||
      name === "every" ||
      name === "flatMap"
        ? "the supported form takes the callback and an optional thisArg"
        : undefined;
    lowerer.noLowering(
      `.${name} with ${call.arguments.nodes.length} argument${call.arguments.nodes.length === 1 ? "" : "s"}`,
      call,
      hint,
    );
  }
  if (name === "push" || name === "unshift") {
    let receiver = lowerer.lowerExpr(access.expression);
    if (receiver.type.kind === "union" && lowerer.armTag(receiver.type.unionId, UNDEFINED_T) >= 0) {
      const present = lowerer.stripUndefinedArm(receiver.type);
      const helper =
        present.kind === "array"
          ? lowerer.narrowedArmHelper(receiver.type.unionId, present, loc)
          : null;
      receiver = helper
        ? { kind: "call", callee: helper, args: [receiver], type: present, loc }
        : lowerer.maybeNarrow(receiver, access.expression);
    }
    // `a.push(...src)` / `a.unshift(...src)`: copy src's elements in
    // order (count snapshotted first, so the self-spread forms duplicate
    // like JS) and return the new length.
    const spreadArg =
      call.arguments.nodes.length === 1 && ts.isSpreadElement(call.arguments.nodes[0]!)
        ? call.arguments.nodes[0]!
        : null;
    if ((name === "push" || name === "unshift") && spreadArg && ts.isSpreadElement(spreadArg)) {
      let src = lowerer.lowerExpr(spreadArg.expression);
      // `a.push(...someSet)` / `a.unshift(...someSet)`: a compatible Set drains first
      // (setIntrinsic toArray — insertion order), then appends.
      if (src.type.kind === "set" && identityPreservingWidening(lowerer, src.type.elem, elem)) {
        src = {
          kind: "setIntrinsic",
          method: "toArray",
          receiver: src,
          args: [],
          type: arrayOf(src.type.elem),
          loc,
        };
      }
      if (
        src.type.kind === "array" &&
        !typeEquals(src.type, receiverIr) &&
        identityPreservingWidening(lowerer, src.type.elem, elem)
      ) {
        const items = widenArraySpread(lowerer, src, elem, loc);
        return {
          kind: "arrIntrinsic",
          method: name === "push" ? "pushSpread" : "unshiftSpread",
          receiver,
          args: [items],
          type: F64,
          loc,
        };
      }
      if (!typeEquals(src.type, receiverIr)) {
        // Fresh elements (an array literal) convert into the element layout.
        src = liftedFreshSpread(lowerer, spreadArg.expression, src, receiverIr, loc) ?? src;
      }
      // A same-family source whose element is COPIED into the receiver's
      // slot (a record width lift — `{kind,index,error}` into
      // `{kind,index,error,requested?: number}`): the interned width helper
      // rebuilds the array element by element, exactly the array-literal
      // spread rule. Only sources this evaluation FRESHLY built qualify: a
      // named array spread repeatedly inserts the same elements, and copies
      // would break JavaScript identity (fresh-spread-repeated).
      if (
        src.type.kind === "array" &&
        !typeEquals(src.type, receiverIr) &&
        freshElementSpreadSource(lowerer, spreadArg.expression)
      ) {
        const widened = lowerer.widthCoerce(src, receiverIr);
        if (widened !== null) {
          return {
            kind: "arrIntrinsic",
            method: name === "push" ? "pushSpread" : "unshiftSpread",
            receiver,
            args: [widened],
            type: F64,
            loc,
          };
        }
      }
      // A source the checker typed WIDER than the iterable it holds at run
      // time (an untyped value, a `T | undefined` local): Node iterates
      // whatever the value is and throws the not-iterable TypeError for
      // null/undefined. Drain through the checked iterator walk and
      // validate each element into the receiver's slot.
      if (
        !typeEquals(src.type, receiverIr) &&
        (src.type.kind === "dyn" || widenedIterableType(lowerer, src.type)) &&
        canDynCheckTo(
          receiverIr,
          (id) => lowerer.shapes.get(id),
          (id) => lowerer.unions.get(id),
        )
      ) {
        const dynSrc = lowerer.coerceInto(spreadArg.expression, src, DYN);
        src = lowerer.coerceInto(
          spreadArg.expression,
          checkedIteratorPack(lowerer, dynSrc, notIterableSpelling(spreadArg.expression), loc),
          receiverIr,
        );
      }
      if (!typeEquals(src.type, receiverIr)) {
        lowerer.unsupported(
          "SC1090",
          spreadArg,
          `${name === "push" ? "pushing" : "unshifting"} a spread of '${lowerer.fmt(src.type)}' onto a '${lowerer.fmt(receiverIr)}' array (only a same-element-type array spreads)`,
        );
      }
      return {
        kind: "arrIntrinsic",
        method: name === "push" ? "pushSpread" : "unshiftSpread",
        receiver,
        args: [src],
        type: F64,
        loc,
      };
    }
    if (call.arguments.nodes.some(ts.isSpreadElement)) {
      // Finish argument evaluation before mutating the receiver. Each
      // spread snapshots its elements immediately, so a later argument
      // can mutate that source without changing already-collected values.
      const items = lowerArraySpreadItems(lowerer, call.arguments.nodes, elem, receiverIr, loc);
      return {
        kind: "arrIntrinsic",
        method: name === "push" ? "pushSpread" : "unshiftSpread",
        receiver,
        args: [items],
        type: F64,
        loc,
      };
    }
    const valueProbes = call.arguments.nodes.map((arg) => tryLowerExpression(lowerer, arg));
    if (
      valueProbes.some(
        (probe) => probe !== null && lowerer.runtimeOptionalWidening(probe.type, elem) !== null,
      )
    ) {
      if (name === "push") {
        return lowerOptionalArrayPush(
          lowerer,
          receiver,
          call.arguments.nodes.map((arg) => lowerer.lowerExpr(arg)),
          elem,
          loc,
        );
      }
      const items = lowerArrayValueItems(
        lowerer,
        call.arguments.nodes.map((arg) => lowerer.lowerExpr(arg)),
        elem,
        receiverIr,
        loc,
      );
      return {
        kind: "arrIntrinsic",
        method: "unshiftSpread",
        receiver,
        args: [items],
        type: F64,
        loc,
      };
    }
    // A `(T | undefined)[]` (primitiveElement) takes undefined values as
    // present undefined elements, stored after the insertion. A
    // checked-dynamic argument the checker typed with an undefined arm (a
    // member read on an indexed object) is one: convert it against the
    // optional element type so the store keeps a present undefined in the
    // slot's state instead of rejecting it as a missing `T`.
    if (
      (name === "push" || name === "unshift") &&
      primitiveElement(elem) &&
      call.arguments.nodes.some((a) => checkerTypeAdmitsUndefined(lowerer, a))
    ) {
      const nodes = call.arguments.nodes;
      const values = nodes.map((a) => optionalSlotValue(lowerer, lowerer.lowerExpr(a), receiverIr));
      const inserted = insertedValues(
        lowerer,
        values,
        elem,
        (value, i) => lowerer.coerceInto(nodes[i]!, value, elem),
        loc,
      );
      if (inserted.optional) {
        const array = lowerer.declareHiddenLocal("%insertInto", receiver.type);
        const arr = varRef(array.id, array.type, loc);
        const length = lowerer.declareHiddenLocal("%insertLength", F64);
        const count: IrExpr = numLit(values.length, loc);
        const first: IrExpr =
          name === "push"
            ? {
                kind: "bin",
                op: "-",
                left: varRef(length.id, F64, loc),
                right: count,
                type: F64,
                loc,
              }
            : numLit(0, loc);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: array.id, init: receiver, loc },
            ...inserted.stmts,
            {
              kind: "varDecl",
              localId: length.id,
              init: {
                kind: "arrIntrinsic",
                method: name,
                receiver: arr,
                args: inserted.args,
                type: F64,
                loc,
              },
              loc,
            },
            ...inserted.fill(arr, first),
          ],
          result: varRef(length.id, F64, loc),
          type: F64,
          loc,
        };
      }
      return { kind: "arrIntrinsic", method: name, receiver, args: inserted.args, type: F64, loc };
    }
    // Inserted values flow into the element slot like an assignment would:
    // union-element arrays wrap plain arm values (coerceInto is inert
    // when the types already agree).
    const args = call.arguments.nodes.map((a) =>
      name === "push" || name === "unshift"
        ? lowerer.lowerExprExpecting(a, elem)
        : lowerer.lowerExpr(a),
    );
    return {
      kind: "arrIntrinsic",
      method: name,
      receiver,
      args,
      type: F64,
      loc,
    };
  }
  if (name === "pop") {
    // An unused result needs no value at all: drop the last slot.
    if (resultDiscarded(call)) return lowerDiscardedPop(lowerer, access.expression, loc);
    // Widen a union payload through the normal array-read machinery
    // before removing it. Reinterpreting the stored union's tag as the
    // result union would confuse arms when undefined changes their order.
    if (elem.kind === "union" && lowerer.armTag(elem.unionId, UNDEFINED_T) < 0) {
      return lowerUnionArrayRemoval(lowerer, access.expression, elem, false, loc);
    }
    const receiver = lowerer.lowerExpr(access.expression);
    return {
      kind: "arrIntrinsic",
      method: "pop",
      receiver,
      args: [],
      type: arrayValueType(lowerer, elem),
      loc,
    };
  }
  if (name === "indexOf" || name === "lastIndexOf" || name === "includes") {
    return lowerArraySearchCall(lowerer, call, access, name, elem);
  }
  if (name === "concat") {
    // `a.concat(x, ys, ...)` — a fresh array of a's elements followed by
    // each argument in order: JS spreads array arguments one level
    // (IsArray, never deeper) and appends plain values. Each argument is
    // either an ELEMENT (pushed) or a SAME-ELEMENT ARRAY (spread) —
    // decided by its static type, which matches IsArray exactly here
    // because the two kinds map differently. The one ambiguous corner —
    // an array-of-arrays receiver given a bare inner array, where TS
    // types it as an element but JS would SPREAD it — is fenced.
    const receiver = lowerer.lowerExpr(access.expression);
    const shape: (IrType | null | "dyn")[] = [];
    // Lowered array arguments, in call order; an element argument is lowered
    // once the result's element type is known.
    const lowered: (IrExpr | null)[] = [];
    const elementNodes: (ts.Expression | null)[] = [];
    const elementCheckerTypes: (IrType | null)[] = [];
    for (const argNode of call.arguments.nodes) {
      if (ts.isSpreadElement(argNode)) {
        lowerer.unsupported(
          "SC1090",
          argNode,
          "spread arguments to concat (pass the array itself — concat already spreads array arguments)",
        );
      }
      const argIr = lowerer.mapTypeOf(lowerer.typeOf(argNode));
      const probedArg = probedUntyped ? tryLowerExpression(lowerer, argNode) : null;
      const argArrayType =
        probedArg?.type.kind === "array" ? probedArg.type : argIr?.kind === "array" ? argIr : null;
      if (argArrayType !== null) {
        if (elem.kind === "array" && typeEquals(argArrayType, elem)) {
          // number[][].concat(inner: number[]) — TS says element, JS's
          // IsArray says spread; no honest static answer exists.
          lowerer.unsupported(
            "SC1090",
            argNode,
            "concat of a bare inner array onto an array-of-arrays (JS would SPREAD it one level — wrap it: a.concat([inner]))",
          );
        }
        // Declaration-backed JS methods can return checked values even
        // when their public signature names a concrete array. Validate
        // that boundary before spreading the represented elements.
        let arg = lowerer.lowerExpr(argNode);
        if (arg.type.kind === "dyn") arg = lowerer.coerceInto(argNode, arg, argArrayType);
        // An argument the receiver's array cannot take as it is: an array
        // whose elements are wider than the receiver's (`["a"].concat(row)`
        // with `row` holding strings and numbers, which the checker types as
        // the receiver's array), or a value that is an array or something
        // else (a `var` that may still be undefined). JavaScript's concat
        // builds a mixed array, or appends the non-array as one element; the
        // checked-dynamic concat does exactly that.
        if (
          arg.type.kind !== "array" ||
          !identityPreservingWidening(lowerer, arg.type.elem, elem, true)
        )
          return dynamicConcat(lowerer, call, access, receiver, loc);
        shape.push(arg.type.elem);
        lowered.push(arg);
        elementNodes.push(null);
        elementCheckerTypes.push(null);
        continue;
      }
      // A checked-dynamic value: whether JS spreads it is decided at run
      // time (an array spreads one level, anything else is one element).
      if (
        (argIr === null || argIr.kind === "dyn") &&
        (probedArg ?? tryLowerExpression(lowerer, argNode))?.type.kind === "dyn"
      ) {
        shape.push("dyn");
        lowered.push(lowerer.lowerExpr(argNode));
        elementNodes.push(null);
        elementCheckerTypes.push(null);
        continue;
      }
      // An element value — union elements wrap exactly like a push.
      shape.push(null);
      lowered.push(null);
      elementNodes.push(argNode);
      elementCheckerTypes.push(argIr);
    }
    // JS concat copies references, so an argument whose element type the
    // receiver's does not hold still lands in the result. Widen the result's
    // element type to a union with every contribution the checker gave the
    // arguments (a union wide enough to hold them without a structural
    // copy); a contribution it cannot describe is left to the conversion the
    // element itself needs.
    const resultElem = widenedConcatElement(lowerer, elem, shape, elementCheckerTypes);
    const args: IrExpr[] = lowered.map(
      (arg, i) => arg ?? lowerer.lowerExprExpecting(elementNodes[i]!, resultElem),
    );
    const helper =
      resultElem === elem
        ? arrayConcatHelper(lowerer, elem, shape, call, loc)
        : arrayConcatHelper(lowerer, resultElem, shape, call, loc, elem);
    return {
      kind: "call",
      callee: helper,
      args: [receiver, ...args],
      type: resultElem === elem ? receiverIr : arrayOf(resultElem),
      loc,
    };
  }
  if (name === "slice") {
    const receiver = lowerer.lowerExpr(access.expression);
    const args = [
      lowerArrayPosition(lowerer, call.arguments.nodes[0], numLit(0, loc), "array slice start"),
      lowerArrayPosition(
        lowerer,
        call.arguments.nodes[1],
        numLit(Infinity, loc),
        "array slice end",
      ),
    ];
    return { kind: "arrIntrinsic", method: "slice", receiver, args, type: receiverIr, loc };
  }
  if (name === "splice") {
    const receiver = lowerer.lowerExpr(access.expression);
    const args: IrExpr[] = [
      lowerArrayPosition(lowerer, call.arguments.nodes[0], numLit(0, loc), "array splice start"),
      lowerArrayPosition(
        lowerer,
        call.arguments.nodes[1],
        numLit(call.arguments.nodes.length === 1 ? Infinity : 0, loc),
        "array splice deleteCount",
      ),
    ];
    if (call.arguments.nodes.length <= 2) {
      return { kind: "arrIntrinsic", method: "splice", receiver, args, type: receiverIr, loc };
    }
    const itemNodes = call.arguments.nodes.slice(2);
    const hasSpread = itemNodes.some(ts.isSpreadElement);
    const itemProbes = hasSpread ? [] : itemNodes.map((arg) => tryLowerExpression(lowerer, arg));
    const statefulItems = itemProbes.some(
      (probe) =>
        probe !== null &&
        (lowerer.runtimeOptionalWidening(probe.type, elem) !== null ||
          optionalElementValue(lowerer, probe, elem) ||
          (probe.type.kind === "dyn" && receiverIr.optionalElements === true)),
    );
    if (statefulItems && itemNodes.length === 1 && itemProbes[0]?.type.kind === "union") {
      return lowerOptionalSpliceItem(
        lowerer,
        receiver,
        args,
        lowerer.lowerExpr(itemNodes[0]!),
        elem,
        receiverIr,
        loc,
      );
    }
    const items: IrExpr = hasSpread
      ? lowerArraySpreadItems(lowerer, itemNodes, elem, receiverIr, loc)
      : statefulItems
        ? lowerArrayValueItems(
            lowerer,
            itemNodes.map((arg) => optionalSlotValue(lowerer, lowerer.lowerExpr(arg), receiverIr)),
            elem,
            receiverIr,
            loc,
          )
        : {
            kind: "arrayLit",
            elems: itemNodes.map((arg) =>
              lowerer.coerceInto(
                arg,
                optionalSlotValue(lowerer, lowerer.lowerExpr(arg), receiverIr),
                elem,
              ),
            ),
            type: receiverIr,
            loc,
          };
    return {
      kind: "arrIntrinsic",
      method: "spliceInsert",
      receiver,
      args: [...args, items],
      type: receiverIr,
      loc,
    };
  }
  if (name === "shift") {
    // Like pop, a union without undefined needs an explicit tag widening.
    if (elem.kind === "union" && lowerer.armTag(elem.unionId, UNDEFINED_T) < 0) {
      return lowerUnionArrayRemoval(lowerer, access.expression, elem, true, loc);
    }
    const receiver = lowerer.lowerExpr(access.expression);
    return {
      kind: "arrIntrinsic",
      method: "shift",
      receiver,
      args: [],
      type: arrayValueType(lowerer, elem),
      loc,
    };
  }
  if (name === "join") {
    if (elem.kind === "dyn") {
      const receiver = lowerer.coerceToExpected(lowerer.lowerExpr(access.expression), DYN);
      const args = call.arguments.nodes.length
        ? [lowerer.lowerExprExpecting(call.arguments.nodes[0]!, DYN)]
        : [];
      return lowerer.coerceToExpected(
        {
          kind: "dynInvoke",
          recv: receiver,
          method: "join",
          calleeName: ts.getTextOfNode(access),
          args,
          type: DYN,
          loc,
        },
        STRING,
      );
    }
    // The ambient declares join on every Array<T> (a per-element-type
    // interface split isn't expressible there), so string-convertible
    // elements are enforced here: nested arrays would need JS's recursive
    // Array#toString. UNIONS of the convertible kinds join too —
    // undefined/null arms print EMPTY per Array.prototype.join (the
    // `.filter(Boolean)` idiom keeps its checker type `(string |
    // undefined)[]`, and JS joins the units without an error) — via a per-union
    // interned walker in the backend.
    const joinableUnion =
      elem.kind === "union" &&
      (lowerer.unions
        .get(elem.unionId)
        ?.arms.every(
          (a) =>
            a.kind === "f64" ||
            a.kind === "string" ||
            a.kind === "bool" ||
            a.kind === "date" ||
            isUnitType(a),
        ) ??
        false);
    if (
      elem.kind !== "f64" &&
      elem.kind !== "string" &&
      elem.kind !== "bool" &&
      elem.kind !== "date" &&
      !joinableUnion
    ) {
      lowerer.unsupported(
        "SC1090",
        call,
        "'.join()' on arrays of this element type (number, string, boolean and Date arrays join — unions of those with undefined/null arms too, the units printing empty like JS)",
      );
    }
    const receiver = lowerer.lowerExpr(access.expression);
    const separator = call.arguments.nodes[0];
    const reversed = reversedCodePointsJoin(receiver, separator, loc);
    if (reversed !== null) return reversed;
    return lowerArrayJoin(lowerer, receiver, separator, loc);
  }
  if (name === "map" || name === "filter" || name === "forEach") {
    return lowerArrayHofCall(lowerer, call, access, name, elem);
  }
  if (
    name === "find" ||
    name === "findIndex" ||
    name === "findLast" ||
    name === "findLastIndex" ||
    name === "some" ||
    name === "every"
  ) {
    return lowerArrayFindLikeCall(lowerer, call, access, name, elem, probedUntyped);
  }
  if (name === "at") return lowerArrayAtCall(lowerer, call, access, elem);
  if (name === "flatMap") return lowerArrayFlatMapCall(lowerer, call, access, elem);
  // reduce / reduceRight
  return lowerArrayReduceCall(lowerer, call, access, name as "reduce" | "reduceRight", elem);
}

/** The call's value is never read: an expression statement, a `void`
 * operand, the left of a comma, or a for-loop initializer or update. */
function resultDiscarded(call: ts.Expression): boolean {
  let child: ts.Node = call;
  let parent = call.parent;
  while (parent && ts.isParenthesizedExpression(parent)) {
    child = parent;
    parent = parent.parent;
  }
  if (!parent) return false;
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return true;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.CommaToken)
    return parent.left === child || resultDiscarded(parent);
  return (
    ts.isForStatement(parent) && (parent.initializer === child || parent.incrementor === child)
  );
}

/** `xs.pop()` whose result is unused: truncate a non-empty array by one
 * slot. Truncation releases the removed element and leaves the length of
 * an empty array at zero, as pop does (pop's own `length = 0` store, a
 * no-op unless the array is frozen). */
function lowerDiscardedPop(lowerer: Lowerer, source: ts.Expression, loc: SrcLoc): IrExpr {
  const receiver = lowerer.lowerExpr(source);
  const arr = lowerer.declareHiddenLocal("%popArray", receiver.type);
  const arrRef = varRef(arr.id, arr.type, loc);
  const length = lowerer.declareHiddenLocal("%popLength", F64);
  const lengthRef = varRef(length.id, F64, loc);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: arr.id, init: receiver, loc },
      {
        kind: "varDecl",
        localId: length.id,
        init: {
          kind: "arrIntrinsic",
          method: "length",
          receiver: arrRef,
          args: [],
          type: F64,
          loc,
        },
        loc,
      },
      {
        kind: "if",
        cond: { kind: "bin", op: ">", left: lengthRef, right: numLit(0, loc), type: BOOL, loc },
        then: [
          {
            kind: "arraySetLength",
            arr: arrRef,
            length: {
              kind: "bin",
              op: "-",
              left: lengthRef,
              right: numLit(1, loc),
              type: F64,
              loc,
            },
            loc,
            pop: true,
          },
        ],
        else_: [{ kind: "arraySetLength", arr: arrRef, length: numLit(0, loc), loc, pop: true }],
        loc,
      },
    ],
    // The value is never read; any placeholder scalar keeps it unboxed.
    result: numLit(0, loc),
    type: F64,
    loc,
  };
}

/** Read before removal so it cannot destroy the result's owned payload.
 * The source is evaluated once and empty/sparse arrays yield undefined using
 * the same slot-state checks as an indexed read. */
function lowerUnionArrayRemoval(
  lowerer: Lowerer,
  source: ts.Expression,
  elem: IrType,
  first: boolean,
  loc: SrcLoc,
): IrExpr {
  const receiver = lowerer.lowerExpr(source);
  const arr = lowerer.declareHiddenLocal("%removeArray", receiver.type);
  const arrRef = varRef(arr.id, arr.type, loc);
  const index = lowerer.declareHiddenLocal("%removeIndex", F64);
  const indexRef = varRef(index.id, F64, loc);
  const value = arrayValueRead(lowerer, arrRef, indexRef, elem, loc);
  const result = lowerer.declareHiddenLocal("%removedValue", value.type);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: arr.id, init: receiver, loc },
      {
        kind: "varDecl",
        localId: index.id,
        init: first
          ? numLit(0, loc)
          : {
              kind: "bin",
              op: "-",
              left: {
                kind: "arrIntrinsic",
                method: "length",
                receiver: arrRef,
                args: [],
                type: F64,
                loc,
              },
              right: numLit(1, loc),
              type: F64,
              loc,
            },
        loc,
      },
      { kind: "varDecl", localId: result.id, init: value, loc },
      first
        ? {
            kind: "exprStmt",
            expr: {
              kind: "arrIntrinsic",
              method: "splice",
              receiver: arrRef,
              args: [indexRef, numLit(1, loc)],
              type: arr.type,
              loc,
            },
            loc,
          }
        : {
            // Removing the last slot is a truncation: no removed-element
            // array, and an empty array keeps length zero.
            kind: "if",
            cond: {
              kind: "bin",
              op: ">=",
              left: indexRef,
              right: numLit(0, loc),
              type: BOOL,
              loc,
            },
            then: [{ kind: "arraySetLength", arr: arrRef, length: indexRef, loc, pop: true }],
            // Pop's `length = 0` store on an empty array (a no-op unless the
            // array is frozen).
            else_: [
              { kind: "arraySetLength", arr: arrRef, length: numLit(0, loc), loc, pop: true },
            ],
            loc,
          },
    ],
    result: varRef(result.id, result.type, loc),
    type: result.type,
    loc,
  };
}

function literalFlatDepth(value: IrExpr): number | null {
  if (value.kind === "numLit") return value.value;
  if (value.kind === "strLit") return Number(value.value);
  if (value.kind === "boolLit") return value.value ? 1 : 0;
  if (value.kind === "unitLit") return value.unit === "undefined" ? 1 : 0;
  if (value.kind === "unary" && value.op === "-") {
    const operand = literalFlatDepth(value.operand);
    return operand === null ? null : -operand;
  }
  return null;
}

function lowerArrayFlatCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiverType: IrType & { kind: "array" },
): IrExpr {
  const loc = locOf(call);
  if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(`.flat with ${call.arguments.nodes.length} arguments`, call);
  }
  const elemCouldNest = (elem: IrType): boolean =>
    elem.kind === "array" ||
    elem.kind === "dyn" ||
    (elem.kind === "union" &&
      (lowerer.unions
        .get(elem.unionId)
        ?.arms.some((arm) => arm.kind === "array" || arm.kind === "dyn") ??
        true));
  // Tuple rows (`[T, U][]`): every positive depth reaches the positions.
  const tupleRows = !elemCouldNest(receiverType.elem) && flatTupleNests(lowerer, receiverType.elem);
  if (tupleRows && call.arguments.nodes[0]) {
    // The receiver evaluates before the depth, as Array.prototype.flat
    // reads them. A literal depth picks its walk statically; any other
    // depth picks it at run time.
    const depthNode = call.arguments.nodes[0];
    const receiver = lowerer.lowerExpr(access.expression);
    const depthValue = lowerer.lowerExpr(depthNode);
    const literal = literalFlatDepth(depthValue);
    if (literal === null)
      return flatTupleRuntimeDepth(lowerer, call, receiver, receiverType, depthValue, depthNode);
    const remaining = Number.isNaN(literal) || literal <= 0 ? 0 : Math.trunc(literal);
    if (remaining === 0) return flatCopyOf(receiver, receiverType, loc);
    const tuples = flatTupleElements(lowerer, call, receiver, receiverType, remaining);
    if ("expr" in tuples) return tuples.expr;
    lowerer.noLowering(tuples.surface, call);
  }
  if (!elemCouldNest(receiverType.elem) && !tupleRows && call.arguments.nodes[0]) {
    const receiver = lowerer.lowerExpr(access.expression);
    const depth = lowerArrayPosition(
      lowerer,
      call.arguments.nodes[0],
      numLit(1, loc),
      "array flat depth",
    );
    const local = lowerer.declareHiddenLocal("%flatReceiver", receiverType);
    const ref = varRef(local.id, receiverType, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: local.id, init: receiver, loc },
        { kind: "exprStmt", expr: depth, loc },
      ],
      result: {
        kind: "arrIntrinsic",
        method: "flatCopy",
        receiver: ref,
        args: [{ kind: "arrayLit", elems: [], type: receiverType, loc }],
        type: receiverType,
        loc,
      },
      type: receiverType,
      loc,
    };
  }
  const depth = call.arguments.nodes[0]
    ? literalFlatDepth(lowerer.lowerExpr(call.arguments.nodes[0]))
    : 1;
  if (depth === null) lowerer.noLowering(".flat with a nonconstant depth", call);
  let remaining = Number.isNaN(depth) || depth <= 0 ? 0 : Math.trunc(depth);
  let result: IrExpr = lowerer.lowerExpr(access.expression);
  let currentType = receiverType;
  let flattened = false;
  while (remaining > 0) {
    const elem = currentType.elem;
    if (elem.kind !== "array" && flatTupleNests(lowerer, elem)) {
      // A tuple element is the array it spells: its positions append in
      // order, at every level of the depth (Node's flat treats one as an
      // array). One lifted loop walks the levels the depth reaches.
      const tuples = flatTupleElements(lowerer, call, result, currentType, remaining);
      if ("expr" in tuples) return tuples.expr;
      lowerer.noLowering(tuples.surface, call);
    }
    if (elem.kind !== "array" && elemCouldNest(elem)) {
      // `(T | T[])[]`: one level decides each element by its arm, and the
      // T[] it leaves has nothing further to flatten.
      const mixed = flatValueOrArrayElements(lowerer, call, result, elem);
      if (mixed !== null) return mixed;
      lowerer.noLowering(".flat over elements with runtime-dependent array shape", call);
    }
    if (elem.kind !== "array") break;
    if (flatEmptyTupleElem(lowerer, elem) && flatLeavesNothing(lowerer, call)) {
      // `[][]`: each element is the empty tuple, so the result is a fresh
      // empty array once the receiver has evaluated.
      const empty = flatEmptyResult(result, lowerer.mapTypeOf(lowerer.typeOf(call)), loc);
      if (empty !== null) return empty;
    }
    result = {
      kind: "arrIntrinsic",
      method: "flatOne",
      receiver: result,
      args: [{ kind: "arrayLit", elems: [], type: elem, loc }],
      type: elem,
      loc,
    };
    currentType = elem;
    remaining--;
    flattened = true;
  }
  if (!flattened) result = flatCopyOf(result, currentType, loc);
  return result;
}

/** Whether `elem` is the representation of the empty tuple `[]`: an array
 * of the unit-only element, which never holds one. */
function flatEmptyTupleElem(lowerer: Lowerer, elem: IrType): boolean {
  if (elem.kind !== "array" || elem.elem.kind !== "union") return false;
  const arms = lowerer.unions.get(elem.elem.unionId)?.arms ?? [];
  return arms.length > 0 && arms.every((arm) => isUnitType(arm));
}

/** `.flat(0)`: one dense copy pass of `receiver`, which skips its holes. */
function flatCopyOf(receiver: IrExpr, arrT: IrType & { kind: "array" }, loc: SrcLoc): IrExpr {
  return {
    kind: "arrIntrinsic",
    method: "flatCopy",
    receiver,
    args: [{ kind: "arrayLit", elems: [], type: arrT, loc }],
    type: arrT,
    loc,
  };
}

/** `.flat()` over an array whose elements are each a T or a T[]
 * (`(string | string[])[]`): the result is the T[] holding, in order, each
 * T element and each element of each T[] element. Holes of the receiver and
 * of the inner arrays are skipped, as Array.prototype.flat skips them. Null
 * for any other element union, or when the checker's result is not that
 * T[]. */
function flatValueOrArrayElements(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  elem: IrType,
): IrExpr | null {
  if (elem.kind !== "union" || receiver.type.kind !== "array") return null;
  const arms = lowerer.unions.get(elem.unionId)?.arms;
  if (arms?.length !== 2) return null;
  const arrayArm = arms.find((arm) => arm.kind === "array");
  const valueArm = arms.find((arm) => arm.kind !== "array");
  if (
    arrayArm?.kind !== "array" ||
    valueArm === undefined ||
    valueArm.kind === "dyn" ||
    valueArm.kind === "void" ||
    isUnitType(valueArm) ||
    !typeEquals(arrayArm.elem, valueArm)
  )
    return null;
  const outT = arrayOf(valueArm);
  const resultT = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (resultT === null || !typeEquals(resultT, outT)) return null;
  const loc = locOf(call);
  const arrT = receiver.type;
  const readT = arrayValueType(lowerer, elem);
  if (readT.kind !== "union") return null;
  const arrayTag = lowerer.armTag(readT.unionId, arrayArm);
  const valueTag = lowerer.armTag(readT.unionId, valueArm);
  if (arrayTag < 0 || valueTag < 0) return null;
  const key = `flatValueOrArray:${typeKey(arrT)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%arr.flatValueOrArray", key);
    lowerer.arrHofHelpers.set(key, helper);
    const a = varRef("a.0", arrT, loc);
    const out = varRef("out.0", outT, loc);
    const v = varRef("v.0", readT, loc);
    const inner = varRef("in.0", arrayArm, loc);
    const j = varRef("j.0", F64, loc);
    const lengthOf = (arr: IrExpr): IrExpr => ({
      kind: "arrIntrinsic",
      method: "length",
      receiver: arr,
      args: [],
      type: F64,
      loc,
    });
    const body: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "out.0",
        init: { kind: "arrayLit", elems: [], type: outT, loc },
        loc,
      },
      countedFor(loc, lengthOf(a), (i) => [
        {
          kind: "if",
          cond: arrayIndexPresent(a, i, loc),
          then: [
            {
              kind: "varDecl",
              localId: "v.0",
              init: arrayValueRead(lowerer, a, i, elem, loc),
              loc,
            },
            {
              kind: "if",
              cond: {
                kind: "unionIsTag",
                unionId: readT.unionId,
                tag: arrayTag,
                negated: false,
                value: v,
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "varDecl",
                  localId: "in.0",
                  init: {
                    kind: "unionNarrow",
                    unionId: readT.unionId,
                    tag: arrayTag,
                    value: v,
                    type: arrayArm,
                    loc,
                  },
                  loc,
                },
                {
                  kind: "for",
                  init: { kind: "varDecl", localId: "j.0", init: numLit(0, loc), loc },
                  cond: { kind: "bin", op: "<", left: j, right: lengthOf(inner), type: BOOL, loc },
                  update: {
                    kind: "assign",
                    localId: "j.0",
                    value: { kind: "bin", op: "+", left: j, right: numLit(1, loc), type: F64, loc },
                    loc,
                  },
                  body: [
                    {
                      kind: "if",
                      cond: arrayIndexPresent(inner, j, loc),
                      then: [
                        {
                          kind: "varDecl",
                          localId: "w.0",
                          init: arrayValueRead(lowerer, inner, j, valueArm, loc),
                          loc,
                        },
                        arrayValueStore(
                          lowerer,
                          out,
                          lengthOf(out),
                          varRef("w.0", arrayValueType(lowerer, valueArm), loc),
                          valueArm,
                          loc,
                        ),
                      ],
                      else_: null,
                      loc,
                    },
                  ],
                  loc,
                },
              ],
              else_: [
                {
                  kind: "if",
                  cond: {
                    kind: "unionIsTag",
                    unionId: readT.unionId,
                    tag: valueTag,
                    negated: false,
                    value: v,
                    type: BOOL,
                    loc,
                  },
                  then: [
                    arrayValueStore(
                      lowerer,
                      out,
                      lengthOf(out),
                      {
                        kind: "unionNarrow",
                        unionId: readT.unionId,
                        tag: valueTag,
                        value: v,
                        type: valueArm,
                        loc,
                      },
                      valueArm,
                      loc,
                    ),
                  ],
                  else_: null,
                  loc,
                },
              ],
              loc,
            },
          ],
          else_: null,
          loc,
        },
      ]),
      { kind: "return", value: out, loc },
    ];
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "a.0", name: "a", type: arrT }],
      returnType: outT,
      locals: [
        { id: "a.0", name: "a", type: arrT, mutable: false },
        { id: "out.0", name: "out", type: outT, mutable: false },
        { id: "i.0", name: "i", type: F64, mutable: true },
        { id: "j.0", name: "j", type: F64, mutable: true },
        { id: "v.0", name: "v", type: readT, mutable: false },
        { id: "in.0", name: "in", type: arrayArm, mutable: false },
        { id: "w.0", name: "w", type: arrayValueType(lowerer, valueArm), mutable: false },
      ],
      body,
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [receiver], type: outT, loc };
}

/** Whether `elem` is one of the fixed tuples the checker spells positionally
 * (a record shape flagged `tuple`). A tuple holds the same values the array
 * it spells does, and `Array.prototype.flat` flattens it as that array. */
function flatTupleElem(lowerer: Lowerer, elem: IrType): elem is IrType & { kind: "record" } {
  return elem.kind === "record" && lowerer.shapes.get(elem.shapeId)?.tuple === true;
}

/** A tuple's positions in index order ("0", "1", "10", …). */
function flatTuplePositions(
  lowerer: Lowerer,
  tuple: IrType & { kind: "record" },
): readonly { name: string; type: IrType }[] {
  return [...(lowerer.shapes.get(tuple.shapeId)?.fields ?? [])].sort(
    (a, b) => Number(a.name) - Number(b.name),
  );
}

/** Whether flattening `elem` reaches a tuple's positions: a tuple element
 * itself, or a union with such an arm. An array element nests one level
 * down and stays with the array intrinsics, so it does not count here. */
function flatTupleNests(lowerer: Lowerer, elem: IrType, seen = new Set<string>()): boolean {
  if (flatTupleElem(lowerer, elem)) return true;
  if (elem.kind !== "union") return false;
  // A recursive alias can name this union again below its own arms.
  if (seen.has(elem.unionId)) return false;
  seen.add(elem.unionId);
  const arms = lowerer.unions.get(elem.unionId)?.arms ?? [];
  return arms.some((arm) => flatTupleNests(lowerer, arm, seen));
}

/** How many types one lifted `.flat` walk may visit: `flat(Infinity)` over a
 * recursive alias would otherwise walk for ever. */
const FLAT_TUPLE_WALK_BUDGET = 256;

/** The types a `.flat(depth)` walk over `elem` leaves, in order: an array or
 * tuple contributes what its elements or positions hold a level down, a
 * union what each of its arms holds, and any other value itself. Null when
 * the walk visits more types than any flattening needs, or when it would
 * look inside a checked-dynamic value (`budget.dynamic` then says so). */
function flatLeafTypes(
  lowerer: Lowerer,
  elem: IrType,
  depth: number,
  budget: { left: number; dynamic?: boolean },
): IrType[] | null {
  if (budget.left-- <= 0) return null;
  if (depth <= 0) return [elem];
  // A checked-dynamic value may hold an array, and a depth it still has to
  // flatten has no static answer for one: no typed walk leaves it.
  if (elem.kind === "dyn") {
    budget.dynamic = true;
    return null;
  }
  if (elem.kind === "array") return flatLeafTypes(lowerer, elem.elem, depth - 1, budget);
  if (flatTupleElem(lowerer, elem)) {
    const leaves: IrType[] = [];
    for (const position of flatTuplePositions(lowerer, elem)) {
      const held = flatLeafTypes(lowerer, position.type, depth - 1, budget);
      if (held === null) return null;
      leaves.push(...held);
    }
    return leaves;
  }
  if (elem.kind === "union") {
    const leaves: IrType[] = [];
    for (const arm of lowerer.unions.get(elem.unionId)?.arms ?? []) {
      const held = flatLeafTypes(lowerer, arm, depth, budget);
      if (held === null) return null;
      leaves.push(...held);
    }
    return leaves;
  }
  return [elem];
}

/** The locals and the visit budget of one lifted `.flat` walk. */
interface FlatTupleWalk {
  locals: { id: string; name: string; type: IrType; mutable: boolean }[];
  next: number;
  budget: { left: number };
}

function flatWalkerLength(arr: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "arrIntrinsic", method: "length", receiver: arr, args: [], type: F64, loc };
}

/** `value` held in a local of the walk: a tuple's positions and a union's
 * arms read it more than once. */
function flatWalkerHold(
  walk: FlatTupleWalk,
  value: IrExpr,
  loc: SrcLoc,
): { decl: IrStmt; ref: IrExpr } {
  const id = `held.${walk.next++}`;
  walk.locals.push({ id, name: "held", type: value.type, mutable: false });
  return {
    decl: { kind: "varDecl", localId: id, init: value, loc },
    ref: varRef(id, value.type, loc),
  };
}

/** Whether a tuple position can hold the ABSENT state: an elided position
 * stores it, and `.flat()` skips it as it skips an array hole, while an
 * explicitly written undefined stays present and appends as a value. Only a
 * slot whose type has an undefined arm carries the state (recordHas tells
 * the two apart at run time). */
function flatPositionMayBeAbsent(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind !== "union") return false;
  return (lowerer.unions.get(type.unionId)?.arms ?? []).some((arm) => arm.kind === "undefinedT");
}

/** One tuple position's appends, behind the presence test an elided
 * position needs: the type of a hole and of a present undefined are the
 * same, so only the slot's own absence tells them apart. */
function flatPositionAppends(
  lowerer: Lowerer,
  tuple: IrType & { kind: "record" },
  tupleRef: IrExpr,
  position: { name: string; type: IrType },
  appends: IrStmt[],
  loc: SrcLoc,
): IrStmt[] {
  if (!flatPositionMayBeAbsent(lowerer, position.type)) return appends;
  return [
    {
      kind: "if",
      cond: {
        kind: "recordHas",
        obj: tupleRef,
        shapeId: tuple.shapeId,
        field: position.name,
        type: BOOL,
        loc,
      },
      then: appends,
      else_: null,
      loc,
    },
  ];
}

/** One array read as the slot's declared element: a read carries the hole's
 * undefined arm, which the loop's presence test has already excluded. A
 * union element keeps its arms in the read's union; any other element
 * narrows to itself. Null when the read's arms do not name the element. */
function flatSlotValue(lowerer: Lowerer, read: IrExpr, elem: IrType, loc: SrcLoc): IrExpr | null {
  if (typeEquals(read.type, elem) || elem.kind === "union") return read;
  if (read.type.kind !== "union") return null;
  const tag = lowerer.armTag(read.type.unionId, elem);
  if (tag < 0) return null;
  return { kind: "unionNarrow", unionId: read.type.unionId, tag, value: read, type: elem, loc };
}

/** Statements appending what a `.flat()` walk over `value` (of `elem`)
 * leaves at `depth`: a present element of an array or position of a tuple a
 * level down, in order, and the value itself at the bottom. Holes are
 * skipped, as Array.prototype.flat skips them. Null when the walk visits
 * more types than any flattening needs. */
function flatAppendStmts(
  lowerer: Lowerer,
  walk: FlatTupleWalk,
  out: IrExpr,
  outElem: IrType,
  value: IrExpr,
  elem: IrType,
  depth: number,
  loc: SrcLoc,
): IrStmt[] | null {
  if (walk.budget.left-- <= 0) return null;
  const storeLeaf = (): IrStmt[] => {
    // A union value (an element read, a position that may be undefined) is
    // held in a local of the walk first: the store tests its arms, and a
    // temporary it declared itself would belong to the enclosing function.
    if (value.kind === "varRef" || value.type.kind !== "union")
      return [arrayValueStore(lowerer, out, flatWalkerLength(out, loc), value, outElem, loc)];
    const held = flatWalkerHold(walk, value, loc);
    return [
      held.decl,
      arrayValueStore(lowerer, out, flatWalkerLength(out, loc), held.ref, outElem, loc),
    ];
  };
  if (depth <= 0) return storeLeaf();
  if (elem.kind === "dyn") return null;
  if (elem.kind === "array") {
    const indexId = `index.${walk.next++}`;
    const listId = `list.${walk.next++}`;
    walk.locals.push({ id: listId, name: "list", type: elem, mutable: false });
    walk.locals.push({ id: indexId, name: "index", type: F64, mutable: true });
    const list = varRef(listId, elem, loc);
    const index = varRef(indexId, F64, loc);
    const read = arrayValueRead(lowerer, list, index, elem.elem, loc);
    const slot = flatSlotValue(lowerer, read, elem.elem, loc);
    if (slot === null) return null;
    const inner = flatAppendStmts(lowerer, walk, out, outElem, slot, elem.elem, depth - 1, loc);
    if (inner === null) return null;
    return [
      { kind: "varDecl", localId: listId, init: value, loc },
      {
        kind: "for",
        init: { kind: "varDecl", localId: indexId, init: numLit(0, loc), loc },
        cond: {
          kind: "bin",
          op: "<",
          left: index,
          right: flatWalkerLength(list, loc),
          type: BOOL,
          loc,
        },
        update: {
          kind: "assign",
          localId: indexId,
          value: { kind: "bin", op: "+", left: index, right: numLit(1, loc), type: F64, loc },
          loc,
        },
        body: [
          { kind: "if", cond: arrayIndexPresent(list, index, loc), then: inner, else_: null, loc },
        ],
        loc,
      },
    ];
  }
  if (flatTupleElem(lowerer, elem)) {
    const held = flatWalkerHold(walk, value, loc);
    const stmts: IrStmt[] = [held.decl];
    for (const position of flatTuplePositions(lowerer, elem)) {
      const field: IrExpr = {
        kind: "recordGet",
        obj: held.ref,
        shapeId: elem.shapeId,
        field: position.name,
        type: position.type,
        loc,
      };
      const inner = flatAppendStmts(
        lowerer,
        walk,
        out,
        outElem,
        field,
        position.type,
        depth - 1,
        loc,
      );
      if (inner === null) return null;
      stmts.push(...flatPositionAppends(lowerer, elem, held.ref, position, inner, loc));
    }
    return stmts;
  }
  if (elem.kind === "union") {
    // The value's union carries the read's extra arms; the element's own
    // arms are the ones a value can hold here.
    const valueT = value.type;
    if (valueT.kind !== "union") return null;
    const held = flatWalkerHold(walk, value, loc);
    const stmts: IrStmt[] = [held.decl];
    for (const arm of lowerer.unions.get(elem.unionId)?.arms ?? []) {
      const tag = lowerer.armTag(valueT.unionId, arm);
      if (tag < 0) return null;
      const narrowed: IrExpr = isUnitType(arm)
        ? { kind: "unitLit", unit: arm.kind === "nullT" ? "null" : "undefined", type: arm, loc }
        : { kind: "unionNarrow", unionId: valueT.unionId, tag, value: held.ref, type: arm, loc };
      const inner = flatAppendStmts(lowerer, walk, out, outElem, narrowed, arm, depth, loc);
      if (inner === null) return null;
      stmts.push({
        kind: "if",
        cond: {
          kind: "unionIsTag",
          unionId: valueT.unionId,
          tag,
          negated: false,
          value: held.ref,
          type: BOOL,
          loc,
        },
        then: inner,
        else_: null,
        loc,
      });
    }
    return stmts;
  }
  return storeLeaf();
}

/** Whether a leaf is, or holds an arm that is, a checked-dynamic value. */
function flatLeafDynamic(lowerer: Lowerer, leaf: IrType): boolean {
  if (leaf.kind === "dyn") return true;
  if (leaf.kind !== "union") return false;
  return (lowerer.unions.get(leaf.unionId)?.arms ?? []).some((arm) =>
    flatLeafDynamic(lowerer, arm),
  );
}

/** Whether the flattened element type the walk leaves is the type the
 * checker gives the call, or narrows into it: `flat(Infinity)` types as the
 * union of every literal depth (`FlatArray<T, -1 | 0 | 1 | …>[]`), whose
 * arms include the types every one of those depths leaves. */
function flatFitsDeclared(lowerer: Lowerer, outElem: IrType, declared: IrType): boolean {
  if (typeEquals(outElem, declared)) return true;
  if (declared.kind !== "union") return false;
  const arms =
    outElem.kind === "union" ? (lowerer.unions.get(outElem.unionId)?.arms ?? []) : [outElem];
  return arms.every((arm) => lowerer.armTag(declared.unionId, arm) >= 0);
}

/** How many levels `elem` nests: an array or tuple contributes one and
 * continues into what it holds, a union what its deepest arm holds. Caps at
 * 64 levels, far past any nesting a program spells. */
function flatNestLevels(
  lowerer: Lowerer,
  elem: IrType,
  nest: { seen: Set<string>; cuts: number; exact: Map<string, number> } = {
    seen: new Set(),
    cuts: 0,
    exact: new Map(),
  },
): number {
  if (elem.kind === "array") return 1 + Math.min(64, flatNestLevels(lowerer, elem.elem, nest));
  if (flatTupleElem(lowerer, elem)) {
    let deepest = 0;
    for (const position of flatTuplePositions(lowerer, elem))
      deepest = Math.max(deepest, 1 + flatNestLevels(lowerer, position.type, nest));
    return Math.min(64, deepest);
  }
  if (elem.kind !== "union") return 0;
  const known = nest.exact.get(elem.unionId);
  if (known !== undefined) return known;
  // A recursive alias can name this union again below its own arms, so the
  // unions of this path are the ones that answer: a union that two positions
  // name nests at each of their depths. A cut answers for its own path
  // alone, so a union whose arms walked without one keeps its answer for
  // the positions that name it again.
  if (nest.seen.has(elem.unionId)) {
    nest.cuts++;
    return 0;
  }
  const cuts = nest.cuts;
  nest.seen.add(elem.unionId);
  let deepest = 0;
  for (const arm of lowerer.unions.get(elem.unionId)?.arms ?? [])
    deepest = Math.max(deepest, flatNestLevels(lowerer, arm, nest));
  nest.seen.delete(elem.unionId);
  if (nest.cuts === cuts) nest.exact.set(elem.unionId, deepest);
  return deepest;
}

const FLAT_NOT_THE_RESULT =
  ".flat over tuple elements whose flattened element type is not the result type";
const FLAT_LOOKS_INSIDE_DYNAMIC =
  ".flat over tuple elements with a checked-dynamic position the depth would look inside";

/** How many levels below the receiver's elements a `.flat` walk over `arrT`
 * can reach: a depth past it flattens every level there is, so it shares
 * the walk of the depth that reaches the bottom. */
function flatTupleNesting(lowerer: Lowerer, arrT: IrType & { kind: "array" }): number {
  return Math.max(0, flatNestLevels(lowerer, arrT) - 1);
}

/** The distinct types the elements of `arrT` leave when they flatten at
 * `depth`, in order. `dynamic` when the walk would look inside a
 * checked-dynamic value; a walk past the visit budget has neither. */
function flatTupleLeaves(
  lowerer: Lowerer,
  arrT: IrType & { kind: "array" },
  depth: number,
): { leaves: IrType[] } | { dynamic: boolean } {
  const budget: { left: number; dynamic?: boolean } = { left: FLAT_TUPLE_WALK_BUDGET };
  // The walk starts one level above the receiver's elements, so those
  // elements flatten at `depth`.
  const found = flatLeafTypes(lowerer, arrT, depth + 1, budget);
  if (found === null) return { dynamic: budget.dynamic === true };
  const leaves: IrType[] = [];
  for (const leaf of found) if (!leaves.some((seen) => typeEquals(seen, leaf))) leaves.push(leaf);
  return { leaves };
}

/** Whether a value of `leaf` stores into an element of `outT`: the same
 * type, an arm of its union (every arm, for a union leaf), a value a
 * checked-dynamic slot converts, or, in a `(T | undefined)[]` of a
 * primitive T, a T or a present undefined. */
function flatLeafStores(lowerer: Lowerer, leaf: IrType, outT: IrType & { kind: "array" }): boolean {
  const outElem = outT.elem;
  if (typeEquals(leaf, outElem)) return true;
  if (outElem.kind === "dyn") return lowerer.dynConvertible(leaf);
  const arms = leaf.kind === "union" ? (lowerer.unions.get(leaf.unionId)?.arms ?? []) : [leaf];
  if (outElem.kind === "union")
    return arms.every((arm) => lowerer.armTag(outElem.unionId, arm) >= 0);
  if (outT.optionalElements !== true || !primitiveElement(outElem)) return false;
  return arms.every((arm) => arm.kind === "undefinedT" || typeEquals(arm, outElem));
}

/** Whether the checker types the call's result `never[]`: every value the
 * flattening reaches sits inside an empty tuple, so it leaves none. */
function flatLeavesNothing(lowerer: Lowerer, call: ts.CallExpression): boolean {
  const result = lowerer.typeOf(call);
  if (!lowerer.checker.isArrayType(result)) return false;
  const elem = lowerer.checker.getTypeArguments(result as ts.TypeReference)[0];
  return elem !== undefined && (elem.flags & ts.TypeFlags.Never) !== 0;
}

/** `.flat` whose walk leaves no value at all (`([] as [][]).flat()`): the
 * receiver still evaluates, and the result is a fresh empty array of the
 * checker's result type. Null when that type has no representation. */
function flatEmptyResult(receiver: IrExpr, declared: IrType | null, loc: SrcLoc): IrExpr | null {
  if (declared === null) return null;
  const empty: IrExpr | null =
    declared.kind === "array"
      ? { kind: "arrayLit", elems: [], type: declared, loc }
      : declared.kind === "dyn"
        ? { kind: "dynArrLit", elems: [], type: DYN, loc }
        : null;
  if (empty === null) return null;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: receiver, loc }],
    result: empty,
    type: empty.type,
    loc,
  };
}

/** `.flat(depth)` through the runtime's checked-dynamic flat, for an
 * `unknown[]` result (the checked-dynamic value itself) whose depth looks
 * inside checked-dynamic positions: the receiver crosses into a dynamic
 * array, each tuple as the array it spells, and the runtime flattens every
 * level the depth reaches, a zero, negative or NaN depth as a copy. */
function flatDynamic(receiver: IrExpr, depth: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "dynInvoke",
    recv: { kind: "dynFrom", value: receiver, type: DYN, loc },
    method: "flat",
    calleeName: "flat",
    args: [{ kind: "dynFrom", value: depth, type: DYN, loc }],
    type: DYN,
    loc,
  };
}

/** How many values each element of an array of `elem` appends when it
 * flattens at `depth`, when that is the same for every element: tuples all
 * the way down, whose positions are fixed. Null for an array or union level
 * the walk decides at run time, or a count no row needs. */
function flatStaticLeafCount(lowerer: Lowerer, elem: IrType, depth: number): number | null {
  if (depth <= 0) return 1;
  if (!flatTupleElem(lowerer, elem)) return null;
  let count = 0;
  for (const position of flatTuplePositions(lowerer, elem)) {
    const held = flatStaticLeafCount(lowerer, position.type, depth - 1);
    if (held === null) return null;
    count += held;
    if (count > 1 << 16) return null;
  }
  return count;
}

/** A call of the lifted walk that flattens the elements of an `arrT`
 * receiver at `depth`, appending each value it leaves to a fresh `outT`.
 * Null when the walk visits more types than any flattening needs, or a
 * read's arms do not name the element. */
function flatTupleWalkCall(
  lowerer: Lowerer,
  receiver: IrExpr,
  arrT: IrType & { kind: "array" },
  depth: number,
  outT: IrType & { kind: "array" },
  loc: SrcLoc,
): IrExpr | null {
  const outElem = outT.elem;
  const optional = outT.optionalElements === true ? ":optional" : "";
  const key = `flatTuple:${typeKey(arrT)}:${depth}:${typeKey(outElem)}${optional}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (helper === undefined) {
    const walk: FlatTupleWalk = {
      locals: [],
      next: 0,
      budget: { left: FLAT_TUPLE_WALK_BUDGET },
    };
    const a = varRef("a.0", arrT, loc);
    const out = varRef("out.0", outT, loc);
    const body = flatAppendStmts(lowerer, walk, out, outElem, a, arrT, depth + 1, loc);
    if (body === null) return null;
    // Rows of fixed tuples append the same count each: the result's storage
    // is reserved for every row up front, so a receiver without holes fills
    // it by appends. A hole appends nothing, and the presence test stays.
    const perRow = flatStaticLeafCount(lowerer, arrT.elem, depth);
    const reserve: IrStmt[] =
      perRow === null || perRow === 0
        ? []
        : [
            {
              kind: "arraySetLength",
              arr: out,
              length: {
                kind: "bin",
                op: "*",
                left: flatWalkerLength(a, loc),
                right: numLit(perRow, loc),
                type: F64,
                loc,
              },
              loc,
              reserve: true,
            },
          ];
    helper = keyedHelperName(lowerer, "%arr.flatTuple", key);
    lowerer.arrHofHelpers.set(key, helper);
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "a.0", name: "a", type: arrT }],
      returnType: outT,
      locals: [
        { id: "a.0", name: "a", type: arrT, mutable: false },
        { id: "out.0", name: "out", type: outT, mutable: false },
        ...walk.locals,
      ],
      body: [
        {
          kind: "varDecl",
          localId: "out.0",
          init: { kind: "arrayLit", elems: [], type: outT, loc },
          loc,
        },
        ...reserve,
        ...body,
        { kind: "return", value: out, loc },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [receiver], type: outT, loc };
}

/** `.flat()` over elements the checker types as tuples (`[T, U][]`, a tuple
 * of tuples, a union with a tuple arm), at a literal depth of one or more:
 * Node flattens a tuple as the array it spells, so every position appends
 * in order at every level of the depth. One lifted loop walks the levels a
 * depth reaches. A surface when the flattened element type the positions
 * and arms make is not the type the checker gives the call, so the call is
 * refused by name instead of returning an array that is not flattened. */
function flatTupleElements(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  arrT: IrType & { kind: "array" },
  remaining: number,
): { expr: IrExpr } | { surface: string } {
  const notTheResult = { surface: FLAT_NOT_THE_RESULT };
  const loc = locOf(call);
  const nesting = flatTupleNesting(lowerer, arrT);
  const depth = Math.min(remaining, nesting);
  // The checker's type for the call is the flattened element type: a shape
  // whose leaves make anything else has no lowering.
  const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
  // Rows whose every value sits inside an empty tuple (`[[]][]` two levels
  // down) leave nothing.
  if (flatLeavesNothing(lowerer, call)) {
    const empty = flatEmptyResult(receiver, declared, loc);
    return empty === null ? notTheResult : { expr: empty };
  }
  const found = flatTupleLeaves(lowerer, arrT, depth);
  // A depth that looks inside a checked-dynamic value, which may hold
  // anything, has no static answer: an `unknown[]` result takes the
  // runtime's flat, any other is refused.
  const dynamic =
    "dynamic" in found
      ? found.dynamic
      : remaining > nesting && found.leaves.some((leaf) => flatLeafDynamic(lowerer, leaf));
  if (dynamic) {
    if (declared?.kind === "dyn" && lowerer.dynConvertible(arrT))
      return { expr: flatDynamic(receiver, numLit(remaining, loc), loc) };
    return { surface: FLAT_LOOKS_INSIDE_DYNAMIC };
  }
  if ("dynamic" in found) return notTheResult;
  const arms = found.leaves;
  if (arms.length === 0) {
    const empty = flatEmptyResult(receiver, declared, loc);
    return empty === null ? notTheResult : { expr: empty };
  }
  // `unknown[]` maps to the checked-dynamic value itself, and every leaf
  // is one: `Object.entries(record as Record<string, unknown>).flat()`.
  const dynResult = declared?.kind === "dyn" && arms.every((arm) => lowerer.dynConvertible(arm));
  const declaredElem =
    declared === null ? null : declared.kind === "array" ? declared.elem : dynResult ? DYN : null;
  if (declaredElem === null) return notTheResult;
  const outElem: IrType = dynResult
    ? DYN
    : arms.length === 1
      ? arms[0]!
      : { kind: "union", unionId: lowerer.unions.intern(sortArms(arms)) };
  const converts = (arm: IrType): boolean =>
    typeEquals(arm, outElem) ||
    (outElem.kind === "union" && lowerer.armTag(outElem.unionId, arm) >= 0) ||
    (outElem.kind === "dyn" && lowerer.dynConvertible(arm));
  // The leaves' own element type when the checker's narrows into it (one
  // walk serves every depth past the nesting); otherwise the checker's
  // result type itself when every leaf stores into it (`(T | undefined)[]`
  // of a primitive T holds a T or a present undefined).
  let outT: (IrType & { kind: "array" }) | null =
    arms.every(converts) && flatFitsDeclared(lowerer, outElem, declaredElem)
      ? { kind: "array", elem: outElem }
      : null;
  if (
    outT === null &&
    declared?.kind === "array" &&
    arms.every((arm) => flatLeafStores(lowerer, arm, declared))
  )
    outT = declared;
  if (outT === null) return notTheResult;
  const walk = flatTupleWalkCall(lowerer, receiver, arrT, depth, outT, loc);
  return walk === null ? notTheResult : { expr: walk };
}

/** `.flat(depth)` over tuple rows (`[T, U][]`) with a depth only the run
 * time knows. The receiver and then the depth evaluate once; the depth's
 * ToIntegerOrInfinity picks the walk. Below one (zero, negative, NaN)
 * copies the rows, skipping holes; a depth k up to the type's nesting walks
 * k levels; one past it walks them all. Every walk appends into the
 * checker's result type, the union of what each depth leaves; an `unknown[]`
 * result takes the runtime's checked-dynamic flat for every depth. */
function flatTupleRuntimeDepth(
  lowerer: Lowerer,
  call: ts.CallExpression,
  receiver: IrExpr,
  arrT: IrType & { kind: "array" },
  depthValue: IrExpr,
  depthNode: ts.Expression,
): IrExpr {
  const loc = locOf(call);
  const subject = "array flat depth";
  if (!primitivePositionType(lowerer, depthValue.type))
    lowerer.noLowering(`${subject} of '${lowerer.fmt(depthValue.type)}' values`, depthNode);
  const recvLocal = lowerer.declareHiddenLocal("%flatReceiver", arrT);
  const recv = varRef(recvLocal.id, arrT, loc);
  const positionLocal = lowerer.declareHiddenLocal("%arrayPosition", depthValue.type);
  const depthLocal = lowerer.declareHiddenLocal("%flatDepth", F64);
  const depth = varRef(depthLocal.id, F64, loc);
  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: recvLocal.id, init: receiver, loc },
    { kind: "varDecl", localId: positionLocal.id, init: depthValue, loc },
    {
      kind: "varDecl",
      localId: depthLocal.id,
      init: positionNumber(
        lowerer,
        varRef(positionLocal.id, depthValue.type, loc),
        numLit(1, loc),
        depthNode,
        subject,
      ),
      loc,
    },
  ];
  const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
  if (declared?.kind === "dyn") {
    if (!lowerer.dynConvertible(arrT)) lowerer.noLowering(FLAT_LOOKS_INSIDE_DYNAMIC, call);
    const result = flatDynamic(recv, depth, loc);
    return { kind: "seqExpr", stmts, result, type: result.type, loc };
  }
  if (declared?.kind !== "array") lowerer.noLowering(FLAT_NOT_THE_RESULT, call);
  const outT = declared;
  const level = (k: number): IrExpr => {
    if (k === 0 && typeEquals(arrT, outT)) return flatCopyOf(recv, arrT, loc);
    const found = flatTupleLeaves(lowerer, arrT, k);
    if ("dynamic" in found)
      lowerer.noLowering(found.dynamic ? FLAT_LOOKS_INSIDE_DYNAMIC : FLAT_NOT_THE_RESULT, call);
    if (found.leaves.length === 0) return { kind: "arrayLit", elems: [], type: outT, loc };
    if (!found.leaves.every((leaf) => flatLeafStores(lowerer, leaf, outT)))
      lowerer.noLowering(FLAT_NOT_THE_RESULT, call);
    const walk = flatTupleWalkCall(lowerer, recv, arrT, k, outT, loc);
    if (walk === null) lowerer.noLowering(FLAT_NOT_THE_RESULT, call);
    return walk;
  };
  // Comparing the number with each whole level is its ToIntegerOrInfinity's
  // answer: NaN passes no comparison, a fraction compares as its integer
  // part, and Infinity passes every one.
  let result = level(0);
  const nesting = flatTupleNesting(lowerer, arrT);
  for (let k = 1; k <= nesting; k++) {
    result = {
      kind: "ternary",
      cond: { kind: "bin", op: ">=", left: depth, right: numLit(k, loc), type: BOOL, loc },
      then: level(k),
      else_: result,
      type: outT,
      loc,
    };
  }
  return { kind: "seqExpr", stmts, result, type: outT, loc };
}

/** `indexOf` and `includes` normally use the runtime's typed search helpers,
 * but an indexed array read is a `T | undefined` value. Keep that union
 * through a small lowered loop so the needle's missing state is observable:
 * indexOf and lastIndexOf skip holes, while includes treats holes as
 * undefined. The same loop also gives union-element arrays their value
 * equality rather than comparing the compiler's union boxes by pointer. */
function lowerArraySearchCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  method: "indexOf" | "lastIndexOf" | "includes",
  elem: IrType,
): IrExpr {
  const loc = locOf(call);
  const receiver = lowerer.lowerExpr(access.expression);
  if (call.arguments.nodes.some(ts.isSpreadElement))
    lowerer.noLowering(`.${method} with spread arguments`, call);
  const needle: IrExpr = call.arguments.nodes[0]
    ? lowerer.lowerExpr(call.arguments.nodes[0])
    : { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  const fromIndex: IrExpr = call.arguments.nodes[1]
    ? lowerPositionArgument(lowerer, call.arguments.nodes[1], numLit(0, loc))
    : method === "lastIndexOf"
      ? { kind: "bin", op: "/", left: numLit(1, loc), right: numLit(0, loc), type: F64, loc }
      : numLit(0, loc);
  return lowerArraySearchValues(lowerer, call, method, elem, receiver, needle, fromIndex);
}

function lowerArraySearchValues(
  lowerer: Lowerer,
  call: ts.CallExpression,
  method: "indexOf" | "lastIndexOf" | "includes",
  elem: IrType,
  receiver: IrExpr,
  needle: IrExpr,
  fromIndex: IrExpr,
): IrExpr {
  const loc = locOf(call);
  const argNode = call.arguments.nodes[0] ?? call;
  // A derived CLASS VALUE against a base-classval element widens (the same
  // pointer — identity search is exact); the coercion path owns the ABI gate.
  if (
    needle.type.kind === "classval" &&
    elem.kind === "classval" &&
    !typeEquals(needle.type, elem)
  ) {
    needle = lowerer.coerceInto(argNode, needle, elem);
  }

  // Preserve the existing fast path for an ordinary, non-union needle. Its
  // runtime implementation already has exact primitive/reference equality.
  // A promise is no such element: a conversion of it is another address
  // with the same identity, which the search helper's `===` compares.
  if (
    method !== "lastIndexOf" &&
    call.arguments.nodes.length === 1 &&
    elem.kind !== "union" &&
    elem.kind !== "bigint" &&
    elem.kind !== "promise" &&
    typeEquals(needle.type, elem)
  ) {
    return {
      kind: "arrIntrinsic",
      method,
      receiver,
      args: [needle],
      type: method === "includes" ? BOOL : F64,
      loc,
    };
  }

  let valueT = arrayValueType(lowerer, elem);

  // Checked-value elements have no separate undefined union arm. Keep
  // their runtime path; typed arrays take the state-aware helper below.
  if (valueT.kind !== "union") {
    if (method === "lastIndexOf")
      lowerer.noLowering(".lastIndexOf on an array of checked values", call);
    if (call.arguments.nodes.length > 1)
      lowerer.noLowering(`.${method} with fromIndex on '${lowerer.fmt(elem)}' elements`, call);
    if (!typeEquals(needle.type, elem)) lowerer.badType(argNode, lowerer.typeOf(argNode));
    return {
      kind: "arrIntrinsic",
      method,
      receiver,
      args: [needle],
      type: method === "includes" ? BOOL : F64,
      loc,
    };
  }

  // Search uses strict equality, never conversion to the array's element
  // type. Retain primitive needles of a different kind in the comparison
  // union so a nonmatching kind returns a miss instead of throwing.
  const needleArms =
    needle.type.kind === "union" ? lowerer.unions.get(needle.type.unionId)!.arms : [needle.type];
  const scalarNeedle = needleArms.every(
    (arm) =>
      arm.kind === "f64" ||
      arm.kind === "string" ||
      arm.kind === "bool" ||
      arm.kind === "bigint" ||
      arm.kind === "symbol" ||
      isUnitType(arm),
  );
  const valueDef = lowerer.unions.get(valueT.unionId)!;
  const valueArms = valueDef.arms;
  if (scalarNeedle && !valueArms.some((arm) => arm.kind === "func" || arm.kind === "set")) {
    const arms = [...valueArms];
    for (const arm of needleArms)
      if (!arms.some((existing) => typeEquals(existing, arm))) arms.push(arm);
    if (arms.length !== valueArms.length)
      valueT = { kind: "union", unionId: lowerer.unions.transform(valueDef, arms) };
  }
  const directNeedle =
    method === "lastIndexOf" && elem.kind !== "union" && typeEquals(needle.type, elem);
  const searchNeedle = directNeedle ? needle : lowerer.coerceInto(argNode, needle, valueT);
  // Checked dynamic extraction can copy a composite. Its new identity cannot
  // be compared to an array element as though it were the original value.
  if (
    method === "lastIndexOf" &&
    searchNeedle.kind === "dynCheck" &&
    (elem.kind === "record" || elem.kind === "array")
  ) {
    lowerer.noLowering(".lastIndexOf with a checked dynamic reference needle", call);
  }
  if (!directNeedle && !typeEquals(searchNeedle.type, valueT))
    lowerer.badType(argNode, lowerer.typeOf(argNode));
  const helper = arraySearchHelper(
    lowerer,
    method,
    elem,
    valueT,
    searchNeedle.type,
    directNeedle,
    fromIndex.type,
    call.arguments.nodes[1] ?? call,
    loc,
  );
  return {
    kind: "call",
    callee: helper,
    args: [receiver, searchNeedle, fromIndex],
    type: method === "includes" ? BOOL : F64,
    loc,
  };
}

/** SameValueZero over a static value union. `unionEq` supplies strict
 * equality for every arm; the extra f64-arm test is the only difference for
 * includes, where NaN equals NaN while +0 and -0 remain equal. */
function arraySearchEquality(
  lowerer: Lowerer,
  left: IrExpr,
  right: IrExpr,
  sameValueZero: boolean,
  loc: SrcLoc,
): IrExpr {
  if (
    left.type.kind !== "union" ||
    right.type.kind !== "union" ||
    left.type.unionId !== right.type.unionId
  ) {
    if (left.type.kind === "string" && right.type.kind === "string") {
      return { kind: "strEq", negated: false, left, right, type: BOOL, loc };
    }
    if (left.type.kind === "bigint" && right.type.kind === "bigint") {
      return {
        kind: "bin",
        op: "===",
        left: { kind: "libCall", fn: "bigint.cmp", args: [left, right], type: F64, loc },
        right: numLit(0, loc),
        type: BOOL,
        loc,
      };
    }
    return { kind: "bin", op: "===", left, right, type: BOOL, loc };
  }
  const unionId = left.type.unionId;
  const strict: IrExpr = {
    kind: "unionEq",
    unionId,
    negated: false,
    sameValue: false,
    left,
    right,
    type: BOOL,
    loc,
  };
  if (!sameValueZero) return strict;
  const numberTag = lowerer.unions.get(unionId)?.arms.findIndex((arm) => arm.kind === "f64") ?? -1;
  if (numberTag < 0) return strict;
  const leftIsNumber: IrExpr = {
    kind: "unionIsTag",
    unionId,
    tag: numberTag,
    negated: false,
    value: left,
    type: BOOL,
    loc,
  };
  const rightIsNumber: IrExpr = {
    kind: "unionIsTag",
    unionId,
    tag: numberTag,
    negated: false,
    value: right,
    type: BOOL,
    loc,
  };
  const leftNumber: IrExpr = {
    kind: "unionNarrow",
    unionId,
    tag: numberTag,
    value: left,
    type: F64,
    loc,
  };
  const rightNumber: IrExpr = {
    kind: "unionNarrow",
    unionId,
    tag: numberTag,
    value: right,
    type: F64,
    loc,
  };
  const bothNaN: IrExpr = {
    kind: "logical",
    op: "&&",
    left: {
      kind: "logical",
      op: "&&",
      left: leftIsNumber,
      right: rightIsNumber,
      type: BOOL,
      loc,
    },
    right: {
      kind: "logical",
      op: "&&",
      left: { kind: "libCall", fn: "num.isNaN", args: [leftNumber], type: BOOL, loc },
      right: { kind: "libCall", fn: "num.isNaN", args: [rightNumber], type: BOOL, loc },
      type: BOOL,
      loc,
    },
    type: BOOL,
    loc,
  };
  return { kind: "logical", op: "||", left: strict, right: bothNaN, type: BOOL, loc };
}

function arraySearchHelper(
  lowerer: Lowerer,
  method: "indexOf" | "lastIndexOf" | "includes",
  elem: IrType,
  valueT: IrType & { kind: "union" },
  needleT: IrType,
  directNeedle: boolean,
  fromT: IrType,
  fromNode: ts.Expression,
  loc: SrcLoc,
): string {
  const key = `${method}:${typeKey(elem)}:${typeKey(valueT)}:${typeKey(needleT)}:${directNeedle}:${typeKey(fromT)}`;
  const existing = lowerer.arrHofHelpers.get(key);
  if (existing) return existing;
  const name = keyedHelperName(lowerer, `%arr.${method}`, key);
  lowerer.arrHofHelpers.set(key, name);
  const arrT = arrayOf(elem);
  const resultT = method === "includes" ? BOOL : F64;
  const arrRef = varRef("a.0", arrT, loc);
  const indexRef = varRef("i.0", F64, loc);
  const needleRef = varRef("needle.0", needleT, loc);
  const stateRef = varRef("state.0", F64, loc);
  const nextRef = varRef("next.0", F64, loc);
  const fromRef = varRef("from.0", fromT, loc);
  const numberRef = varRef("number.0", F64, loc);
  const integerRef = varRef("integer.0", F64, loc);
  // Snapshot length before coercing fromIndex, then apply ToIntegerOrInfinity.
  const number = positionNumber(
    lowerer,
    fromRef,
    numLit(0, loc),
    fromNode,
    "array search position",
  );
  const integer: IrExpr = {
    kind: "ternary",
    cond: { kind: "libCall", fn: "num.isNaN", args: [numberRef], type: BOOL, loc },
    then: numLit(0, loc),
    else_: { kind: "libCall", fn: "math.trunc", args: [numberRef], type: F64, loc },
    type: F64,
    loc,
  };
  const forwardStart: IrExpr = {
    kind: "ternary",
    cond: { kind: "bin", op: "<", left: integerRef, right: numLit(0, loc), type: BOOL, loc },
    then: {
      kind: "libCall",
      fn: "math.max",
      args: [
        { kind: "bin", op: "+", left: varRef("n.0", F64, loc), right: integerRef, type: F64, loc },
        numLit(0, loc),
      ],
      type: F64,
      loc,
    },
    // Adding positive zero canonicalizes a truncated negative zero.
    else_: { kind: "bin", op: "+", left: integerRef, right: numLit(0, loc), type: F64, loc },
    type: F64,
    loc,
  };
  const start: IrExpr =
    method === "lastIndexOf"
      ? {
          kind: "ternary",
          cond: { kind: "bin", op: "<", left: integerRef, right: numLit(0, loc), type: BOOL, loc },
          then: {
            kind: "bin",
            op: "+",
            left: varRef("n.0", F64, loc),
            right: integerRef,
            type: F64,
            loc,
          },
          else_: {
            kind: "libCall",
            fn: "math.min",
            args: [
              { kind: "bin", op: "+", left: integerRef, right: numLit(0, loc), type: F64, loc },
              {
                kind: "bin",
                op: "-",
                left: varRef("n.0", F64, loc),
                right: numLit(1, loc),
                type: F64,
                loc,
              },
            ],
            type: F64,
            loc,
          },
          type: F64,
          loc,
        }
      : forwardStart;
  const rawRead: IrExpr = { kind: "arrayGet", arr: arrRef, index: indexRef, type: elem, loc };
  const missing = lowerer.wrappedUndefined(valueT, loc);
  if (!missing) throw new InternalCompilerError("array search helper needs an undefined arm");
  const optionalValue: IrExpr = {
    kind: "ternary",
    cond: { kind: "bin", op: "===", left: stateRef, right: numLit(1, loc), type: BOOL, loc },
    then: typeEquals(elem, valueT) ? rawRead : lowerer.coerceToExpected(rawRead, valueT),
    else_: missing,
    type: valueT,
    loc,
  };
  // A direct needle matches only a present value (`match` tests the state
  // first); a present undefined of a `(T | undefined)[]` (primitiveElement)
  // must not be read as T.
  const value = !directNeedle
    ? optionalValue
    : primitiveElement(elem)
      ? {
          kind: "ternary" as const,
          cond: {
            kind: "bin" as const,
            op: "===" as const,
            left: stateRef,
            right: numLit(1, loc),
            type: BOOL,
            loc,
          },
          then: rawRead,
          else_: elementPlaceholder(elem, loc),
          type: elem,
          loc,
        }
      : rawRead;
  const readT = directNeedle ? elem : valueT;
  const equal = arraySearchEquality(
    lowerer,
    varRef("value.0", readT, loc),
    needleRef,
    method === "includes",
    loc,
  );
  const match =
    method !== "includes"
      ? {
          kind: "logical" as const,
          op: "&&" as const,
          left: {
            kind: "bin" as const,
            op: directNeedle ? ("===" as const) : ("!==" as const),
            left: stateRef,
            right: numLit(directNeedle ? 1 : 0, loc),
            type: BOOL,
            loc,
          },
          right: equal,
          type: BOOL,
          loc,
        }
      : equal;
  const undefinedTag = lowerer.armTag(valueT.unionId, UNDEFINED_T);
  if (undefinedTag < 0)
    throw new InternalCompilerError("array search helper needs an undefined tag");
  const needleIsUndefined: IrExpr = directNeedle
    ? boolLit(false, loc)
    : {
        kind: "unionIsTag",
        unionId: valueT.unionId,
        tag: undefinedTag,
        negated: false,
        value: needleRef,
        type: BOOL,
        loc,
      };
  const advance: IrStmt = {
    kind: "assign",
    localId: "i.0",
    value: {
      kind: "bin",
      op: method === "lastIndexOf" ? "-" : "+",
      left: indexRef,
      right: numLit(1, loc),
      type: F64,
      loc,
    },
    loc,
  };
  const found: IrStmt = {
    kind: "if",
    cond: directNeedle ? equal : match,
    then: [{ kind: "return", value: method === "includes" ? boolLit(true, loc) : indexRef, loc }],
    else_: null,
    loc,
  };
  // A direct needle reads only value slots: an undefined or foreign
  // element written through a dynamic view has no element-typed payload.
  const visitPresent: IrStmt[] = directNeedle
    ? [
        {
          kind: "if",
          cond: { kind: "bin", op: "===", left: stateRef, right: numLit(1, loc), type: BOOL, loc },
          then: [{ kind: "varDecl", localId: "value.0", init: value, loc }, found],
          else_: null,
          loc,
        },
        advance,
      ]
    : [{ kind: "varDecl", localId: "value.0", init: value, loc }, found, advance];
  const skipHole: IrStmt[] =
    method === "lastIndexOf"
      ? [advance]
      : [
          {
            kind: "varDecl",
            localId: "next.0",
            init: {
              kind: "arrIntrinsic",
              method: "nextPresent",
              receiver: arrRef,
              args: [indexRef],
              type: F64,
              loc,
            },
            loc,
          },
          ...(method === "includes"
            ? [
                {
                  kind: "if" as const,
                  cond: needleIsUndefined,
                  then: [{ kind: "return" as const, value: boolLit(true, loc), loc }],
                  else_: null,
                  loc,
                },
              ]
            : []),
          { kind: "assign", localId: "i.0", value: nextRef, loc },
        ];
  const loopBody: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "state.0",
      init: { kind: "arrayState", arr: arrRef, index: indexRef, type: F64, loc },
      loc,
    },
    {
      kind: "if",
      cond: { kind: "bin", op: "===", left: stateRef, right: numLit(0, loc), type: BOOL, loc },
      then: skipHole,
      else_: visitPresent,
      loc,
    },
  ];
  lowerer.liftedFns.push({
    name,
    params: [
      { localId: "a.0", name: "a", type: arrT },
      { localId: "needle.0", name: "needle", type: needleT },
      { localId: "from.0", name: "from", type: fromT },
    ],
    returnType: resultT,
    locals: [
      { id: "a.0", name: "a", type: arrT, mutable: true },
      { id: "needle.0", name: "needle", type: needleT, mutable: true },
      { id: "from.0", name: "from", type: fromT, mutable: false },
      { id: "number.0", name: "number", type: F64, mutable: false },
      { id: "integer.0", name: "integer", type: F64, mutable: false },
      { id: "n.0", name: "n", type: F64, mutable: false },
      { id: "i.0", name: "i", type: F64, mutable: true },
      { id: "state.0", name: "state", type: F64, mutable: false },
      { id: "next.0", name: "next", type: F64, mutable: false },
      { id: "value.0", name: "value", type: readT, mutable: false },
    ],
    body: [
      arrayLengthDeclaration(arrT, loc),
      { kind: "varDecl", localId: "number.0", init: number, loc },
      { kind: "varDecl", localId: "integer.0", init: integer, loc },
      { kind: "varDecl", localId: "i.0", init: start, loc },
      {
        kind: "while",
        cond:
          method === "lastIndexOf"
            ? { kind: "bin", op: ">=", left: indexRef, right: numLit(0, loc), type: BOOL, loc }
            : {
                kind: "bin",
                op: "<",
                left: indexRef,
                right: varRef("n.0", F64, loc),
                type: BOOL,
                loc,
              },
        body: loopBody,
        loc,
      },
      { kind: "return", value: method === "includes" ? boolLit(false, loc) : numLit(-1, loc), loc },
    ],
    loc,
  });
  return name;
}

/** A method called on a union of tuples and arrays read as one array
 * (unionArmsView): each arm runs its own lowering on the value itself, an
 * array arm the array's method and a tuple arm the tuple's
 * (lowerTupleReadMethodCall), which reads a position only when the call
 * reaches it. So the call sees what its callback or its arguments write,
 * as it does on one array or one tuple, and an array arm keeps its
 * identity. The receiver is evaluated once, before the arguments; the
 * arguments are lowered for each arm and evaluated in the arm the value
 * holds. A method a tuple has no in-place lowering for refuses: reading a
 * copy of the tuple instead would not show those writes. A call without a
 * value (forEach) is taken as a statement only. */
function lowerUnionArmsMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  view: IrExpr,
  read: IrType & { kind: "array" },
): IrExpr {
  const loc = locOf(call);
  const method = access.name.text;
  const onArm = (arm: IrExpr): IrExpr => {
    const lowered =
      arm.type.kind === "array"
        ? lowerer.withExpressionOverride(access.expression, arm, () =>
            lowerArrayMethodCall(lowerer, call, access),
          )
        : lowerTupleReadMethodCall(lowerer, call, access, arm);
    if (lowered) return lowered;
    return lowerer.unsupported(
      "SC1090",
      call,
      `'.${method}()' on a union of tuples and arrays read as '${lowerer.fmt(read)}' (a tuple has no '.${method}()' that reads it in place, and a copy of it would not show what the call's own code writes: narrow the value to one arm first, or loop over it with for...of)`,
    );
  };
  if (view.type.kind !== "union") return onArm(view);
  const unionId = view.type.unionId;
  const arms = lowerer.unions.get(unionId)!.arms;
  const stmts: IrStmt[] = [];
  let held = view;
  if (view.kind !== "varRef") {
    const local = lowerer.declareHiddenLocal("%unionArmsReceiver", view.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: view, loc });
    held = varRef(local.id, view.type, loc);
  }
  const answers = arms.map((arm, tag) =>
    onArm({ kind: "unionNarrow", unionId, tag, value: held, type: arm, loc }),
  );
  // A call without a value (forEach) as a statement: the arm the value
  // holds runs its call. As a value it has nothing an expression could
  // choose by arm.
  if (answers.every((answer) => answer.type.kind === "void")) {
    let parent: ts.Node | undefined = call.parent;
    while (parent && ts.isParenthesizedExpression(parent)) parent = parent.parent;
    if (!parent || !ts.isExpressionStatement(parent))
      lowerer.unsupported(
        "SC1090",
        call,
        `'.${method}()' on a union of tuples and arrays read as '${lowerer.fmt(read)}' used as a value (write the call as a statement, or narrow the value to one arm first)`,
      );
    let chosen: IrStmt = { kind: "exprStmt", expr: answers[answers.length - 1]!, loc };
    for (let tag = answers.length - 2; tag >= 0; tag--) {
      chosen = {
        kind: "if",
        cond: { kind: "unionIsTag", unionId, tag, negated: false, value: held, type: BOOL, loc },
        then: [{ kind: "exprStmt", expr: answers[tag]!, loc }],
        else_: [chosen],
        loc,
      };
    }
    // The statement discards this expression's value; the calls ran above.
    return {
      kind: "seqExpr",
      stmts: [...stmts, chosen],
      result: boolLit(false, loc),
      type: BOOL,
      loc,
    };
  }
  // One type for every arm's answer: the checker's result where the arms
  // disagree (a tuple's `.find()` and an array's spell the same union).
  let type = answers[0]!.type;
  if (!answers.every((answer) => typeEquals(answer.type, type))) {
    const declared = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (!declared || declared.kind === "void")
      lowerer.unsupported(
        "SC1090",
        call,
        `'.${method}()' on a union of tuples and arrays read as '${lowerer.fmt(read)}' (its arms answer values of different representations: narrow the value to one arm first)`,
      );
    type = declared;
  }
  const coerced = answers.map((answer) =>
    typeEquals(answer.type, type) ? answer : lowerer.coerceInto(call, answer, type),
  );
  let result = coerced[coerced.length - 1]!;
  for (let tag = coerced.length - 2; tag >= 0; tag--) {
    result = {
      kind: "ternary",
      cond: { kind: "unionIsTag", unionId, tag, negated: false, value: held, type: BOOL, loc },
      then: coerced[tag]!,
      else_: result,
      type,
      loc,
    };
  }
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type, loc };
}

/** Tuple methods keep the original receiver alive through argument evaluation.
 * Callback methods read each position only when it is visited, so writes to
 * later positions through a captured alias are visible. A tuple cannot be
 * passed as the callback's array parameter without changing its identity;
 * that parameter retains an explicit representation boundary. */
export function lowerTupleReadMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  tupleReceiver?: IrExpr,
): IrExpr | null {
  if (lowerer.chainBlocked(access, call)) return null;
  const method = access.name.text;
  const search = method === "includes" || method === "indexOf" || method === "lastIndexOf";
  const predicate =
    method === "filter" ||
    method === "find" ||
    method === "findIndex" ||
    method === "some" ||
    method === "every";
  const reduction = method === "reduce" || method === "reduceRight";
  if (
    method !== "slice" &&
    method !== "map" &&
    method !== "flatMap" &&
    method !== "forEach" &&
    method !== "flat" &&
    method !== "join" &&
    method !== "at" &&
    method !== "concat" &&
    !search &&
    !predicate &&
    !reduction
  )
    return null;
  if (!lowerer.isStdlibMember(access)) return null;
  let receiverIr = tupleReceiver?.type ?? lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  let receiver: IrExpr | null = tupleReceiver ?? null;
  const checkerArray = lowerer.checkerArrayValue(access.expression);
  if (checkerArray?.type.kind === "record") {
    receiverIr = checkerArray.type;
    receiver = checkerArray;
  }
  if (receiverIr?.kind !== "record") return null;
  const shape = lowerer.shapes.get(receiverIr.shapeId);
  if (!shape?.tuple) return null;
  receiver ??= lowerer.lowerExpr(access.expression);
  if (receiver.type.kind === "dyn" && (method === "at" || method === "concat"))
    receiver = lowerer.coerceInto(access.expression, receiver, receiverIr);
  if (receiver.type.kind === "array" && (method === "at" || method === "concat")) {
    const arrayElem = receiver.type.elem;
    if (method === "at")
      return lowerer.withExpressionOverride(access.expression, receiver, () =>
        lowerArrayAtCall(lowerer, call, access, arrayElem),
      );
    return lowerTupleConcat(lowerer, call, access, receiver, arrayElem, locOf(call));
  }
  if (method === "join") {
    // Object.entries can retain its dynamic array representation behind a
    // checker tuple. Native tuples box as live references, so separator
    // evaluation can still mutate their elements before join reads them.
    // An unchecked outer array read must validate its optional payload
    // before passing the tuple to the runtime.
    if (receiver.type.kind === "union") {
      receiver = lowerer.coerceInto(access.expression, receiver, receiverIr);
    }
    const converted = lowerer.coerceInto(access.expression, receiver, DYN);
    const boxed: IrExpr =
      converted.kind === "dynFrom" && converted.value.type.kind === "record"
        ? { ...converted, liveRef: true }
        : converted;
    const joined = lowerDynDispatchMethodCall(lowerer, call, access, boxed, true);
    return joined ? lowerer.coerceInto(call, joined, STRING) : null;
  }
  if (receiver.type.kind !== "record") return null;
  const fields = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
  const arms: IrType[] = [];
  for (const field of fields) {
    const types =
      field.type.kind === "union" ? lowerer.unions.get(field.type.unionId)!.arms : [field.type];
    for (const type of types) if (!arms.some((arm) => typeEquals(arm, type))) arms.push(type);
  }
  if (arms.length === 0) {
    if (method !== "at") return null;
    const emptyLoc = locOf(call);
    if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement))
      lowerer.noLowering(`.at with ${call.arguments.nodes.length} arguments`, call);
    const indexNode = call.arguments.nodes[0];
    return lowerEmptyAt(
      lowerer,
      receiver,
      lowerPositionArgument(lowerer, indexNode, numLit(0, emptyLoc)),
      indexNode,
      call,
      emptyLoc,
    );
  }
  const elem: IrType =
    arms.length === 1 ? arms[0]! : { kind: "union", unionId: lowerer.unions.intern(arms) };
  const loc = locOf(call);
  const tuple = varRef("a.0", receiver.type, loc);
  const read = (field: (typeof fields)[number]): IrExpr =>
    lowerer.coerceInto(
      access.expression,
      {
        kind: "recordGet",
        obj: tuple,
        shapeId: receiverIr.shapeId,
        field: field.name,
        type: field.type,
        loc,
      },
      elem,
    );
  if (method === "concat") return lowerTupleConcat(lowerer, call, access, receiver, elem, loc);
  if (method === "at")
    return lowerTupleAt(lowerer, call, access, receiver, fields, read, elem, loc);
  if (search) {
    if (call.arguments.nodes.length > 2 || call.arguments.nodes.some(ts.isSpreadElement)) {
      return lowerer.noLowering(`tuple .${method} with spread or extra arguments`, call);
    }
    const arg = call.arguments.nodes[0];
    const undefinedArg = arg ? lowerStaticallyUndefinedArgument(lowerer, arg) : null;
    let needle = arg ? (undefinedArg ?? lowerer.lowerExpr(arg)) : null;
    if (!needle || isUnitType(needle.type) || needle.type.kind === "void") {
      const optional = arrayValueType(lowerer, elem);
      const wrapped =
        needle?.type.kind === "nullT"
          ? lowerer.coerceInto(arg ?? call, needle, optional)
          : lowerer.wrappedUndefined(optional, loc);
      if (!wrapped) return lowerer.noLowering(`tuple .${method} missing search value`, call);
      needle = needle ? defaultAfterUndefined(needle, wrapped) : wrapped;
    }
    const from = call.arguments.nodes[1]
      ? lowerPositionArgument(lowerer, call.arguments.nodes[1], numLit(0, loc))
      : numLit(method === "lastIndexOf" ? Infinity : 0, loc);
    const key = `tuple.${method}:${typeKey(receiver.type)}:${typeKey(needle.type)}:${typeKey(from.type)}:${call.arguments.nodes.length}`;
    let helper = lowerer.arrHofHelpers.get(key);
    const resultType = method === "includes" ? BOOL : F64;
    if (!helper) {
      helper = keyedHelperName(lowerer, `%tuple.${method}`, key);
      lowerer.arrHofHelpers.set(key, helper);
      const params = [
        { localId: "a.0", name: "a", type: receiver.type },
        { localId: "needle.0", name: "needle", type: needle.type },
        { localId: "from.0", name: "from", type: from.type },
      ];
      const result = lowerArraySearchValues(
        lowerer,
        call,
        method,
        elem,
        { kind: "arrayLit", elems: fields.map(read), type: arrayOf(elem), loc },
        varRef("needle.0", needle.type, loc),
        varRef("position.0", F64, loc),
      );
      lowerer.liftedFns.push({
        name: helper,
        params,
        returnType: resultType,
        locals: [
          ...params.map((param) => ({
            id: param.localId,
            name: param.name,
            type: param.type,
            mutable: false,
          })),
          { id: "position.0", name: "position", type: F64, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "position.0",
            init: positionNumber(
              lowerer,
              varRef("from.0", from.type, loc),
              numLit(0, loc),
              call.arguments.nodes[1] ?? call,
              "tuple search position",
            ),
            loc,
          },
          { kind: "return", value: result, loc },
        ],
        loc,
      });
    }
    return { kind: "call", callee: helper, args: [receiver, needle, from], type: resultType, loc };
  }
  if (method === "slice") {
    if (call.arguments.nodes.length > 2 || call.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(`.slice with ${call.arguments.nodes.length} arguments`, call);
    }
    const args = call.arguments.nodes.map((arg) => lowerer.lowerExpr(arg));
    args.forEach((arg, i) => {
      if (arg.type.kind !== "f64")
        lowerer.badType(call.arguments.nodes[i]!, lowerer.typeOf(call.arguments.nodes[i]!));
    });
    const resultType = arrayOf(elem);
    const key = `tuple.slice:${typeKey(receiver.type)}:${args.length}`;
    let helper = lowerer.arrHofHelpers.get(key);
    if (!helper) {
      helper = keyedHelperName(lowerer, "%tuple.slice", key);
      lowerer.arrHofHelpers.set(key, helper);
      const params = [receiver, ...args].map((arg, i) => ({
        localId: i === 0 ? "a.0" : `arg.${i}`,
        name: `arg${i}`,
        type: arg.type,
      }));
      lowerer.liftedFns.push({
        name: helper,
        params,
        returnType: resultType,
        locals: params.map((param) => ({
          id: param.localId,
          name: param.name,
          type: param.type,
          mutable: false,
        })),
        body: [
          {
            kind: "return",
            value: {
              kind: "arrIntrinsic",
              method: "slice",
              receiver: { kind: "arrayLit", elems: fields.map(read), type: resultType, loc },
              args: args.map((arg, i) => varRef(`arg.${i + 1}`, arg.type, loc)),
              type: resultType,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
    }
    return { kind: "call", callee: helper, args: [receiver, ...args], type: resultType, loc };
  }
  if (method === "flat") {
    // The positions are read when the call is made, as Array.prototype.flat
    // reads its receiver: one array of the position values, flattened by
    // the array method. A depth that is not a literal could run code
    // between the receiver's evaluation and those reads, so it is refused.
    const depth = call.arguments.nodes[0];
    if (
      call.arguments.nodes.length > 1 ||
      (depth !== undefined &&
        !ts.isNumericLiteral(depth) &&
        !(
          ts.isPrefixUnaryExpression(depth) &&
          depth.operator === ts.SyntaxKind.MinusToken &&
          ts.isNumericLiteral(depth.operand)
        ))
    ) {
      lowerer.noLowering("tuple .flat with a depth that is not a number literal", call);
    }
    const local = lowerer.declareHiddenLocal("%tupleFlat", receiver.type);
    const held = varRef(local.id, receiver.type, loc);
    const values: IrExpr = {
      kind: "arrayLit",
      elems: fields.map((field) =>
        lowerer.coerceInto(
          access.expression,
          {
            kind: "recordGet",
            obj: held,
            shapeId: receiverIr.shapeId,
            field: field.name,
            type: field.type,
            loc,
          },
          elem,
        ),
      ),
      type: arrayOf(elem),
      loc,
    };
    const flat = lowerer.withExpressionOverride(access.expression, values, () =>
      lowerArrayFlatCall(lowerer, call, access, { kind: "array", elem }),
    );
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: receiver, loc }],
      result: flat,
      type: flat.type,
      loc,
    };
  }
  if (reduction) {
    if (
      call.arguments.nodes.length < 1 ||
      call.arguments.nodes.length > 2 ||
      call.arguments.nodes.some(ts.isSpreadElement)
    ) {
      lowerer.noLowering(`tuple .${method} with ${call.arguments.nodes.length} arguments`, call);
    }
    const reducer = call.arguments.nodes[0]!;
    if (
      lowerer.checker
        .getCallSignatures(lowerer.typeOf(reducer))
        .some((signature) => signature.getParameters().length > 3)
    ) {
      lowerer.noLowering(
        `tuple .${method} callback array parameter`,
        reducer,
        "capture the original tuple explicitly to preserve its identity",
      );
    }
    return lowerTupleReduceCall(lowerer, call, method, receiver, elem, fields.map(read));
  }
  if (call.arguments.nodes.length !== 1 || call.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      `.${method} with ${call.arguments.nodes.length} arguments`,
      call,
      "the thisArg parameter has no lowering — use an arrow function",
    );
  }
  const callback = call.arguments.nodes[0]!;
  // Check before the array HOF adapter can create a tuple-to-array copy.
  const signatures = lowerer.checker.getCallSignatures(lowerer.typeOf(callback));
  if (signatures.some((signature) => signature.getParameters().length > 2)) {
    lowerer.noLowering(
      `tuple .${method} callback array parameter`,
      callback,
      "capture the original tuple explicitly to preserve its identity",
    );
  }
  if (predicate) {
    return lowerTuplePredicateCall(lowerer, call, method, receiver, elem, fields.map(read));
  }
  if (method === "forEach") {
    return lowerTupleForEachCall(lowerer, call, receiver, elem, fields.map(read));
  }
  const { fnArg, arity } = lowerArrayCallback(lowerer, callback, [elem], receiver.type);
  const ret = fnArg.type.ret;
  if (ret.kind === "void" || ret.kind === "func") lowerer.badType(call, lowerer.typeOf(call));
  if (
    method === "flatMap" &&
    (ret.kind === "dyn" || (ret.kind === "record" && lowerer.shapes.get(ret.shapeId)?.tuple))
  ) {
    return {
      kind: "dynInvoke",
      recv: { kind: "dynFrom", value: receiver, type: DYN, loc },
      method: "flatMap",
      calleeName: ts.getTextOfNode(access),
      args: [{ kind: "dynFrom", value: fnArg, type: DYN, loc }],
      type: DYN,
      loc,
    };
  }
  if (
    method === "flatMap" &&
    ret.kind === "union" &&
    lowerer.unions.get(ret.unionId)!.arms.some((arm) => arm.kind === "array")
  ) {
    lowerer.noLowering(
      "tuple .flatMap callback mixing array and scalar results",
      callback,
      "return an array from every path",
    );
  }
  const flatten = method === "flatMap" && ret.kind === "array";
  const outElem = flatten ? ret.elem : callbackArrayElement(lowerer, call, ret);
  requireProducedArrayElement(lowerer, call, `'.${method}()'`, outElem);
  const outType = arrayOf(outElem);
  const key = `tuple.${method}:${typeKey(receiver.type)}:${typeKey(fnArg.type)}:${typeKey(outElem)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, `%tuple.${method}`, key);
    lowerer.arrHofHelpers.set(key, helper);
    const out = varRef("out.0", outType, loc);
    const result = varRef("r.0", ret, loc);
    const outputLength: IrExpr = {
      kind: "arrIntrinsic",
      method: "length",
      receiver: out,
      args: [],
      type: F64,
      loc,
    };
    const body: IrStmt[] = [
      {
        kind: "varDecl",
        localId: "out.0",
        init: { kind: "arrayLit", elems: [], type: outType, loc },
        loc,
      },
    ];
    for (const field of fields) {
      const invocation: IrExpr = {
        kind: "callValue",
        callee: varRef("f.0", fnArg.type, loc),
        args: [read(field), numLit(Number(field.name), loc)].slice(0, arity),
        type: ret,
        loc,
      };
      body.push(
        field === fields[0]
          ? { kind: "varDecl", localId: "r.0", init: invocation, loc }
          : { kind: "assign", localId: "r.0", value: invocation, loc },
      );
      if (flatten) {
        const index = varRef("i.0", F64, loc);
        body.push(
          countedFor(
            loc,
            { kind: "arrIntrinsic", method: "length", receiver: result, args: [], type: F64, loc },
            () => [
              {
                kind: "if",
                cond: arrayIndexPresent(result, index, loc),
                then: [
                  {
                    kind: "varDecl",
                    localId: "inner.0",
                    init: arrayValueRead(lowerer, result, index, outElem, loc),
                    loc,
                  },
                  arrayValueStore(
                    lowerer,
                    out,
                    outputLength,
                    varRef("inner.0", arrayValueType(lowerer, outElem), loc),
                    outElem,
                    loc,
                  ),
                ],
                else_: null,
                loc,
              },
            ],
          ),
        );
      } else {
        body.push(arrayValueStore(lowerer, out, outputLength, result, outElem, loc));
      }
    }
    body.push({ kind: "return", value: out, loc });
    lowerer.liftedFns.push({
      name: helper,
      params: [
        { localId: "a.0", name: "a", type: receiver.type },
        { localId: "f.0", name: "f", type: fnArg.type },
      ],
      returnType: outType,
      locals: [
        { id: "a.0", name: "a", type: receiver.type, mutable: false },
        { id: "f.0", name: "f", type: fnArg.type, mutable: false },
        { id: "out.0", name: "out", type: outType, mutable: false },
        { id: "r.0", name: "r", type: ret, mutable: true },
        ...(flatten
          ? [
              { id: "i.0", name: "i", type: F64, mutable: true },
              {
                id: "inner.0",
                name: "inner",
                type: arrayValueType(lowerer, outElem),
                mutable: false,
              },
            ]
          : []),
      ],
      body,
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [receiver, fnArg], type: outType, loc };
}

/** `a.at(i)` — the es2022 relative-index read. Desugars to an interned
 * helper over existing IR nodes, ToIntegerOrInfinity-exact: the index
 * truncates toward zero (floor for non-negatives, mirrored floor for
 * negatives, NaN → 0), negatives wrap by the length once, and anything
 * still outside [0, n) answers the undefined arm — never a bounds throw.
 * The result is the checker's own `T | undefined` union, the find
 * machinery's wrap rules (an undefined-armed element type passes
 * through). */
function lowerArrayAtCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  elem: IrType,
): IrExpr {
  const loc = locOf(call);
  if (call.arguments.nodes.some(ts.isSpreadElement))
    lowerer.noLowering(".at with spread arguments", call);
  const receiver = lowerer.lowerExpr(access.expression);
  const indexNode = call.arguments.nodes[0];
  return arrayAtValue(
    lowerer,
    call,
    elem,
    receiver,
    lowerPositionArgument(lowerer, indexNode, numLit(0, loc)),
    indexNode,
    loc,
  );
}

/** `receiver.at(index)` with both sides already lowered: the shared
 * `%arr.at` helper reads the one slot the index selects. */
function arrayAtValue(
  lowerer: Lowerer,
  call: ts.CallExpression,
  elem: IrType,
  receiver: IrExpr,
  index: IrExpr,
  indexNode: ts.Expression | undefined,
  loc: SrcLoc,
): IrExpr {
  const resultT = lowerer.irTypeOf(call);
  if (resultT.kind === "undefinedT" || resultT.kind === "void")
    return lowerEmptyAt(lowerer, receiver, index, indexNode, call, loc);
  const present = resultT.kind === "dyn" ? DYN : resultT;
  const undefTag = resultT.kind === "union" ? lowerer.armTag(resultT.unionId, UNDEFINED_T) : -1;
  if (resultT.kind === "union" && undefTag < 0) lowerer.badType(call, lowerer.typeOf(call));
  const key = `at:${typeKey(elem)}:${typeKey(resultT)}:${typeKey(index.type)}`;
  let name = lowerer.arrHofHelpers.get(key);
  if (!name) {
    name = keyedHelperName(lowerer, "%arr.at", key);
    lowerer.arrHofHelpers.set(key, name);
    const arrT = arrayOf(elem);

    const t = varRef("t.0", F64, loc);
    const i = varRef("i.0", index.type, loc);
    const number = varRef("number.0", F64, loc);
    const n = varRef("n.0", F64, loc);
    const found = lowerer.coerceToExpected(
      arrayValueRead(lowerer, varRef("a.0", arrT, loc), t, elem, loc),
      present,
    );
    const miss: IrExpr =
      resultT.kind === "union"
        ? {
            kind: "unionWrap",
            unionId: resultT.unionId,
            tag: undefTag,
            value: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
            type: resultT,
            loc,
          }
        : dynUndefinedExpr(loc);
    const floorOf = (e: IrExpr): IrExpr => ({
      kind: "libCall",
      fn: "math.floor",
      args: [e],
      type: F64,
      loc,
    });
    const lt = (l: IrExpr, r: IrExpr): IrExpr => ({
      kind: "bin",
      op: "<",
      left: l,
      right: r,
      type: BOOL,
      loc,
    });
    const body: IrStmt[] = [
      arrayLengthDeclaration(arrT, loc),
      {
        kind: "varDecl",
        localId: "number.0",
        init: positionNumber(lowerer, i, numLit(0, loc), indexNode ?? call, "array at position"),
        loc,
      },
      // ToIntegerOrInfinity: floor is trunc for i >= 0; negatives mirror
      // (trunc(i) = -floor(-i)); NaN becomes 0. ±Infinity floors to
      // itself and falls out of range below, exactly the spec.
      { kind: "varDecl", localId: "t.0", init: floorOf(number), loc },
      {
        kind: "if",
        cond: lt(number, numLit(0, loc)),
        then: [
          {
            kind: "assign",
            localId: "t.0",
            value: {
              kind: "bin",
              op: "-",
              left: numLit(0, loc),
              right: floorOf({
                kind: "bin",
                op: "-",
                left: numLit(0, loc),
                right: number,
                type: F64,
                loc,
              }),
              type: F64,
              loc,
            },
            loc,
          },
        ],
        else_: null,
        loc,
      },
      {
        kind: "if",
        cond: { kind: "libCall", fn: "num.isNaN", args: [number], type: BOOL, loc },
        then: [{ kind: "assign", localId: "t.0", value: numLit(0, loc), loc }],
        else_: null,
        loc,
      },
      {
        kind: "if",
        cond: lt(t, numLit(0, loc)),
        then: [
          {
            kind: "assign",
            localId: "t.0",
            value: { kind: "bin", op: "+", left: t, right: n, type: F64, loc },
            loc,
          },
        ],
        else_: null,
        loc,
      },
      {
        kind: "if",
        cond: lt(t, numLit(0, loc)),
        then: [{ kind: "return", value: miss, loc }],
        else_: null,
        loc,
      },
      {
        kind: "if",
        cond: { kind: "bin", op: ">=", left: t, right: n, type: BOOL, loc },
        then: [{ kind: "return", value: miss, loc }],
        else_: null,
        loc,
      },
      { kind: "return", value: found, loc },
    ];
    lowerer.liftedFns.push({
      name,
      params: [
        { localId: "a.0", name: "a", type: arrT },
        { localId: "i.0", name: "i", type: index.type },
      ],
      returnType: resultT,
      locals: [
        { id: "a.0", name: "a", type: arrT, mutable: true },
        { id: "i.0", name: "i", type: index.type, mutable: false },
        { id: "n.0", name: "n", type: F64, mutable: false },
        { id: "number.0", name: "number", type: F64, mutable: false },
        { id: "t.0", name: "t", type: F64, mutable: true },
      ],
      body,
      loc,
    });
  }
  return { kind: "call", callee: name, args: [receiver, index], type: resultT, loc };
}

/** `.at()` on a receiver that can hold no element: the receiver and the
 * index still evaluate and convert, and the call answers undefined. */
function lowerEmptyAt(
  lowerer: Lowerer,
  receiver: IrExpr,
  index: IrExpr,
  indexNode: ts.Expression | undefined,
  call: ts.CallExpression,
  loc: SrcLoc,
): IrExpr {
  const held = lowerer.declareHiddenLocal("%emptyAtIndex", index.type);
  const number = positionNumber(
    lowerer,
    varRef(held.id, index.type, loc),
    numLit(0, loc),
    indexNode ?? call,
    "empty at position",
  );
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "exprStmt", expr: receiver, loc },
      { kind: "varDecl", localId: held.id, init: index, loc },
      { kind: "exprStmt", expr: number, loc },
    ],
    result: dynUndefinedExpr(loc),
    type: DYN,
    loc,
  };
}

interface TupleFields {
  shapeId: string;
  fields: readonly { name: string; type: IrType }[];
  elem: IrType;
}

/** A tuple record type's sorted positions and their union element type. */
function tupleFields(lowerer: Lowerer, type: IrType): TupleFields | null {
  if (type.kind !== "record") return null;
  const shape = lowerer.shapes.get(type.shapeId);
  if (!shape?.tuple || shape.fields.length === 0) return null;
  const fields = [...shape.fields].sort((a, b) => Number(a.name) - Number(b.name));
  const arms: IrType[] = [];
  for (const field of fields) {
    const types =
      field.type.kind === "union" ? lowerer.unions.get(field.type.unionId)!.arms : [field.type];
    for (const type of types) if (!arms.some((arm) => typeEquals(arm, type))) arms.push(type);
  }
  const elem: IrType =
    arms.length === 1 ? arms[0]! : { kind: "union", unionId: lowerer.unions.intern(arms) };
  return { shapeId: type.shapeId, fields, elem };
}

/** `t.at(i)` on a record tuple: the helper takes the tuple and the index, so
 * the index evaluates before the helper reads the position it selects. */
function lowerTupleAt(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver: IrExpr,
  fields: readonly { name: string; type: IrType }[],
  read: (field: { name: string; type: IrType }) => IrExpr,
  elem: IrType,
  loc: SrcLoc,
): IrExpr {
  if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement))
    lowerer.noLowering(`.at with ${call.arguments.nodes.length} arguments`, call);
  const indexNode = call.arguments.nodes[0];
  const index = lowerPositionArgument(lowerer, indexNode, numLit(0, loc));
  const resultT = lowerer.irTypeOf(call);
  const key = `tuple.at:${typeKey(receiver.type)}:${typeKey(index.type)}`;
  let helper = lowerer.arrHofHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%tuple.at", key);
    lowerer.arrHofHelpers.set(key, helper);
    const params = [
      { localId: "a.0", name: "a", type: receiver.type },
      { localId: "i.0", name: "i", type: index.type },
    ];
    const positions: IrExpr = {
      kind: "arrayLit",
      elems: fields.map(read),
      type: arrayOf(elem),
      loc,
    };
    lowerer.liftedFns.push({
      name: helper,
      params,
      returnType: resultT,
      locals: [
        ...params.map((param) => ({
          id: param.localId,
          name: param.name,
          type: param.type,
          mutable: false,
        })),
        { id: "number.0", name: "number", type: F64, mutable: false },
      ],
      body: [
        {
          kind: "varDecl",
          localId: "number.0",
          init: positionNumber(
            lowerer,
            varRef("i.0", index.type, loc),
            numLit(0, loc),
            indexNode ?? call,
            "tuple at position",
          ),
          loc,
        },
        {
          kind: "return",
          value: arrayAtValue(
            lowerer,
            call,
            elem,
            positions,
            varRef("number.0", F64, loc),
            indexNode,
            loc,
          ),
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [receiver, index], type: resultT, loc };
}

/** `t.concat(...)` on a tuple: the receiver's positions and every tuple
 * argument's positions spread one level, read inside the helper after every
 * argument has evaluated, as Array.prototype.concat copies them. */
function lowerTupleConcat(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver: IrExpr,
  receiverElem: IrType,
  loc: SrcLoc,
): IrExpr {
  const nodes = call.arguments.nodes;
  const args = nodes.map((argNode) => {
    if (ts.isSpreadElement(argNode))
      lowerer.unsupported(
        "SC1090",
        argNode,
        "spread arguments to concat (pass the array itself — concat already spreads array arguments)",
      );
    const arg = lowerer.lowerExpr(argNode);
    const checked = lowerer.mapTypeOf(lowerer.typeOf(argNode));
    if (
      checked?.kind === "record" &&
      lowerer.shapes.get(checked.shapeId)?.tuple &&
      tupleFields(lowerer, arg.type) === null &&
      arg.type.kind !== "array" &&
      arg.type.kind !== "dyn"
    )
      lowerer.unsupported(
        "SC1090",
        argNode,
        "concat of a tuple argument the compiler holds as a union (narrow it to the tuple first)",
      );
    return arg;
  });
  const tuples = args.map((arg) => tupleFields(lowerer, arg.type));
  const shape: (IrType | null | "dyn")[] = args.map((arg, i) => {
    const tuple = tuples[i];
    if (tuple != null) return tuple.elem;
    if (arg.type.kind === "array") return arg.type.elem;
    if (arg.type.kind === "dyn") return "dyn";
    return null;
  });
  const resultElem = widenedConcatElement(
    lowerer,
    receiverElem,
    shape,
    nodes.map((node) => lowerer.mapTypeOf(lowerer.typeOf(node))),
  );
  const helper = arrayConcatHelper(lowerer, resultElem, shape, call, loc, receiverElem);
  const type = resultElem === receiverElem ? arrayOf(receiverElem) : arrayOf(resultElem);
  const receiverTuple = tupleFields(lowerer, receiver.type);
  const spread = (value: IrExpr, tuple: TupleFields | null): IrExpr =>
    tuple === null
      ? value
      : {
          kind: "arrayLit",
          elems: tuple.fields.map((field) =>
            lowerer.coerceInto(
              call,
              {
                kind: "recordGet",
                obj: value,
                shapeId: tuple.shapeId,
                field: field.name,
                type: field.type,
                loc,
              },
              tuple.elem,
            ),
          ),
          type: arrayOf(tuple.elem),
          loc,
        };
  const element = (value: IrExpr, i: number): IrExpr =>
    shape[i] === null ? lowerer.coerceInto(nodes[i]!, value, resultElem) : value;
  if (receiverTuple === null && tuples.every((tuple) => tuple == null))
    return {
      kind: "call",
      callee: helper,
      args: [receiver, ...args.map((arg, i) => element(arg, i))],
      type,
      loc,
    };
  const key = `tuple.concat:${typeKey(receiver.type)}:${args.map((arg) => typeKey(arg.type)).join(":")}:${typeKey(resultElem)}`;
  let wrapper = lowerer.arrHofHelpers.get(key);
  if (!wrapper) {
    wrapper = keyedHelperName(lowerer, "%tuple.concat", key);
    lowerer.arrHofHelpers.set(key, wrapper);
    const params = [
      { localId: "a.0", name: "a", type: receiver.type },
      ...args.map((arg, i) => ({ localId: `x.${i}`, name: `x${i}`, type: arg.type })),
    ];
    lowerer.liftedFns.push({
      name: wrapper,
      params,
      returnType: type,
      locals: params.map((param) => ({
        id: param.localId,
        name: param.name,
        type: param.type,
        mutable: false,
      })),
      body: [
        {
          kind: "return",
          value: {
            kind: "call",
            callee: helper,
            args: [
              spread(varRef("a.0", receiver.type, loc), receiverTuple),
              ...args.map((arg, i) =>
                element(spread(varRef(`x.${i}`, arg.type, loc), tuples[i] ?? null), i),
              ),
            ],
            type,
            loc,
          },
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: wrapper, args: [receiver, ...args], type, loc };
}

/** `a.concat(...)` as the checked-dynamic concat: the receiver (already
 * lowered) and the arguments evaluate in order, and the runtime spreads each
 * argument that is an array and appends every other one, as JavaScript does.
 * The result is the checked-dynamic array, so elements of any types keep
 * their values; a typed use of it converts with the checked conversion. */
function dynamicConcat(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver: IrExpr,
  loc: SrcLoc,
): IrExpr {
  return {
    kind: "dynInvoke",
    recv: lowerer.coerceToExpected(receiver, DYN),
    method: "concat",
    calleeName: ts.getTextOfNode(access),
    args: call.arguments.nodes.map((argNode) => lowerer.lowerExprExpecting(argNode, DYN)),
    type: DYN,
    loc,
  };
}
