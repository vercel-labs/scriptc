import { strictUndeclaredGlobalTarget } from "../strict-undeclared-writes.js";

/* Binary operators: arithmetic, comparisons and equality, logical and nullish pairs, and string conversion for concatenation. */
import { lowerSloppyGlobalReceiver } from "../lower-global-value.js";
import { lowerCjsExportsObjectWrite } from "../cjs-exports-object-value.js";
import {
  isConsoleExpression,
  isConsoleObjectRead,
  refuseConsoleRecordComparison,
  soleRecordArm,
} from "../coercions/console-records.js";
import { consoleMemberWriteExpr, isConsoleMemberTarget } from "../console-overrides.js";
import { lowerStaticPrivateAssignment } from "../private-statics.js";
import { keyedHelperName } from "../stable-names.js";
import * as ts from "../../ts7/adapter.js";
import { nodeGlobalObjectOf } from "../node-value-reads.js";
import {
  PROCESS_EMIT,
  PROCESS_REALLY_EXIT,
  processOverrideWriteValue,
} from "../process-overrides.js";
import { withoutParentheses } from "../../outer-expressions.js";
import { bindingNeverReassigned } from "../../binding-writes.js";
import { stdlibGlobalNameOf } from "../surfaces.js";
import {
  lowerOptionalIndex,
  splitUndefinedIndex,
  undefinedTypedArrayKeyFence,
} from "../undefined-index.js";
import { cleanFuncAdaptable } from "../coercions/function-adapters.js";
import { checkedNarrowOperand } from "../coercions/unions.js";
import { type Lowerer, jsFuncNameOf } from "../lowerer.js";
import { processStreamMemberOf } from "../builtins/process.js";
import { refuseCopiedStore } from "../structural-instances.js";
import { recordMayKeepSource } from "../record-sources.js";
import { recordStringCall } from "../record-links.js";
import {
  BIGINT_T,
  BOOL,
  DYN,
  DYN_HANDLE_KINDS,
  F64,
  NULL_T,
  type IrExpr,
  type IrStmt,
  type IrType,
  REF_TRUTHY_KINDS,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  canBoxFuncIntoDyn,
  isUnitType,
  typeEquals,
  sortArms,
  typeKey,
  unionContainerArmsOk,
} from "../../../ir/ir.js";
import { isReadOnlyEvaluation, isSafeToDiscard, isSafeToRepeat } from "./evaluation-safety.js";
import {
  bigintCompoundValue,
  compoundUnsupported,
  concatOperand,
  constructorGlobalTypeof,
  deferredSlotOr,
  dynCompoundValue,
  lowerAbsenceProbe,
  lowerDynMemberAssignment,
  lowerDereferencedElementAssignment,
  lowerOperatorNumber,
  lowerPresenceOperand,
  nullishBranches,
  operandPairs,
  operatorUnsupported,
  runtimeOptionalStorageOperand,
  symbolFieldInfo,
  typeofAnswerOf,
} from "../lower-exprs.js";
import { COMPOUND_ASSIGN_OPS, type CompoundOp, NARROW_FIRST } from "../surfaces.js";
import { lowerElementCompoundParts } from "./element-access.js";
import { isRuntimeOptionalHttp2StreamRead } from "./narrowing.js";
import { InternalCompilerError } from "../../../errors.js";
import { isJsSourceFile, isJsWriteTarget7, isStrictCode, locOf } from "../../program.js";
import { findStaticOn, storedClassValueType } from "../lower-classes.js";
import { builtinClassKind } from "../builtins/builtin-class-dyn.js";
import { hasRuntimeStatics, runtimeStaticDefines } from "../class-runtime-statics.js";
import { constantCondition } from "../constant-conditions.js";
import { tryLowerExpression } from "./try-lower-expression.js";
import {
  fenceNodeModuleMutation,
  isNodeModuleHandle,
  lowerRequireCacheHas,
} from "../lower-node-module.js";
import { fenceCopiedKeyedWrite } from "./asserted-receiver.js";
import { errorToStringCall } from "../error-methods.js";
import {
  classToStringConversion,
  classUnionToString,
  type StringConversionHint,
} from "../class-to-primitive.js";
import {
  genericDeclarationBehindValue,
  noteDynamicIdentityComparison,
  notePinnedIdentityComparison,
} from "../generic-functions.js";
import { isPerfEntryType, lowerPerfHandlerWrite, perfEntryTag } from "../builtins/performance.js";
import { isX509Type, x509ToString } from "../builtins/x509.js";
import { guardNullProto, nullProtoRecordShape } from "../null-prototype.js";
import { boolLit, dynUndefinedExpr, numLit, strLit, varRef } from "../../../ir/build.js";
import { throwTypeError } from "../primitive-throws.js";
import { lowerUrlAssignment } from "../builtins/url.js";
import { lowerClassPrototypeComputedAssignment } from "../class-prototypes.js";
import { lowerShortCircuitAssignment } from "./nullish-assignment.js";
import { lowerEventObjectPropertyWrite } from "../lower-event-target.js";
import { lowerAbortHandlePropertyWrite } from "../builtins/abort-signal.js";
import { lowerFieldCompoundValue } from "./updates.js";
import { fenceReadonlyExpandoWrite } from "../lower-expando.js";
import { nsWritableTarget } from "../lower-namespaces.js";
import {
  arrayValueStore,
  arrayValueType,
  tryLowerBytesReadNumberEquality,
} from "../array-values.js";
import {
  cjsExportMemberWriteGlobalOf,
  cjsInFileExportGlobalOf,
  cjsPartialExportMirror,
} from "../cjs-exports-object.js";
import { cjsRuntimeOptionalExportStorage } from "../cjs-inline-require.js";
import { lowerUnionFieldWrite } from "./union-fields.js";
import { dynamicArrayOperand, emptyArrayLiteralArm } from "./array-literals.js";
import { lowerAbstractEquality } from "../abstract-equality.js";
import { lowerInExpression } from "./relational.js";
import { lowerDynTypeofTest, lowerErrorCodeTypeofTest, withTypeofTestCycleRead } from "./typeof.js";
import { builtinClassRefOf, sameBuiltinClass } from "../builtins/class-values.js";
import {
  lowerRuntimeConstructorIs,
  runtimeConstructorReceiver,
} from "../builtins/runtime-constructor.js";
import { lowerInstanceConstructorIs } from "../class-instance-constructor.js";
import { refuseShadowedImplicitReader } from "../handle-properties.js";
import { tryLowerIndexedComparison } from "../indexed-comparison.js";
import { lowerUnionEquality, sameNamespace, tagEqualityMayMissAlias } from "../strict-equality.js";
import { withUnitArm } from "../../type-mapper.js";
import { npmStaticPackageOfPath } from "../../npm-static.js";
import { lowerWebAssemblyTypeof } from "../builtins/webassembly.js";
import { lowerEnvironmentIdentity } from "../builtins/environment.js";
import { builtinConstructorText } from "../held-constructors.js";
import { lowerArgumentsObjectInstanceOf } from "../arguments-object.js";
import { plainObjectPrototypeComparison } from "../builtins/reflection.js";

/** `v === undefined` / `v !== null` — the narrowing tests for unit-armed
 * unions. A union operand compared with a unit literal lowers to a
 * runtime TAG test (unionIsTag); afterwards tsc's control-flow narrowing
 * types the branches and reads bridge through maybeNarrow as usual. When
 * the checker already narrowed the non-literal side PAST the union
 * (`w = 5; if (w !== null)`), the comparison is statically decided and
 * folds to a bool literal, and soundness rests on the same narrowing
 * proof unionNarrow relies on. The same holds for an operand whose type
 * never held the unit (`count() === undefined` over a number result):
 * the answer is decided, and the operand is still evaluated when that is
 * observable (decidedAfter). Null when neither side is a unit literal
 * (not a unit comparison). */
export function lowerUnitComparison(
  lowerer: Lowerer,
  left: IrExpr,
  right: IrExpr,
  negated: boolean,
  loc: SrcLoc,
): IrExpr | null {
  const unit = left.kind === "unitLit" ? left : right.kind === "unitLit" ? right : null;
  if (!unit) return null;
  const other = unit === left ? right : left;
  if (other.kind === "unitLit") {
    // Two unit literals (`undefined === undefined`): statically decided.
    return { kind: "boolLit", value: (other.unit === unit.unit) !== negated, type: BOOL, loc };
  }
  const slot = lowerer.deferredFieldSlot(other);
  if (slot) return lowerUnitComparison(lowerer, slot, unit, negated, loc);
  // A binding the checker narrowed past the unit can still hold it at
  // runtime when its value came from an unassigned deferred-init field;
  // the stored tag answers either way.
  if (
    other.kind === "unionNarrow" &&
    other.value.kind === "varRef" &&
    other.value.type.kind === "union" &&
    lowerer.armTag(other.value.type.unionId, unit.type) >= 0
  )
    return lowerUnitComparison(lowerer, other.value, unit, negated, loc);
  // The same for a narrowed value whose read has to be evaluated anyway
  // (`decl.name === undefined` through a getter, where the slot holds
  // `Name | undefined` and this declaration's type says `Name`): the value
  // under the narrow is evaluated once and its tag answers. A read with
  // nothing to evaluate folds with the narrowing, below.
  {
    const narrowed = narrowedUnion(lowerer, other);
    if (narrowed !== null && !isSafeToDiscard(narrowed))
      return lowerUnitComparison(lowerer, narrowed, unit, negated, loc);
  }
  if (other.type.kind === "union") {
    const tag = lowerer.armTag(other.type.unionId, unit.type);
    if (tag < 0) {
      // A union WITHOUT that unit arm: legal TS (`miss === null` on a
      // `number | undefined` — null/undefined guard comparisons are
      // permitted against nullable-adjacent types), and === never
      // coerces, so the answer is the constant `negated`. The literal
      // must NOT flow into the union representation (the unionEq
      // fallback would coerce it through the stranded-arm trap and
      // throw where Node answers false). JS still evaluates the
      // operand, so a non-droppable one (`xs.find(f) === null` — the
      // callback's effects are observable) rides one throwaway tag
      // test; droppable reads fold to the bare literal.
      const answer: IrExpr = { kind: "boolLit", value: negated, type: BOOL, loc };
      if (isSafeToDiscard(other)) return answer;
      const evalOnce: IrExpr = {
        kind: "unionIsTag",
        unionId: other.type.unionId,
        tag: 0,
        negated: false,
        value: other,
        type: BOOL,
        loc,
      };
      return {
        kind: "logical",
        op: negated ? "||" : "&&",
        left: evalOnce,
        right: answer,
        type: BOOL,
        loc,
      };
    }
    return {
      kind: "unionIsTag",
      unionId: other.type.unionId,
      tag,
      negated,
      value: other,
      type: BOOL,
      loc,
    };
  }
  // A process.env read tsc narrowed past its union (an earlier write to
  // the same key): the environment is VOLATILE — `delete process.env.K`
  // undoes the write the narrowing rode on — so folding would bake a
  // stale answer. Compare the fresh read's union tag instead.
  const envRead = volatileEnvRead(other);
  if (envRead && envRead.type.kind === "union") {
    const tag = lowerer.armTag(envRead.type.unionId, unit.type);
    if (tag >= 0) {
      return {
        kind: "unionIsTag",
        unionId: envRead.type.unionId,
        tag,
        negated,
        value: envRead,
        type: BOOL,
        loc,
      };
    }
  }
  // A VOID-typed operand (`foo() === undefined` where foo's declared
  // return is undefined/void — the mapping folds both to void): JS
  // yields undefined from such a call, so the compare is TRUE-when-equal
  // — the opposite of the never-holds-units fold below — and the IR has
  // no value (nor a sequence form to keep the call's effects). Fall
  // through to the caller's comparison fence instead of folding a lie.
  if (other.type.kind === "void") return null;
  // Non-union operand: it can never hold undefined/null at runtime (the
  // checker narrowed it to a concrete arm), so `=== unit` is false and
  // `!== unit` is true. JavaScript still evaluates the operand.
  return decidedAfter(lowerer, other, negated, loc);
}

/** The union value under a narrow of `e`, checked or not: what a
 * narrowed read actually reads. Null when `e` is not a narrow of a union. */
function narrowedUnion(lowerer: Lowerer, e: IrExpr): IrExpr | null {
  const under = e.kind === "unionNarrow" ? e.value : checkedNarrowOperand(lowerer, e);
  return under !== null && under.type.kind === "union" ? under : null;
}

/** A comparison whose answer is decided statically, over an operand
 * JavaScript still evaluates: `count() === undefined` calls `count`, and a
 * checked conversion inside the operand throws as it would anywhere else.
 * The bare literal when evaluating `other` is unobservable (a read of a
 * binding, a field, a literal), else `other` for its effects and then the
 * literal. A reference the checker narrowed past the unit reads through a
 * narrow of its storage; the answer rests on that same narrowing, so the
 * read is dropped with its narrow, as it always was. */
function decidedAfter(lowerer: Lowerer, other: IrExpr, value: boolean, loc: SrcLoc): IrExpr {
  const answer: IrExpr = { kind: "boolLit", value, type: BOOL, loc };
  if (isSafeToDiscard(narrowedUnion(lowerer, other) ?? other)) return answer;
  // A sequence keeps its own statements and the answer takes the result
  // position. Its result runs only when that is observable: a unit result
  // has no value to evaluate, so `(f(), undefined) === null` runs `f`, and
  // `(first(), last()) !== null` runs both.
  const stmts: IrStmt[] = [];
  const run = (e: IrExpr): void => {
    if (e.kind === "seqExpr") {
      stmts.push(...e.stmts);
      run(e.result);
    } else if (!isSafeToDiscard(e)) {
      stmts.push({ kind: "exprStmt", expr: e, loc });
    }
  };
  run(other);
  return { kind: "seqExpr", stmts, result: answer, type: BOOL, loc };
}

/** The union-typed process.envGet read inside a checker-narrowed operand,
 * or null — the volatility escape above (and lowerLooseNullCompare's). */
function volatileEnvRead(e: IrExpr): IrExpr | null {
  if (e.kind === "libCall" && e.fn === "process.envGet") return e;
  if (e.kind === "unionNarrow" && e.value.kind === "libCall" && e.value.fn === "process.envGet") {
    return e.value;
  }
  return null;
}

function lowerLooseNullCompare(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken;
  const left = withoutParentheses(expr.left);
  const right = withoutParentheses(expr.right);
  const leftIsNull = left.kind === ts.SyntaxKind.NullKeyword;
  if (!leftIsNull && right.kind !== ts.SyntaxKind.NullKeyword) return null;
  const otherNode = leftIsNull ? right : left;
  let other = lowerPresenceOperand(lowerer, otherNode);
  // A narrowed value whose read has to be evaluated anyway answers by what
  // it holds (lowerUnitComparison).
  {
    const narrowed = narrowedUnion(lowerer, other);
    if (narrowed !== null && !isSafeToDiscard(narrowed)) other = narrowed;
  }
  if (isUnitType(other.type)) {
    // `null == null`, `undefined == null`: units are mutually loose-equal.
    return decidedAfter(lowerer, other, !negated, loc);
  }
  if (other.type.kind === "dyn") {
    // `v != null` on unknown: one dyn kind test covers both units.
    return {
      kind: "dynTest",
      test: "nullish",
      ...(negated ? { negated: true as const } : {}),
      value: other,
      type: BOOL,
      loc,
    };
  }
  if (other.type.kind === "union") {
    const ut = other.type;
    const def = lowerer.unions.get(ut.unionId);
    if (!def) lowerer.badType(otherNode, lowerer.typeOf(otherNode));
    const tags = def.arms.flatMap((a, i) => (isUnitType(a) ? [i] : []));
    if (tags.length === 0) {
      // No unit arms: never null-ish (defensive — the fold below).
      return decidedAfter(lowerer, other, negated, loc);
    }
    const isTag = (tag: number, value: IrExpr): IrExpr => ({
      kind: "unionIsTag",
      unionId: ut.unionId,
      tag,
      negated,
      value,
      type: BOOL,
      loc,
    });
    if (tags.length === 1) return isTag(tags[0]!, other);
    // Both null AND undefined arms: tag-in-set as a short-circuit pair
    // (De Morgan for `!=`). The operand rides both tests, so an operand
    // that is not a plain read (`m.get(k)! == null`) is evaluated once
    // into a hidden local first.
    let value = other;
    let prefix: IrStmt[] = [];
    if (!isSafeToRepeat(other)) {
      const tmp = lowerer.declareHiddenLocal("%nullish", ut);
      value = varRef(tmp.id, ut, loc);
      prefix = [{ kind: "varDecl", localId: tmp.id, init: other, loc }];
    }
    const test: IrExpr = {
      kind: "logical",
      op: negated ? "&&" : "||",
      left: isTag(tags[0]!, value),
      right: isTag(tags[1]!, value),
      type: BOOL,
      loc,
    };
    return prefix.length === 0
      ? test
      : { kind: "seqExpr", stmts: prefix, result: test, type: BOOL, loc };
  }
  if (other.type.kind === "void") {
    return null; // no static tag to test — keep the fence
  }
  // The env-volatility escape (see lowerUnitComparison): a narrowed
  // process.env read compares its FRESH union tag instead of folding.
  const envRead = volatileEnvRead(other);
  if (envRead && envRead.type.kind === "union") {
    const def = lowerer.unions.get(envRead.type.unionId);
    const tag = def ? def.arms.findIndex((a) => isUnitType(a)) : -1;
    if (tag >= 0) {
      return {
        kind: "unionIsTag",
        unionId: envRead.type.unionId,
        tag,
        negated,
        value: envRead,
        type: BOOL,
        loc,
      };
    }
  }
  // A non-nullable operand (tsc allows the comparison as a guard):
  // `== null` is statically false, `!= null` statically true.
  return decidedAfter(lowerer, other, negated, loc);
}

/** A plain value read whose storage can carry undefined while the checker
 * types the read at its declared type: an element access on an array or a
 * keyed record, a property name only the receiver's index signature answers,
 * a binding or a call the runtime-optional analysis widened. Checker and
 * analysis state only: the read is lowered once, where it is used. */
function mayLowerAbsent(lowerer: Lowerer, node: ts.Expression): boolean {
  let expr = node;
  while (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isTypeAssertion(expr))
    expr = expr.expression;
  if (ts.isIdentifier(expr)) return runtimeOptionalStorageOperand(lowerer, expr) !== null;
  if (ts.isCallExpression(expr)) return lowerer.isRuntimeOptionalOrigin(expr);
  if (ts.isElementAccessExpression(expr)) {
    let receiver: ts.Expression = expr.expression;
    while (ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
    const type = lowerer.checker.getTypeAtLocation(receiver);
    return (
      lowerer.checker.isArrayType(type) ||
      lowerer.checker.isTupleType(type) ||
      lowerer.checker.getIndexInfosOfType(type).length > 0
    );
  }
  if (ts.isPropertyAccessExpression(expr)) {
    // Http2ServerRequest.stream on an allowHTTP1 server's HTTP/1 request:
    // declared as the stream, but Node answers undefined there.
    if (isRuntimeOptionalHttp2StreamRead(lowerer, expr)) return true;
    // A CommonJS module member the module may leave unassigned.
    if (cjsRuntimeOptionalExportStorage(lowerer, expr) !== null) return true;
    const type = lowerer.checker.getTypeAtLocation(expr.expression);
    if (lowerer.checker.getPropertyOfType(type, expr.name.text)) return false;
    return lowerer.checker.getIndexInfosOfType(type).length > 0;
  }
  return false;
}

/** A plain value read that may be runtime-optional: an unchecked element
 * read, or a binding, member or call that carries one. Lowering these
 * without a destination type is the same as lowering them into one. */
function isPlainValueRead(node: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return (
    ts.isElementAccessExpression(node) ||
    ts.isIdentifier(node) ||
    ts.isPropertyAccessExpression(node) ||
    ts.isCallExpression(node)
  );
}

/** A member access or call receiver needs the present value itself (JS
 * throws a TypeError reading a member of undefined). */
function isMemberReceiver(node: ts.Expression): boolean {
  let child: ts.Node = node;
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent)) {
    child = parent;
    parent = parent.parent;
  }
  return (
    ((ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent) ||
      ts.isCallExpression(parent)) &&
      parent.expression === child) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === child)
  );
}

/** A literal default (`0`, `-1`, `""`, `true`): it always has its own type.
 * Other defaults, such as an element read that can be undefined, keep the
 * dynamic path. */
function literalDefault(node: ts.Expression): boolean {
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (
    ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken)
  )
    node = node.operand;
  return (
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword
  );
}

/** A fresh object literal (parentheses allowed) one of whose property
 * values, at any literal depth, is `new Map()` or `new Set()` of the
 * standard library with neither arguments nor type arguments. */
function untypedCollectionFallback(lowerer: Lowerer, node: ts.Expression): boolean {
  let value = node;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  if (!ts.isObjectLiteralExpression(value)) return false;
  return value.properties.nodes.some((property) => {
    if (!ts.isPropertyAssignment(property)) return false;
    let inner = property.initializer;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (ts.isObjectLiteralExpression(inner)) return untypedCollectionFallback(lowerer, inner);
    if (
      !ts.isNewExpression(inner) ||
      !ts.isIdentifier(inner.expression) ||
      (inner.arguments?.nodes.length ?? 0) !== 0 ||
      (inner.typeArguments?.nodes.length ?? 0) !== 0
    )
      return false;
    const symbol = lowerer.resolveValueSymbol(inner.expression);
    const name = symbol ? ts.symbolName(symbol) : "";
    return symbol !== null && lowerer.isStdlibSymbol(symbol) && (name === "Map" || name === "Set");
  });
}

/** Whether every arm of `type` is a unit: a value of it is null or
 * undefined, whatever it was computed from. */
function holdsOnlyUnits(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind !== "union") return false;
  const arms = lowerer.unions.get(type.unionId)?.arms;
  return arms !== undefined && arms.length > 0 && arms.every(isUnitType);
}

/** `result`, once `operand` has been evaluated for its effects. */
function afterEvaluating(operand: IrExpr, result: IrExpr, loc: SrcLoc): IrExpr {
  if (isSafeToDiscard(operand)) return result;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: operand, loc }],
    result,
    type: result.type,
    loc,
  };
}

/** Whether converting a value of `from` into `to` answers that same value:
 * a union that holds `from` (or every arm of a `from` union) as its own arm,
 * a function entering a function type whose arguments and result convert the
 * same way (its adapter is that function to `===`), a class instance
 * entering its base class. Every other conversion between two types builds
 * a second object or checks the value against a narrower type. */
function conversionKeepsValue(lowerer: Lowerer, from: IrType, to: IrType): boolean {
  if (typeEquals(from, to)) return true;
  if (to.kind === "union") {
    const arms = from.kind === "union" ? lowerer.unions.get(from.unionId)?.arms : [from];
    return arms !== undefined && arms.every((arm) => lowerer.armTag(to.unionId, arm) >= 0);
  }
  if (from.kind === "object" && to.kind === "object")
    return lowerer.isSubclassOf(from.className, to.className);
  if (from.kind === "func" && to.kind === "func") {
    if (from.rest === true || to.rest === true) return false;
    if (!lowerer.withDeclaredCallList(() => cleanFuncAdaptable(lowerer, from, to))) return false;
    const shared = Math.min(from.params.length, to.params.length);
    for (let i = 0; i < shared; i++)
      if (!conversionKeepsValue(lowerer, to.params[i]!, from.params[i]!)) return false;
    return to.ret.kind === "void" || conversionKeepsValue(lowerer, from.ret, to.ret);
  }
  return false;
}

/** Whether a result of type `from` can hold a value that `to` cannot: a
 * union with an arm `to` has no place for. Converting such a result checks
 * it against `to` and throws for that arm. */
function resultStrands(lowerer: Lowerer, from: IrType, to: IrType): boolean {
  if (from.kind !== "union" || to.kind === "void" || to.kind === "dyn") return false;
  const arms = lowerer.unions.get(from.unionId)?.arms ?? [];
  if (to.kind !== "union") return arms.some((arm) => !typeEquals(arm, to));
  return arms.some(
    (arm) => lowerer.armTag(to.unionId, arm) < 0 && lowerer.widthLiftPlan(arm, to) === null,
  );
}

/** A left side of `??` or `||` that can be absent at run time although the
 * checker types it present (mayLowerAbsent), also as the last default of an
 * inner `??` or `||` (`rows[i] ?? rows[j] ?? spare`). */
function absentDespiteType(lowerer: Lowerer, node: ts.Expression): boolean {
  let expr = node;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  )
    return absentDespiteType(lowerer, expr.right);
  return mayLowerAbsent(lowerer, expr);
}

/** The result type of `left ?? right` where the checker dropped the default.
 *
 * The checker types the expression as the left alone when the left's
 * declared type holds no nullish value (`rows[i] ?? spare`, `table[key] ??
 * null`: an element or key read is declared present). The read can still be
 * absent at run time, and the default is then the answer. A default the
 * checker's result type does not hold cannot be converted into that type:
 * the result is the type that holds both sides, as the checker itself
 * answers when the element type is declared `T | undefined`. Null when the
 * checker's result holds the default, or when no such type is known (the
 * expression then lowers as before). `present` is the left's lowered type
 * without its absent arm, `rightType` the default's. */
function droppedDefaultJoin(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  present: IrType,
  rightType: IrType,
  leftType: IrType,
): IrType | null {
  // A default of the left's own type, with or without its absent arm, is
  // held already (the rules below keep the left's storage for it).
  if (typeEquals(rightType, present) || typeEquals(rightType, leftType)) return null;
  if (rightType.kind === "undefinedT") return null;
  if (present.kind === "dyn" || rightType.kind === "dyn" || rightType.kind === "void") return null;
  const whole = lowerer.typeOf(expr);
  const right = lowerer.typeOf(expr.right);
  const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if ((whole.flags & open) !== 0 || (right.flags & open) !== 0) return null;
  const armsOf = (t: IrType): readonly IrType[] =>
    t.kind === "union" ? (lowerer.unions.get(t.unionId)?.arms ?? []) : [t];
  // The checker compares classes by their members; a class instance is the
  // class it was built from, so a type holds one only as that class or a
  // base of it. Values without identity and units are held as themselves.
  // For every other kind the checker's answer stands.
  const holdsEach = (from: IrType, to: IrType): boolean =>
    armsOf(from).every((arm) => {
      const named =
        arm.kind === "object" ||
        arm.kind === "f64" ||
        arm.kind === "string" ||
        arm.kind === "bool" ||
        isUnitType(arm);
      if (!named) return true;
      return armsOf(to).some(
        (place) =>
          typeEquals(place, arm) ||
          (arm.kind === "object" &&
            place.kind === "object" &&
            lowerer.isSubclassOf(arm.className, place.className)),
      );
    });
  if (lowerer.checker.isTypeAssignableTo(right, whole) && holdsEach(rightType, present))
    return null;
  // A bare `null` maps to the unit-only union; the result takes its one arm.
  if ((right.flags & ts.TypeFlags.Null) !== 0) return withUnitArm(present, "nullT", lowerer.unions);
  // The default's type holds the left's values too: it is the result.
  if (lowerer.checker.isTypeAssignableTo(whole, right) && holdsEach(present, rightType))
    return rightType;
  // Neither holds the other: a union of both. Its arms are told apart by
  // what they are (a value without identity, a class instance), so one side
  // may bring arms of any kind and the other only such arms; two sides that
  // each bring records, arrays or functions get no union here.
  const told = (t: IrType): boolean =>
    t.kind === "f64" ||
    t.kind === "string" ||
    t.kind === "bool" ||
    t.kind === "object" ||
    isUnitType(t);
  if (!armsOf(present).every(told) && !armsOf(rightType).every(told)) return null;
  const arms = [...armsOf(present)];
  for (const arm of armsOf(rightType))
    if (!arms.some((held) => typeEquals(held, arm))) arms.push(arm);
  if (arms.length < 2 || !unionContainerArmsOk(arms)) return null;
  sortArms(arms);
  return { kind: "union", unionId: lowerer.unions.intern(arms) };
}

/** The default of `rows[at] ?? wide` / `rows[at] || wide` where the result
 * is the left's type (the checker dropped the default), the left side can
 * be absent at run time all the same (absentDespiteType), and the default's
 * type is as wide as the left's or wider and reaches the left's layout only
 * as a copy of an object the program holds: an array of a wider element
 * type, a record or a dictionary of another layout.
 *
 * Where the left side is present the expression answers it as it is.
 * Where it is absent JavaScript answers the default itself, which the
 * result type cannot hold; a copy into the left's layout is another object
 * (and a checked one: it throws for a value the layout has no place for and
 * loses the default's identity otherwise). So the absent side evaluates the
 * default and stops with a TypeError that names the form, and the build
 * reports the site (SC6001, absentDefaultStopDiag). The program builds and
 * is right wherever the left side is there.
 *
 * Null where the default is used as before: it enters the left's type as
 * the value it is, it is a literal built at that type, its type is narrower
 * than the left's (a widening copy, reported where the program can tell),
 * or it is itself a read that can be absent. A default the lowering refuses
 * stays refused by its own name. */
function absentDefaultStop(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  present: IrType,
  rightType: IrType,
  loc: SrcLoc,
): { value: IrExpr; from: IrType } | null {
  let from = rightType;
  if (from.kind === "union") {
    const arms = (lowerer.unions.get(from.unionId)?.arms ?? []).filter((arm) => !isUnitType(arm));
    if (arms.length !== 1) return null;
    from = arms[0]!;
  }
  // Values without identity convert freely, and a function enters another
  // function type through an adapter (conversionKeepsValue decides those).
  const object = (t: IrType): boolean =>
    !(
      t.kind === "f64" ||
      t.kind === "bigint" ||
      t.kind === "string" ||
      t.kind === "bool" ||
      t.kind === "func" ||
      t.kind === "union" ||
      t.kind === "dyn" ||
      t.kind === "void" ||
      isUnitType(t)
    );
  if (!object(from) || !object(present) || typeEquals(from, present)) return null;
  if (conversionKeepsValue(lowerer, from, present)) return null;
  let dflt = expr.right;
  while (
    ts.isParenthesizedExpression(dflt) ||
    ts.isAsExpression(dflt) ||
    ts.isSatisfiesExpression(dflt) ||
    ts.isNonNullExpression(dflt)
  )
    dflt = dflt.expression;
  if (ts.isObjectLiteralExpression(dflt) || ts.isArrayLiteralExpression(dflt)) return null;
  if (isPlainValueRead(expr.right) && mayLowerAbsent(lowerer, expr.right)) return null;
  const whole = lowerer.typeOf(expr);
  const right = lowerer.typeOf(expr.right);
  const open = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;
  if ((whole.flags & open) !== 0 || (right.flags & open) !== 0) return null;
  if (!lowerer.checker.isTypeAssignableTo(whole, right)) return null;
  // The conversion this replaces is built once and dropped, so that a
  // default it refuses is refused as before.
  lowerer.lowerExprExpecting(expr.right, present);
  const raw = lowerer.lowerExpr(expr.right);
  const op = expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ? "||" : "??";
  const stop = throwTypeError(
    strLit(
      `the default of '${op}' has a wider type ('${lowerer.fmt(from)}') than the left side ('${lowerer.fmt(present)}'), and the left side was absent although its type holds no undefined: the default would be copied to reach the left side's type, where JavaScript answers the default itself (give both sides one type)`,
      loc,
    ),
    present,
    loc,
  );
  const value: IrExpr = isSafeToDiscard(raw)
    ? stop
    : {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: raw, loc }],
        result: stop,
        type: present,
        loc,
      };
  return { value, from };
}

export function lowerNullishPair(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
  left: IrExpr,
): IrExpr {
  if (left.type.kind === "dyn") {
    // `a ?? b` on a CHECKED-DYNAMIC left: the deciding test is the
    // runtime kind (scr_dyn_is_nullish — UNDEF/NULL take the default).
    // Both sides live in the checked-dynamic tree — the right converts through
    // the usual boundary and evaluates lazily in its branch; a default
    // with no dyn representation keeps the fence.
    const right =
      dynamicArrayOperand(lowerer, expr.right, expr) ??
      lowerer.coerceToExpected(lowerer.lowerExpr(expr.right), DYN);
    if (right.type.kind !== "dyn") {
      lowerer.unsupported(
        "SC1100",
        expr,
        "nullish coalescing on 'unknown' values against defaults with no dynamic representation",
      );
    }
    return { kind: "nullish", left, right, type: DYN, loc };
  }

  if (left.type.kind !== "union") return left;
  const leftUnion = left.type;
  const def = lowerer.unions.get(left.type.unionId);
  if (!def) lowerer.badType(expr.left, lowerer.typeOf(expr.left));
  if (!def.arms.some(isUnitType)) return left;
  const rest = def.arms.filter((a) => !isUnitType(a));
  // `optionalMap ?? new Map()` carries its element contract on the left;
  // the empty fallback may use it without constructing a Map<any, any>
  // arm that has no first-class union representation.
  const fresh = rest.length === 1 ? lowerer.emptyCollectionFor(expr.right, rest[0]!) : null;
  if (fresh) return { kind: "nullish", left, right: fresh, type: fresh.type, loc };
  // `logger ?? console` over an optional record: console flows into that
  // record (console-records.ts), so the result keeps the record's layout.
  if (rest.length === 1 && rest[0]!.kind === "record" && isConsoleExpression(lowerer, expr.right)) {
    const right = lowerer.lowerExprExpecting(expr.right, rest[0]!);
    if (typeEquals(right.type, rest[0]!))
      return { kind: "nullish", left, right, type: rest[0]!, loc };
  }
  // `optionalRecord ?? { a: 1, items: new Map() }`: a fresh fallback literal
  // whose untyped empty collections (`new Map()`, `new Set()` without type
  // arguments, which the checker types `Map<any, any>`) leave the checker's
  // join as a second record arm. When the literal is assignable to the
  // left's record, it builds as that record, so the collections take its
  // element types and the result keeps one layout.
  if (
    rest.length === 1 &&
    rest[0]!.kind === "record" &&
    untypedCollectionFallback(lowerer, expr.right) &&
    lowerer.checker.isTypeAssignableTo(
      lowerer.typeOf(expr.right),
      lowerer.checker.getNonNullableType(lowerer.typeOf(expr.left)),
    )
  ) {
    const right = lowerer.lowerExprExpecting(expr.right, rest[0]!);
    return { kind: "nullish", left, right, type: rest[0]!, loc };
  }
  // An EMPTY array-literal default (`''.match(re) ?? []`) has no element of
  // its own, so it builds as the left's array arm (the emptyArrayLiteralArm
  // rule the union slot and the contextual union share) and the whole
  // expression answers the left's array type instead of the checker's
  // `never[]`-flavored second arm. A JavaScript `[]` is `any[]` and keeps
  // the dynamic path.
  if (
    rest.length === 1 &&
    rest[0]!.kind === "array" &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr.right))
  ) {
    const arm = emptyArrayLiteralArm(expr.right, rest);
    if (arm) {
      const right = lowerer.lowerExprExpecting(expr.right, arm);
      if (typeEquals(right.type, arm)) return { kind: "nullish", left, right, type: arm, loc };
    }
  }
  let type = lowerer.irTypeOf(expr);
  // A runtime-optional read can reach the default even when declarations
  // call the left side present. Preserve a differently typed primitive
  // fallback rather than checking it against that incomplete result type.
  const rightType = lowerer.mapTypeOf(lowerer.typeOf(expr.right));
  const primitive = (t: IrType): boolean =>
    t.kind === "f64" || t.kind === "string" || t.kind === "bool";
  if (
    rightType &&
    primitive(type) &&
    primitive(rightType) &&
    !typeEquals(type, rightType) &&
    rest.every(primitive)
  ) {
    const arms = [...rest];
    if (!arms.some((arm) => typeEquals(arm, rightType))) arms.push(rightType);
    sortArms(arms);
    type = { kind: "union", unionId: lowerer.unions.intern(arms) };
    lowerer.runtimeOptionalArithmeticTypes.set(expr, type);
  }
  // The same incomplete result type for every other default the checker
  // dropped: the result is the type that holds both sides, and each side
  // converts into it (droppedDefaultJoin).
  if (
    rest.length === 1 &&
    rightType &&
    typeEquals(type, rest[0]!) &&
    absentDespiteType(lowerer, expr.left)
  ) {
    const joined = droppedDefaultJoin(lowerer, expr, rest[0]!, rightType, left.type);
    if (joined !== null && conversionKeepsValue(lowerer, rest[0]!, joined)) {
      type = joined;
      if (type.kind === "func") lowerer.nullishFuncResults.add(expr);
      const joinedArms = type.kind === "union" ? lowerer.unions.get(type.unionId)?.arms : null;
      if (joinedArms?.every(primitive)) lowerer.runtimeOptionalArithmeticTypes.set(expr, type);
    } else {
      // JavaScript answers the left side itself, and a left side that
      // reaches the joined type only as a second object (an array or a
      // record of another layout) has no result that is both. The result
      // stays the left's type and the present value stays as it is; a
      // default that only a copy brings into that type stops the program
      // by name where the left side is absent (absentDefaultStop).
      const stop = absentDefaultStop(lowerer, expr, rest[0]!, rightType, loc);
      if (stop !== null) {
        lowerer.absentDefaultStops.set(expr, { from: stop.from, to: type, loc });
        return { kind: "nullish", left, right: stop.value, type, loc };
      }
    }
  }
  if (type.kind === "dyn" && lowerer.dynConvertible(left.type)) {
    // `counts.get(k) ?? 0` in JavaScript: a scalar optional left and a
    // default of its value's type give a scalar, so the test and the default
    // run on the typed path and only the result converts. Converting the
    // optional left itself would allocate a union for every read.
    if (
      rest.length === 1 &&
      primitive(rest[0]!) &&
      rightType &&
      typeEquals(rightType, rest[0]!) &&
      literalDefault(expr.right)
    ) {
      const typed: IrExpr = {
        kind: "nullish",
        left,
        right: lowerer.lowerExprExpecting(expr.right, rest[0]!),
        type: rest[0]!,
        loc,
      };
      return lowerer.coerceToExpected(typed, DYN);
    }
    return {
      kind: "nullish",
      left: lowerer.coerceToExpected(left, DYN),
      right: lowerer.lowerExprExpecting(expr.right, DYN),
      type: DYN,
      loc,
    };
  }
  const admitsUndefined = (t: IrType): boolean =>
    t.kind === "union" && lowerer.armTag(t.unionId, UNDEFINED_T) >= 0;
  // A runtime-optional read can be the DEFAULT too (`empty.a ?? empty.b`,
  // `names[0] ?? names[1]`): the checker types a keyed read at the record's
  // value type, but a missing key or index is undefined at run time. The
  // default's own lowering already carries that absent arm, so the result
  // keeps it — the left's storage when both sides share it, the checker's
  // type plus an undefined arm otherwise — instead of coercing the absence
  // back into the checker's narrower union.
  if (
    isPlainValueRead(expr.right) &&
    !isMemberReceiver(expr) &&
    !admitsUndefined(type) &&
    mayLowerAbsent(lowerer, expr.right)
  ) {
    const raw = lowerer.lowerExpr(expr.right);
    if (admitsUndefined(raw.type)) {
      if (typeEquals(raw.type, leftUnion))
        return { kind: "nullish", left, right: raw, type: leftUnion, loc };
      const widened = lowerer.runtimeOptionalType(type);
      if (widened.kind === "union" && admitsUndefined(widened)) {
        if (typeEquals(widened, leftUnion)) {
          const right = lowerer.coerceInto(expr.right, raw, widened);
          return { kind: "nullish", left, right, type: widened, loc };
        }
        const retag =
          lowerer.unionRetagHelper(leftUnion.unionId, widened.unionId, loc) ??
          lowerer.narrowedRetagHelper(expr.left, leftUnion.unionId, widened.unionId, loc);
        if (retag !== null) {
          const right = lowerer.coerceInto(expr.right, raw, widened);
          return nullishBranches(
            lowerer,
            left,
            leftUnion,
            def.arms,
            widened,
            loc,
            () => right,
            (stable) => ({ kind: "call", callee: retag, args: [stable], type: widened, loc }),
          );
        }
      }
    }
  }
  // A runtime-optional default (`name ?? names[0]`): the checker types an
  // unchecked element read as the bare element type, but an out-of-range
  // read is undefined at runtime. When the default shares the left's
  // optional union, that union is the result, so the undefined state
  // reaches the consumer (an optional return or parameter takes it as its
  // undefined arm; a plain slot still extracts the element with its
  // checked narrow).
  if (
    rest.length === 1 &&
    typeEquals(type, rest[0]!) &&
    isPlainValueRead(expr.right) &&
    !isMemberReceiver(expr)
  ) {
    const raw = lowerer.lowerExpr(expr.right);
    if (typeEquals(raw.type, left.type))
      return { kind: "nullish", left, right: raw, type: left.type, loc };
    // `names[0] ?? undefined`: an explicit unit default stays the left's arm.
    if (isUnitType(raw.type) && lowerer.armTag(left.type.unionId, raw.type) >= 0) {
      const right = lowerer.coerceInto(expr.right, raw, left.type);
      return { kind: "nullish", left, right, type: left.type, loc };
    }
    return { kind: "nullish", left, right: lowerer.coerceInto(expr.right, raw, type), type, loc };
  }
  // A default that answers a fresh literal built at a wider type than the
  // checker gave the pair: the result holds it as built (resultHoldingBuilt).
  // The default lowers once, here, and converts into the result as
  // lowerExprExpecting converts a value the destination does not direct.
  let built: IrExpr | null = null;
  const wider = type.kind === "union" ? widerBuiltDefault(lowerer, expr.right, type) : null;
  if (wider !== null) {
    built = lowerer.lowerExpr(wider);
    type = resultHoldingBuilt(lowerer, type, built.type, left.type) ?? type;
  }
  const lowerDefault = (): IrExpr =>
    built !== null && wider !== null
      ? lowerer.coerceExistingInto(wider, built, type)
      : lowerer.lowerExprExpecting(expr.right, type);
  if (typeEquals(type, left.type) || (rest.length === 1 && typeEquals(type, rest[0]!))) {
    const right = lowerDefault();
    return { kind: "nullish", left, right, type, loc };
  }
  if (type.kind !== "union" && rest.length > 1 && rest.some((arm) => typeEquals(arm, type))) {
    const helper = lowerer.narrowedArmHelper(left.type.unionId, type, loc);
    if (helper !== null) {
      return nullishBranches(
        lowerer,
        left,
        left.type,
        def.arms,
        type,
        loc,
        () => lowerDefault(),
        (stable) => ({ kind: "call", callee: helper, args: [stable], type, loc }),
      );
    }
  }
  // A subclass value defaulted to a base-class value (`circle ?? shape`):
  // the present arm upcasts after the original nullish test, and the
  // default lowers lazily into the base-class result.
  const present = rest.length === 1 ? rest[0]! : null;
  if (
    present?.kind === "object" &&
    type.kind === "object" &&
    present.className !== type.className &&
    lowerer.isSubclassOf(present.className, type.className)
  ) {
    const helper = lowerer.narrowedArmHelper(left.type.unionId, present, loc);
    if (helper !== null) {
      return nullishBranches(
        lowerer,
        left,
        left.type,
        def.arms,
        type,
        loc,
        () => lowerDefault(),
        (stable) => ({
          kind: "upcast",
          value: { kind: "call", callee: helper, args: [stable], type: present, loc },
          type,
          loc,
        }),
      );
    }
  }
  // A default may change the union or widen its records. Test the
  // original tag before coercing: converting the whole left first can
  // lose nullish arms, and evaluating the default eagerly loses laziness.
  if (type.kind === "union") {
    const retag =
      lowerer.unionRetagHelper(left.type.unionId, type.unionId, loc) ??
      lowerer.narrowedRetagHelper(expr.left, left.type.unionId, type.unionId, loc);
    if (retag !== null) {
      // Narrowing may exclude a record/class arm while storage retains
      // it. The checked retag traps that impossible arm, but only AFTER
      // the original nullish test: null/undefined must reach the lazy
      // default even when neither is representable in the result.
      return nullishBranches(
        lowerer,
        left,
        left.type,
        def.arms,
        type,
        loc,
        () => lowerDefault(),
        (stable) => ({ kind: "call", callee: retag, args: [stable], type, loc }),
      );
    }
  }
  // THE RULE for a result type that is not the left's: the result is the
  // checker's type of the whole expression and EACH side converts into it;
  // neither side converts into the other's type. It applies where the
  // present left value stays the value it is (`grade ?? remark`, a function
  // defaulted to one with a wider result: the left's adapter is that
  // function to `===`). A left side that would be copied falls through to
  // the refusal below.
  if (
    present !== null &&
    !typeEquals(type, present) &&
    conversionKeepsValue(lowerer, present, type)
  ) {
    const helper = lowerer.narrowedArmHelper(left.type.unionId, present, loc);
    if (helper !== null) {
      let converts = true;
      const result = nullishBranches(
        lowerer,
        left,
        left.type,
        def.arms,
        type,
        loc,
        () => lowerDefault(),
        (stable) => {
          const value = lowerer.withDeclaredCallList(() =>
            lowerer.coerceToExpected(
              { kind: "call", callee: helper, args: [stable], type: present, loc },
              type,
            ),
          );
          converts = typeEquals(value.type, type);
          return value;
        },
      );
      if (converts) return result;
      lowerer.unsupported(
        "SC1090",
        expr,
        `'??' where the default changes the result type (left is '${lowerer.fmt(left.type)}' but the whole expression is '${lowerer.fmt(type)}' — give both sides one type)`,
      );
    }
  }
  // An optional callback defaulted to a function of another signature
  // (`o.tags ?? (() => ({}))`, fewer parameters or a narrower result): the
  // result is the callback's own function type, and the default adapts into
  // it (JavaScript ignores surplus arguments). The checker's merged union
  // signature would lose the callback's result shape. A default whose
  // result the callback's type cannot hold is not such a default: adapting
  // it would check each result against the narrower type and throw.
  if (present?.kind === "func" && present.rest !== true) {
    const raw = lowerer.lowerExpr(expr.right);
    // `present` is the optional callback's own declared type, so the
    // default is called with that type's parameters (function-adapters.ts,
    // THE RULE).
    const rawType = raw.type;
    if (
      rawType.kind === "func" &&
      !resultStrands(lowerer, rawType.ret, present.ret) &&
      (typeEquals(rawType, present) ||
        lowerer.withDeclaredCallList(() => cleanFuncAdaptable(lowerer, rawType, present)))
    ) {
      const right = lowerer.withDeclaredCallList(() =>
        lowerer.coerceInto(expr.right, raw, present),
      );
      lowerer.nullishFuncResults.add(expr);
      return { kind: "nullish", left, right, type: present, loc };
    }
  }
  // A left side that holds only null or undefined (a value asserted or
  // declared `undefined`): the default is the answer, after the left's
  // evaluation.
  if (rest.length === 0) {
    const right = lowerDefault();
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: left, loc }],
      result: right,
      type: right.type,
      loc,
    };
  }
  lowerer.unsupported(
    "SC1090",
    expr,
    rest.length !== 1
      ? `'??' on '${lowerer.fmt(left.type)}' (the non-nullish result is a sub-union; check a discriminant field first)`
      : `'??' where the default changes the result type (left is '${lowerer.fmt(left.type)}' but the whole expression is '${lowerer.fmt(type)}' — give both sides one type)`,
  );
}

/** `a[i] op= rhs` over native arrays and byte views. A compound assignment
 * evaluates the receiver and index, reads the old element, evaluates rhs,
 * then writes. Capture each stage so a call in the index or rhs cannot
 * change the target or the value used by the operator. The expression yields
 * the computed value before a typed array or Buffer coerces it for storage. */
export function lowerElementCompound(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  op: CompoundOp,
): IrExpr {
  const lowered = lowerElementCompoundParts(lowerer, expr, op, false);
  if (!lowered.expr)
    throw new InternalCompilerError("a compound element value lowered to statements");
  return lowered.expr;
}

/** JavaScript callable members live on the closure, so aliases and chained
 * writes share the same storage as Object.defineProperties. */
export function lowerNativeFunctionAssignment(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrExpr | null {
  const target = expr.left;
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
    (!ts.isPropertyAccessExpression(target) && !ts.isElementAccessExpression(target)) ||
    target.questionDotToken
  )
    return null;
  // `process.emit = fn` / `process.reallyExit = fn`: the replaceable process
  // function slots (process-overrides.ts). The assignment's value is the
  // right-hand side, and the write stores it in the replacement slot.
  if (
    ts.isPropertyAccessExpression(target) &&
    (target.name.text === PROCESS_EMIT || target.name.text === PROCESS_REALLY_EXIT) &&
    nodeGlobalObjectOf(lowerer, target.expression) === "process"
  ) {
    const loc = locOf(expr);
    const value = lowerer.lowerExprExpecting(expr.right, DYN);
    const local = lowerer.declareHiddenLocal("%processOverrideValue", value.type);
    const reference = varRef(local.id, value.type, loc);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: local.id, init: value, loc },
        processOverrideWriteValue(
          lowerer,
          target.name.text as typeof PROCESS_EMIT | typeof PROCESS_REALLY_EXIT,
          reference,
          loc,
        ),
      ],
      result: reference,
      type: value.type,
      loc,
    };
  }
  // Checked constructors share the callable's live property descriptors.
  const classType = storedClassValueType(lowerer, target.expression);
  const staticClass =
    classType?.kind === "classval" ? lowerer.classes.get(classType.className) : undefined;
  // The member named by a statically known key: a class whose property
  // table does not carry it (a class whose only runtime static is its
  // `Symbol.hasInstance` hook) writes its own storage instead, exactly as
  // it reads it. A member the class does not declare at all is a property
  // of the class object, wherever the key comes from.
  const staticName = ts.isPropertyAccessExpression(target)
    ? ts.isPrivateIdentifier(target.name)
      ? null
      : target.name.text
    : ts.isStringLiteral(target.argumentExpression)
      ? target.argumentExpression.text
      : undefined;
  const writesThroughTable =
    staticClass !== undefined &&
    hasRuntimeStatics(staticClass) &&
    staticName !== null &&
    (staticName === undefined ||
      findStaticOn(lowerer, staticClass, staticName) === null ||
      runtimeStaticDefines(lowerer, staticClass, staticName));
  if (writesThroughTable) {
    return lowerDynMemberAssignment(
      lowerer,
      expr,
      lowerer.lowerExprExpecting(target.expression, DYN),
    );
  }
  // Other class statics and prototype tables have their own paths.
  // Probing them as ordinary functions could materialize unused methods.
  if (
    lowerer.exactClassOfReceiver(target.expression) ||
    (ts.isPropertyAccessExpression(target.expression) &&
      target.expression.name.text === "prototype" &&
      lowerer.exactClassOfReceiver(target.expression.expression))
  )
    return null;
  const receiver = tryLowerExpression(lowerer, target.expression);
  if (
    receiver?.type.kind !== "func" ||
    !canBoxFuncIntoDyn(
      receiver.type,
      (id) => lowerer.shapes.get(id),
      (id) => lowerer.unions.get(id),
    )
  )
    return null;
  fenceNodeModuleMutation(lowerer, target, "assignment");
  const fnName = jsFuncNameOf(target.expression, lowerer);
  const boxed: IrExpr = {
    kind: "dynFrom",
    value: receiver,
    type: DYN,
    loc: locOf(target.expression),
    ...(fnName !== null ? { fnName } : {}),
  };
  return lowerDynMemberAssignment(lowerer, expr, boxed);
}

/** `typeof globalThis.AbortSignal.any === "function"`: the comparison
 * folds with constructorGlobalTypeof's answer. */
function lowerConstructorGlobalTypeofTest(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  for (const [a, b] of operandPairs(expr)) {
    if (!ts.isTypeOfExpression(a) || !ts.isStringLiteral(b)) continue;
    const answer = constructorGlobalTypeof(lowerer, a.expression);
    if (answer !== null) {
      const verdict: IrExpr = {
        kind: "boolLit",
        value: (answer === b.text) !== negated,
        type: BOOL,
        loc,
      };
      const load = lowerer.httpMemberReceiverLoad(a.expression, loc);
      return load === null
        ? verdict
        : { kind: "seqExpr", stmts: [load], result: verdict, type: BOOL, loc };
    }
  }
  return null;
}

export function ensureString(
  lowerer: Lowerer,
  e: IrExpr,
  node: ts.Node,
  hint: StringConversionHint = "string",
): IrExpr {
  // A primitive constructor held as a value converts to the constructor's
  // text in whichever tier holds it (programs that hold none skip it).
  if (
    lowerer.constructorFunctionTypes &&
    (e.type.kind === "func" || e.type.kind === "dyn" || e.type.kind === "array")
  ) {
    const text = builtinConstructorText(lowerer, node, e);
    if (text) return text;
  }
  // A primitive deferred-init field converts its slot, so an unassigned one
  // reads "undefined" as in Node instead of failing the checked read.
  if (e.type.kind === "string" || e.type.kind === "f64" || e.type.kind === "bool") {
    const slot = lowerer.deferredFieldSlot(e);
    if (slot) return ensureString(lowerer, slot, node, hint);
  }
  if (e.type.kind === "string") return e;
  if (e.type.kind === "url")
    return { kind: "libCall", fn: "url.href", args: [e], type: STRING, loc: e.loc };
  // String(sp) / `${new URLSearchParams(...)}`: URLSearchParams.toString,
  // the serialized list (`?` stripped, pairs encoded).
  if (e.type.kind === "searchParams")
    return { kind: "libCall", fn: "sp.toString", args: [e], type: STRING, loc: e.loc };
  // String(date) / `${date}` / "" + date: Date's ToPrimitive prefers
  // toString(), which the program may have replaced with an own property
  // this typed path cannot see.
  if (e.type.kind === "date") {
    refuseShadowedImplicitReader(lowerer, node, e.type, "toString", "string conversion");
    return { kind: "libCall", fn: "date.toString", args: [e], type: STRING, loc: e.loc };
  }
  if (e.type.kind === "regex") {
    refuseShadowedImplicitReader(lowerer, node, e.type, "toString", "string conversion");
    return {
      kind: "regexIntrinsic",
      method: "toString",
      receiver: e,
      args: [],
      type: STRING,
      loc: e.loc,
    };
  }
  if (e.type.kind === "bigint") {
    return {
      kind: "libCall",
      fn: "bigint.toString",
      args: [e, { kind: "numLit", value: 10, type: F64, loc: e.loc }],
      type: STRING,
      loc: e.loc,
    };
  }
  if (e.type.kind === "dyn") {
    // String(u) / `${u}`: a runtime dispatch over the dyn kind — Node's
    // String() exactly (undefined/null texts, JS number formatting,
    // strings verbatim, arrays via join, objects as "[object Object]").
    return { kind: "toString", operand: e, type: STRING, loc: e.loc };
  }
  if (e.type.kind === "bytes") {
    // Preserve the runtime brand: typed arrays join numeric elements,
    // while a Buffer stored in a Uint8Array slot decodes its bytes.
    const boxed: IrExpr = { kind: "dynFrom", value: e, type: DYN, loc: e.loc };
    return { kind: "toString", operand: boxed, type: STRING, loc: e.loc };
  }
  if (e.type.kind === "procStream") {
    // String(stream) / `${stream}`: the stream object's Object.prototype
    // toString ("[object Object]"), through the boxed handle.
    const boxed: IrExpr = { kind: "dynFrom", value: e, type: DYN, loc: e.loc };
    return { kind: "toString", operand: boxed, type: STRING, loc: e.loc };
  }

  if (e.type.kind === "object") {
    // String(err) / `${err}` uses the same dispatch as err.toString().
    for (let c = lowerer.classes.get(e.type.className) ?? null; c; c = c.base) {
      if (c.builtinError) {
        return errorToStringCall(lowerer, e);
      }
    }
    // A program class instance converts through its own methods.
    const converted = classToStringConversion(lowerer, e, "string", node);
    if (converted) return converted;
  }
  if (e.type.kind === "union") {
    // `${u}` — the arm's ToString via a per-union interned helper
    // (sc_us_*), Node-exact per arm kind: unit arms are the known texts
    // "undefined"/"null", string arms pass through, f64/bool arms use the
    // JS-exact formatters. Ref arms (records, arrays, ...) stay fenced:
    // JS would print "[object Object]" and friends — narrow first.
    const def = lowerer.unions.get(e.type.unionId);
    const stringable = def?.arms.every(
      (a) =>
        a.kind === "undefinedT" ||
        a.kind === "nullT" ||
        a.kind === "string" ||
        a.kind === "f64" ||
        a.kind === "bigint" ||
        a.kind === "bool",
    );
    if (stringable) {
      return { kind: "toString", operand: e, type: STRING, loc: e.loc };
    }
    // Runtime-optional locals can retain their stored union after the
    // checker has narrowed this use to a primitive arm. Validate that
    // arm before converting it; an unguarded object arm stays fenced.
    const narrowed = lowerer.mapTypeOf(lowerer.typeOf(node));
    if (
      narrowed &&
      (narrowed.kind === "string" ||
        narrowed.kind === "f64" ||
        narrowed.kind === "bool" ||
        narrowed.kind === "bigint")
    ) {
      const helper = lowerer.narrowedArmHelper(e.type.unionId, narrowed, e.loc);
      if (helper) {
        return ensureString(lowerer, lowerer.checkedNarrowCall(helper, e, narrowed, e.loc), node);
      }
    }
    if (
      narrowed?.kind === "union" &&
      !typeEquals(narrowed, e.type) &&
      lowerer.unions
        .get(narrowed.unionId)
        ?.arms.every(
          (arm) =>
            isUnitType(arm) ||
            arm.kind === "string" ||
            arm.kind === "f64" ||
            arm.kind === "bool" ||
            arm.kind === "bigint",
        )
    ) {
      const helper = lowerer.narrowedRetagHelper(node, e.type.unionId, narrowed.unionId, e.loc);
      if (helper)
        return ensureString(
          lowerer,
          { kind: "call", callee: helper, args: [e], type: narrowed, loc: e.loc },
          node,
        );
    }
    // A union with a record or array arm reaches here only when every rule
    // above declined; its arms convert under the operator's own hint (`+`
    // passes "default" through concatOperand).
    const plainArms =
      def?.arms.some((arm) => arm.kind === "record" || arm.kind === "array") === true;
    const viaClasses = classUnionToString(lowerer, e, plainArms ? hint : "string", node, true);
    if (viaClasses) return viaClasses;
    lowerer.unsupported(
      "SC1090",
      node,
      `string conversions of unions with object arms (${NARROW_FIRST})`,
    );
  }
  if (e.type.kind === "symbol") {
    // `${sym}`, `"" + sym`, `x += sym`: the ToString the operator performs
    // throws Node's TypeError. String(sym) never reaches this helper (it
    // lowers to dyn.stringConstructor), so the runtime operation is the
    // whole answer here — a symbol throws, and the dynamic tier's own
    // rendering stays reachable only through String(x).
    return {
      kind: "libCall",
      fn: "dyn.toStringCoerce",
      args: [{ kind: "dynFrom", value: e, type: DYN, loc: e.loc }],
      type: STRING,
      loc: e.loc,
    };
  }
  if (isUnitType(e.type)) {
    if (e.kind === "unitLit") {
      return { kind: "strLit", value: e.unit, type: STRING, loc: e.loc };
    }
    // Keep sequencing and branch effects even though the final unit's
    // spelling is constant. Never turn an unknown producer into a literal.
    if (e.kind === "seqExpr") {
      return { ...e, result: lowerer.ensureString(e.result, node), type: STRING };
    }
    if (e.kind === "ternary") {
      return {
        ...e,
        then: lowerer.ensureString(e.then, node),
        else_: lowerer.ensureString(e.else_, node),
        type: STRING,
      };
    }
    lowerer.unsupported(
      "SC1090",
      node,
      `string conversions of '${e.type.kind === "undefinedT" ? "undefined" : "null"}' values`,
    );
  }
  if (e.type.kind === "array") {
    // `${[1,2,3]}` / String(arr): Array.prototype.toString IS join(",")
    // — the SAME intrinsic the .join() lowering emits, fenced to the
    // same element kinds (f64/string/bool, unions of those with unit
    // arms printing empty). Nested arrays would need JS's recursive
    // dispatch — the join fence already tells that story.
    const elem = e.type.elem;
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
    // Checked-dynamic elements: the runtime's String() over the array's
    // dyn form (its join, element by element).
    if (elem.kind === "dyn") {
      const boxed: IrExpr = { kind: "dynFrom", value: e, type: DYN, loc: e.loc };
      return { kind: "toString", operand: boxed, type: STRING, loc: e.loc };
    }
    if (
      elem.kind === "f64" ||
      elem.kind === "string" ||
      elem.kind === "bool" ||
      elem.kind === "date" ||
      joinableUnion
    ) {
      const sep: IrExpr = { kind: "strLit", value: ",", type: STRING, loc: e.loc };
      return {
        kind: "arrIntrinsic",
        method: "join",
        receiver: e,
        args: [sep],
        type: STRING,
        loc: e.loc,
      };
    }
  }
  if (e.type.kind === "record") {
    // `${obj}` / String(obj): a plain data record has no toString of its
    // own (a func-typed `toString` FIELD would shadow the prototype's —
    // JS would call it, so that shape keeps the fence), and a TUPLE
    // prints its elements like an array (not lowered — fenced) — every
    // other record is Object.prototype.toString's constant.
    const shape = lowerer.shapes.get(e.type.shapeId);
    if (isPerfEntryType(lowerer, e.type)) return perfEntryTag(lowerer, e, e.type, e.loc);
    if (isX509Type(lowerer, e.type)) return x509ToString(e, e.loc);
    if (shape && !shape.tuple && !shape.fields.some((f) => f.name === "toString")) {
      // A null-prototype record (Object.groupBy) has no toString or
      // valueOf: ToPrimitive throws Node's TypeError.
      const nullProtoT = nullProtoRecordShape(lowerer, e.type);
      if (nullProtoT) return nullProtoToString(lowerer, e, nullProtoT);
      // A linked copy or a record with a kept source converts as its
      // source does (record-links.ts).
      if (recordMayKeepSource(lowerer, e.type))
        return recordStringCall(lowerer, e, "string", e.loc, "toString");
      return { kind: "toString", operand: e, type: STRING, loc: e.loc };
    }
  }
  if (e.type.kind !== "f64" && e.type.kind !== "bool") lowerer.badType(node, lowerer.typeOf(node));
  return { kind: "toString", operand: e, type: STRING, loc: e.loc };
}

/** String(r) over a record that may have a null prototype: an interned
 * helper that throws Node's TypeError for a null-prototype record and
 * answers "[object Object]" otherwise. */
function nullProtoToString(lowerer: Lowerer, e: IrExpr, t: IrType & { kind: "record" }): IrExpr {
  const loc = e.loc;
  const key = `nullProtoToString:${t.shapeId}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%rec.tostr", key);
    lowerer.valueHelpers.set(key, helper);
    const r = varRef("r.0", t, loc);
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "r.0", name: "r", type: t }],
      returnType: STRING,
      locals: [{ id: "r.0", name: "r", type: t, mutable: false }],
      body: [
        {
          kind: "return",
          value: guardNullProto(
            r,
            t.shapeId,
            "Cannot convert object to primitive value",
            { kind: "toString", operand: r, type: STRING, loc },
            loc,
          ),
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [e], type: STRING, loc };
}

/** Whether a lowered statement can live inside a seqExpr. These statements
 * do not leave the expression through a jump; the native emitters can place
 * their writes and local state branches before evaluating the final result.
 * Blocks check their bodies recursively. */
function seqExprSafeStmt(s: IrStmt): boolean {
  switch (s.kind) {
    case "varDecl":
    case "assign":
    case "exprStmt":
    case "fieldSet":
    case "recordSet":
    case "recordKeySet":
    case "arraySet":
    case "arraySetLength":
    case "bytesSet":
    case "arraySetUndefined":
    case "arrayDelete":
      return true;
    case "if":
      return s.then.every(seqExprSafeStmt) && (s.else_?.every(seqExprSafeStmt) ?? true);
    case "block":
      return s.body.every(seqExprSafeStmt);
    default:
      return false;
  }
}

export function lowerCompoundValueToTarget(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  compound: CompoundOp,
  target: { id: string; type: IrType },
): IrExpr {
  const loc = locOf(expr);
  const read: IrExpr = {
    kind: "varRef",
    localId: target.id,
    type: target.type,
    loc: locOf(expr.left),
  };
  const rhs = lowerer.lowerExpr(expr.right);
  const numericRead = lowerOperatorNumber(lowerer, read, loc);
  const numericRhs = lowerOperatorNumber(lowerer, rhs, loc);

  if (
    compound === "+" &&
    (target.type.kind === "string" ||
      (target.type.kind === "union" &&
        lowerer.stripUndefinedArm(target.type).kind === "string" &&
        rhs.type.kind === "string"))
  ) {
    return lowerer.coerceInto(
      expr,
      {
        kind: "strConcat",
        left: lowerer.ensureString(read, expr.left),
        right: concatOperand(lowerer, rhs, expr.right),
        type: STRING,
        loc,
      },
      target.type,
    );
  }
  if (numericRead.type.kind === "f64" && numericRhs.type.kind === "f64") {
    return lowerer.coerceInto(
      expr,
      { kind: "bin", op: compound, left: numericRead, right: numericRhs, type: F64, loc },
      target.type,
    );
  }
  // An untyped operand: exactly the expanded `x = x op rhs` — the runtime
  // operator on both values, then the checked conversion into the
  // target's declared type (a string result for a number target throws the
  // catchable TypeError, as the expanded assignment does).
  // A union operand (`fraction += "0"` on a binding the program assigns
  // both a number and a string) takes the same runtime operator.
  if (
    ((target.type.kind === "dyn" || rhs.type.kind === "dyn") &&
      (isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
        (lowerer.dynConvertible(read.type) && lowerer.dynConvertible(rhs.type)))) ||
    ((target.type.kind === "union" || rhs.type.kind === "union") &&
      lowerer.dynConvertible(read.type) &&
      lowerer.dynConvertible(rhs.type))
  ) {
    const left = lowerer.coerceInto(expr.left, read, DYN);
    const right = lowerer.coerceInto(expr.right, rhs, DYN);
    return lowerer.coerceInto(expr, dynCompoundValue(compound, left, right, loc), target.type);
  }
  const bigint = bigintCompoundValue(compound, read, rhs, loc);
  if (bigint) return bigint;
  compoundUnsupported(lowerer, expr, compound, read.type, rhs.type);
}

/** Equality of two NaN-coded values (nan-coded-reads.ts), each of which may
 * stand for undefined and never holds a genuine NaN: Node's undefined equals
 * undefined, so two NaNs compare equal here. Operands evaluate once, in
 * order. */
function lowerNanCodedEquality(lowerer: Lowerer, expr: ts.BinaryExpression): IrExpr | null {
  const loc = locOf(expr);
  const left = lowerer.lowerExpr(expr.left);
  const right = lowerer.lowerExpr(expr.right);
  if (left.type.kind !== "f64" || right.type.kind !== "f64") {
    throw new InternalCompilerError("NaN-coded equality operand is not a plain number");
  }
  const stmts: IrStmt[] = [];
  const stable = (value: IrExpr, name: string): IrExpr => {
    if (value.kind === "varRef" || value.kind === "numLit") return value;
    const tmp = lowerer.declareHiddenLocal(name, F64);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
    return varRef(tmp.id, F64, loc);
  };
  const a = stable(left, "%eqLeft");
  const b = stable(right, "%eqRight");
  const isNaN = (value: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "num.isNaN",
    args: [value],
    type: BOOL,
    loc,
  });
  const bothUndefined: IrExpr = {
    kind: "logical",
    op: "&&",
    left: isNaN(a),
    right: isNaN(b),
    type: BOOL,
    loc,
  };
  const op = expr.operatorToken.kind;
  const negated =
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsToken;
  const result: IrExpr = negated
    ? {
        kind: "logical",
        op: "&&",
        left: { kind: "bin", op: "!==", left: a, right: b, type: BOOL, loc },
        right: { kind: "unary", op: "!", operand: bothUndefined, type: BOOL, loc },
        type: BOOL,
        loc,
      }
    : {
        kind: "logical",
        op: "||",
        left: { kind: "bin", op: "===", left: a, right: b, type: BOOL, loc },
        right: bothUndefined,
        type: BOOL,
        loc,
      };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: BOOL, loc };
}

/** Whether ToNumeric of a value of this type can only answer a number: a
 * number, string, boolean or unit converts through ToNumber, while an object,
 * array or checked-dynamic value runs its coercion hooks and can answer a
 * BigInt (`Symbol.toPrimitive` returning one). */
export function numericTypeStaysNumber(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "f64" || type.kind === "string" || type.kind === "bool" || isUnitType(type))
    return true;
  if (type.kind === "union") {
    const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
    return arms.every((arm) => numericTypeStaysNumber(lowerer, arm));
  }
  return false;
}

/** A JavaScript operation whose operands are not statically the numbers the
 * operator needs (`"6" / 2`, `true - null`, `s << "1"`, `a ^ b` over
 * strings): the checked-dynamic runtime applies ToPrimitive/ToNumeric (or
 * ToInt32/ToUint32) in Node's order, then answers the operation, so the
 * result is what Node computes and a Symbol or a mixed BigInt throws Node's
 * TypeError. The static type is the operator's own result type: the numeric
 * operators answer a Number unless a BigInt takes part, `+` answers a string
 * when either operand is one, and the bitwise six answer Int32/Uint32. An
 * operand that can coerce to a BigInt keeps the result checked-dynamic, since
 * the operator then answers a BigInt. */
function lowerJsDynArithmetic(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  left: IrExpr,
  right: IrExpr,
): IrExpr {
  const loc = locOf(expr);
  const text = ts.tokenToString(expr.operatorToken.kind) ?? "?";
  const args = [lowerer.coerceToExpected(left, DYN), lowerer.coerceToExpected(right, DYN)];
  const bigint = left.type.kind === "bigint" || right.type.kind === "bigint";
  if (text === "+") {
    const add: IrExpr = { kind: "libCall", fn: "dyn.add", args, type: DYN, loc };
    return left.type.kind === "string" || right.type.kind === "string"
      ? { kind: "dynCheck", value: add, type: STRING, loc }
      : add;
  }
  const op: IrExpr = { kind: "strLit", value: text, type: STRING, loc };
  const arithmetic = text === "-" || text === "*" || text === "/" || text === "%" || text === "**";
  const value: IrExpr = {
    kind: "libCall",
    fn: arithmetic ? "dyn.arithmetic" : "dyn.bitwise",
    args: [...args, op],
    type: DYN,
    loc,
  };
  const result: IrType | null = bigint
    ? BIGINT_T
    : numericTypeStaysNumber(lowerer, left.type) && numericTypeStaysNumber(lowerer, right.type)
      ? F64
      : null;
  return result === null ? value : { kind: "dynCheck", value, type: result, loc };
}

/** A JavaScript numeric operator with one BigInt operand and one other value
 * (`1n + 1`, `6n & true`, `8n / "2"`), or `>>>` over two BigInts. TypeScript
 * refuses each of these forms because it has no conversion for them, while
 * JavaScript applies ToNumeric to both operands before the operation: a
 * primitive operand throws the mixed-type TypeError, a primitive wrapper or a
 * conversion hook yields its BigInt and the BigInt operation answers, and
 * `>>>` has no BigInt form at all. The checked-dynamic operator applies that
 * order, and `dynCheck` keeps the operator's own BigInt result type. A pair of
 * BigInt operands of any other operator keeps the static BigInt arms below, so
 * a program that compiles today keeps its IR, and so does every other operator
 * (a comparison keeps its `bigint.cmpNumber`/`dyn.compare` arm). */
function lowerBigIntOperandOperator(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  op: ts.SyntaxKind,
  left: IrExpr,
  right: IrExpr,
): IrExpr | null {
  const arithmetic =
    op === ts.SyntaxKind.MinusToken ||
    op === ts.SyntaxKind.AsteriskToken ||
    op === ts.SyntaxKind.SlashToken ||
    op === ts.SyntaxKind.PercentToken ||
    op === ts.SyntaxKind.AsteriskAsteriskToken;
  const bitwise =
    op === ts.SyntaxKind.AmpersandToken ||
    op === ts.SyntaxKind.BarToken ||
    op === ts.SyntaxKind.CaretToken ||
    op === ts.SyntaxKind.LessThanLessThanToken ||
    op === ts.SyntaxKind.GreaterThanGreaterThanToken ||
    op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken;
  if (op !== ts.SyntaxKind.PlusToken && !arithmetic && !bitwise) return null;
  const bigintLeft = left.type.kind === "bigint";
  const bigintRight = right.type.kind === "bigint";
  if (!bigintLeft && !bigintRight) return null;
  if (!isJsSourceFile(ts.getSourceFileOfNode(expr))) return null;
  const unsignedShift = op === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken;
  if (!unsignedShift && bigintLeft === bigintRight) return null;
  // A partner the arms below already answer keeps its IR: `dyn` reaches the
  // checked-dynamic operator, and `1n + "x"` concatenates through the static
  // string arm. Only the pieces TypeScript refused need this path.
  const other = bigintLeft ? right : left;
  if (other.type.kind === "dyn") return null;
  if (op === ts.SyntaxKind.PlusToken && other.type.kind === "string") return null;
  const loc = locOf(expr);
  const l = lowerer.coerceToExpected(left, DYN);
  const r = lowerer.coerceToExpected(right, DYN);
  if (l.type.kind !== "dyn" || r.type.kind !== "dyn") return null;
  const args = [l, r];
  // A partner may reach ToPrimitive as a string, where `+` concatenates
  // (`1n + {}` is "1[object Object]"), so the sum keeps the operator's own
  // untyped JavaScript result.
  if (op === ts.SyntaxKind.PlusToken)
    return { kind: "libCall", fn: "dyn.add", args, type: DYN, loc };
  const value: IrExpr = {
    kind: "libCall",
    fn: arithmetic ? "dyn.arithmetic" : "dyn.bitwise",
    args: [...args, { kind: "strLit", value: ts.tokenToString(op) ?? "?", type: STRING, loc }],
    type: DYN,
    loc,
  };
  return { kind: "dynCheck", value, type: BIGINT_T, loc };
}

/** The value a chained JavaScript assignment holds in a temporary: the RHS's
 * own value, except that a unit-typed RHS (`null`, `undefined`) or a void
 * expression becomes the checked-dynamic null/undefined. A local cannot hold
 * a bare unit type, and the assignment still yields exactly what was
 * written. */
function heldAssignValue(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const raw = lowerer.lowerExpr(node);
  if (raw.type.kind === "void")
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: raw, loc: raw.loc }],
      result: dynUndefinedExpr(raw.loc),
      type: DYN,
      loc: raw.loc,
    };
  return isUnitType(raw.type) ? lowerer.coerceInto(node, raw, DYN) : raw;
}

/** The value an assignment expression yields when its RIGHT side is a bare
 * unit (`void 0`, `undefined`, `null`, a void-returning call): the unit
 * itself, held checked-dynamic like every other unit-typed value, since a
 * bare unit type has no local of its own. Null when the right side is not a
 * unit, so the slot-typed value is the assignment's yield. */
function unitYieldValue(lowerer: Lowerer, expr: ts.BinaryExpression, loc: SrcLoc): IrExpr | null {
  const flags = lowerer.typeOf(expr).flags;
  if ((flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0) return dynUndefinedExpr(loc);
  if ((flags & ts.TypeFlags.Null) !== 0)
    return {
      kind: "dynFrom",
      value: { kind: "unitLit", unit: "null", type: NULL_T, loc },
      type: DYN,
      loc,
    };
  return null;
}

/** A STRICT-mode write to a name nothing declares: Node evaluates the
 * right-hand side and then throws the catchable ReferenceError at the
 * assignment (PutValue on an unresolvable reference). `rhs` is null for a
 * compound assignment, whose GetValue throws before its operand evaluates.
 * A sloppy-mode write creates a global property instead, which keeps its
 * SC1091 refusal. Null for every other target. */
export function strictUndeclaredWriteExpr(
  lowerer: Lowerer,
  name: ts.Identifier,
  loc: SrcLoc,
): IrExpr | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(name)) || !isJsWriteTarget7(name)) return null;
  if (!isStrictCode(name) || lowerer.resolveValueSymbol(name) !== null) return null;
  return {
    kind: "libCall",
    fn: "global.undefRead",
    args: [{ kind: "strLit", value: name.text, type: STRING, loc }],
    type: DYN,
    loc,
  };
}

/** A strict compound assignment (`x += v`) to a name nothing declares: the
 * published global's old value reads first (an absent name throws Node's
 * ReferenceError there, before the right side evaluates), then the operator
 * runs on the checked-dynamic values and the property is written. */
export function strictUndeclaredCompound(
  lowerer: Lowerer,
  name: ts.Identifier,
  expr: ts.BinaryExpression,
  compound: CompoundOp,
  loc: SrcLoc,
): IrExpr | null {
  const target = strictUndeclaredGlobalTarget(lowerer, name, loc);
  if (target === null) return null;
  const old = lowerer.declareHiddenLocal("%globalOld", DYN);
  const next = lowerer.declareHiddenLocal("%globalNew", DYN);
  const rhs = lowerer.lowerExprExpecting(expr.right, DYN);
  return {
    kind: "seqExpr",
    stmts: [
      target.guard,
      { kind: "varDecl", localId: old.id, init: target.read, loc },
      {
        kind: "varDecl",
        localId: next.id,
        init: dynCompoundValue(compound, varRef(old.id, DYN, loc), rhs, loc),
        loc,
      },
      target.write(varRef(next.id, DYN, loc)),
    ],
    result: varRef(next.id, DYN, loc),
    type: DYN,
    loc,
  };
}

/** A strict-mode `=` on a name nothing declares: Node evaluates the
 * right-hand side, then PutValue resolves the reference through the global
 * object — updating the property when the program created one
 * (`globalThis.x = 1; x = 2` stays valid in strict code) and throwing the
 * ReferenceError only when the global object has none. The write goes
 * through the existing checked-dynamic global-object property path
 * (global.bindingHas + dyn.keySet on the global object), so no runtime
 * entry point is added. */
export function strictUndeclaredWriteValue(
  lowerer: Lowerer,
  name: ts.Identifier,
  rhs: ts.Expression,
  loc: SrcLoc,
): IrExpr | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(name)) || !isJsWriteTarget7(name)) return null;
  if (!isStrictCode(name) || lowerer.resolveValueSymbol(name) !== null) return null;
  const key = (): IrExpr => ({ kind: "strLit", value: name.text, type: STRING, loc });
  const value = lowerer.lowerExprExpecting(rhs, DYN);
  const tmp = lowerer.declareHiddenLocal("%globalWrite", DYN);
  const has: IrExpr = { kind: "libCall", fn: "global.bindingHas", args: [key()], type: BOOL, loc };
  const set: IrExpr = {
    kind: "libCall",
    fn: "dyn.keySet",
    args: [
      lowerSloppyGlobalReceiver(lowerer, name, loc),
      key(),
      { kind: "varRef", localId: tmp.id, type: DYN, loc },
    ],
    type: VOID,
    loc,
  };
  const absent: IrExpr = {
    kind: "libCall",
    fn: "global.undefRead",
    args: [key()],
    type: VOID,
    loc,
  };
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: tmp.id, init: value, loc },
      {
        kind: "if",
        cond: has,
        then: [{ kind: "exprStmt", expr: set, loc }],
        else_: [{ kind: "exprStmt", expr: absent, loc }],
        loc,
      },
    ],
    result: { kind: "varRef", localId: tmp.id, type: DYN, loc },
    type: DYN,
    loc,
  };
}

function strictUndeclaredWrite(
  lowerer: Lowerer,
  name: ts.Identifier,
  rhs: ts.Expression | null,
  loc: SrcLoc,
): IrExpr | null {
  return rhs === null
    ? strictUndeclaredWriteExpr(lowerer, name, loc)
    : strictUndeclaredWriteValue(lowerer, name, rhs, loc);
}

/** `u < s` where `u` is a `string | undefined` union (a RegExp capture or an
 * unchecked index read): ToPrimitive/ToNumber of an absent value is NaN, so
 * every relational comparison with it is false; a present value compares as
 * its string. The operands are evaluated once. Null when neither side has
 * that shape, or when the other side is not a string (its numeric
 * conversion would change the result). */
function lowerOptionalStringCompare(
  lowerer: Lowerer,
  left: IrExpr,
  right: IrExpr,
  op: "<" | "<=" | ">" | ">=",
  loc: SrcLoc,
): IrExpr | null {
  const optionalString = (
    type: IrType,
  ): { unionId: string; stringTag: number; undefinedTag: number } | null => {
    if (type.kind !== "union") return null;
    const def = lowerer.unions.get(type.unionId);
    if (!def || def.arms.length !== 2) return null;
    const undefinedTag = lowerer.armTag(type.unionId, UNDEFINED_T);
    const stringTag = lowerer.armTag(type.unionId, STRING);
    if (undefinedTag < 0 || stringTag < 0) return null;
    return { unionId: type.unionId, stringTag, undefinedTag };
  };
  const leftOptional = optionalString(left.type);
  const rightOptional = optionalString(right.type);
  if (leftOptional === null && rightOptional === null) return null;
  if (leftOptional === null && left.type.kind !== "string") return null;
  if (rightOptional === null && right.type.kind !== "string") return null;
  const stmts: IrStmt[] = [];
  const stable = (value: IrExpr): IrExpr => {
    /* A literal cannot change and runs no code; every other operand is
     * evaluated into a hidden local here, in source order, because the other
     * operand may write a variable this one reads. */
    if (
      value.kind === "strLit" ||
      value.kind === "numLit" ||
      value.kind === "boolLit" ||
      value.kind === "unitLit"
    )
      return value;
    const local = lowerer.declareHiddenLocal("%compareOperand", value.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: value, loc });
    return varRef(local.id, value.type, loc);
  };
  const l = stable(left);
  const r = stable(right);
  // The absent arm makes the whole comparison false, whichever operand holds
  // it; a present operand extracts the string arm.
  let absent: IrExpr | null = null;
  const addAbsent = (value: IrExpr, shape: { unionId: string; undefinedTag: number }): void => {
    const test: IrExpr = {
      kind: "unionIsTag",
      unionId: shape.unionId,
      tag: shape.undefinedTag,
      negated: false,
      value,
      type: BOOL,
      loc,
    };
    absent =
      absent === null
        ? test
        : { kind: "logical", op: "||", left: absent, right: test, type: BOOL, loc };
  };
  if (leftOptional) addAbsent(l, leftOptional);
  if (rightOptional) addAbsent(r, rightOptional);
  const present = (value: IrExpr, shape: { unionId: string; stringTag: number } | null): IrExpr =>
    shape === null
      ? value
      : {
          kind: "unionNarrow",
          unionId: shape.unionId,
          tag: shape.stringTag,
          value,
          type: STRING,
          loc,
        };
  const compare: IrExpr = {
    kind: "strCmp",
    op,
    left: present(l, leftOptional),
    right: present(r, rightOptional),
    type: BOOL,
    loc,
  };
  const result: IrExpr =
    absent === null
      ? compare
      : {
          kind: "ternary",
          cond: absent,
          then: { kind: "boolLit", value: false, type: BOOL, loc },
          else_: compare,
          type: BOOL,
          loc,
        };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: BOOL, loc };
}

export function lowerBinary(lowerer: Lowerer, expr: ts.BinaryExpression): IrExpr {
  const loc = locOf(expr);
  const op = expr.operatorToken.kind;

  const cacheHas = lowerRequireCacheHas(lowerer, expr);
  if (cacheHas) return cacheHas;

  if (lowerer.nanCodedReads?.needsUndefinedEquality(expr)) {
    const undefinedEquality = lowerNanCodedEquality(lowerer, expr);
    if (undefinedEquality) return undefinedEquality;
  }

  if (
    op === ts.SyntaxKind.EqualsToken ||
    (op >= ts.SyntaxKind.FirstCompoundAssignment && op <= ts.SyntaxKind.LastCompoundAssignment)
  ) {
    const urlWrite = lowerUrlAssignment(lowerer, expr);
    if (urlWrite) return urlWrite;
    if (op === ts.SyntaxKind.EqualsToken) {
      // `console.log = replacement` in value position: the override map
      // write, yielding the right-hand side (console-overrides.ts).
      if (
        (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) &&
        isConsoleMemberTarget(lowerer, expr.left)
      )
        return consoleMemberWriteExpr(lowerer, expr.left, expr.right, loc);
      const prototypeWrite = lowerClassPrototypeComputedAssignment(lowerer, expr);
      if (prototypeWrite) return prototypeWrite;
      const staticPrivateWrite = lowerStaticPrivateAssignment(lowerer, expr);
      if (staticPrivateWrite) return staticPrivateWrite;
      const callableWrite = lowerNativeFunctionAssignment(lowerer, expr);
      if (callableWrite) return callableWrite;
      const dereferenced = lowerDereferencedElementAssignment(lowerer, expr);
      if (dereferenced) return dereferenced;
    }
    if (
      op === ts.SyntaxKind.QuestionQuestionEqualsToken ||
      op === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
      op === ts.SyntaxKind.BarBarEqualsToken
    ) {
      return lowerShortCircuitAssignment(lowerer, expr);
    }
    if (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) {
      fenceNodeModuleMutation(lowerer, expr.left, "assignment");
    }
    if (ts.isElementAccessExpression(expr.left)) fenceCopiedKeyedWrite(lowerer, expr.left);
    // The writable Event accessors on Event subclass instances, in value
    // position (`const r = (event.returnValue = false)`).
    if (op === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(expr.left)) {
      const abortWrite = lowerAbortHandlePropertyWrite(lowerer, expr.left, expr.right);
      if (abortWrite) return abortWrite;
      const perfWrite = lowerPerfHandlerWrite(lowerer, expr.left, expr.right);
      if (perfWrite) return perfWrite;
      const eventWrite = lowerEventObjectPropertyWrite(lowerer, expr.left, expr.right);
      if (eventWrite) return eventWrite;
    }
    // `x = e` in EXPRESSION position (`while ((idx = s.indexOf("\n")) !== -1)`,
    // `f(x = v)`): evaluate e once, write the binding, yield the assigned
    // value — JS evaluation order. Variable targets only (locals and module
    // globals, captured/boxed included); the RHS coerces into the binding's
    // type exactly like statement position, and the expression's value is
    // the coerced binding-typed value (representation change only — never
    // observably different from JS's raw-RHS yield). Indexed compounds
    // use a sequenced read/modify/write; other member targets and
    // destructuring targets stay fenced.
    if (op === ts.SyntaxKind.EqualsToken && ts.isIdentifier(expr.left)) {
      const target = lowerer.resolveWritable(expr.left);
      if (!target) {
        const referenceError = strictUndeclaredWrite(lowerer, expr.left, expr.right, loc);
        if (referenceError) return referenceError;
        lowerer.rejectUnresolved(
          expr.left,
          `assignment to '${expr.left.text}' (not a writable local or module global)`,
        );
      }
      const value = lowerer.lowerExprExpecting(expr.right, target.type);
      refuseCopiedStore(lowerer, expr.left, target.type, expr.right);
      const runtimeOptionalRoot = lowerer.runtimeOptionalRootOf(target);
      if (lowerer.runtimeOptionalStorageLocals.has(runtimeOptionalRoot))
        lowerer.runtimeOptionalLocals.add(runtimeOptionalRoot);
      return { kind: "assignExpr", localId: target.id, value, type: target.type, loc };
    }
    const indexedCompound = COMPOUND_ASSIGN_OPS[op];
    if (indexedCompound !== undefined && ts.isElementAccessExpression(expr.left)) {
      if (symbolFieldInfo(lowerer, expr.left))
        return lowerFieldCompoundValue(lowerer, expr.left, indexedCompound, expr.right, loc);
      return lowerElementCompound(lowerer, expr, indexedCompound);
    }
    if (indexedCompound !== undefined && ts.isIdentifier(expr.left)) {
      const target = lowerer.resolveWritable(expr.left);
      if (!target) {
        const compoundWrite = strictUndeclaredCompound(
          lowerer,
          expr.left,
          expr,
          indexedCompound,
          loc,
        );
        if (compoundWrite) return compoundWrite;
        const referenceError = strictUndeclaredWrite(lowerer, expr.left, null, loc);
        if (referenceError) return referenceError;
        lowerer.rejectUnresolved(expr.left, "assignment to an unresolved variable");
      }
      const value = lowerCompoundValueToTarget(lowerer, expr, indexedCompound, target);
      return { kind: "assignExpr", localId: target.id, value, type: target.type, loc };
    }
    if (
      indexedCompound !== undefined &&
      (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) &&
      !(ts.isPropertyAccessExpression(expr.left) && expr.left.questionDotToken)
    ) {
      fenceReadonlyExpandoWrite(lowerer, expr.left);
      const target = ts.isPropertyAccessExpression(expr.left)
        ? nsWritableTarget(lowerer, expr.left)
        : null;
      if (target) {
        const value = lowerCompoundValueToTarget(lowerer, expr, indexedCompound, target);
        return { kind: "assignExpr", localId: target.id, value, type: target.type, loc };
      }
      return lowerFieldCompoundValue(lowerer, expr.left, indexedCompound, expr.right, loc);
    }
    // `events.defaultMaxListeners = v` — the module-property write
    // Node validates (validateNumber(n, 'defaultMaxListeners', 0)):
    // the value crosses into the checked-dynamic tree and the runtime ladder throws
    // ERR_INVALID_ARG_TYPE / ERR_OUT_OF_RANGE with Node's exact slot
    // name; valid numbers apply. The expression's value is the RHS
    // (JS's assignment yield).
    if (
      op === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(expr.left) &&
      !expr.left.questionDotToken &&
      expr.left.name.text === "defaultMaxListeners"
    ) {
      const bi = lowerer.builtinMemberOf(expr.left);
      if (bi && bi.module === "events" && bi.member === "defaultMaxListeners") {
        const rhs = lowerer.lowerExpr(expr.right);
        if (rhs.type.kind === "dyn" || rhs.kind === "unitLit" || lowerer.dynConvertible(rhs.type)) {
          const valTmp = lowerer.declareHiddenLocal("%setVal", rhs.type);
          const valRef = (): IrExpr => ({
            kind: "varRef",
            localId: valTmp.id,
            type: rhs.type,
            loc,
          });
          const dynVal: IrExpr =
            rhs.type.kind === "dyn"
              ? valRef()
              : { kind: "dynFrom", value: valRef(), type: DYN, loc };
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: valTmp.id, init: rhs, loc },
              {
                kind: "exprStmt",
                expr: {
                  kind: "libCall",
                  fn: "emitter.setDefaultMaxChk",
                  args: [
                    dynVal,
                    { kind: "strLit", value: "defaultMaxListeners", type: STRING, loc },
                  ],
                  type: VOID,
                  loc,
                },
                loc,
              },
            ],
            result: valRef(),
            type: rhs.type,
            loc,
          };
        }
      }
    }
    // Member targets whose storage IS a module global — namespace
    // members (`N.x`): the same assignExpr, since the "member" is a
    // variable. Expando function members (`Foo.baz`) are callable-member
    // table data and lower with every other callable member.
    if (
      op === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) &&
      !(ts.isPropertyAccessExpression(expr.left) && expr.left.questionDotToken)
    ) {
      fenceReadonlyExpandoWrite(lowerer, expr.left);
      const target = ts.isPropertyAccessExpression(expr.left)
        ? nsWritableTarget(lowerer, expr.left)
        : null;
      if (target) {
        const value = lowerer.lowerExprExpecting(expr.right, target.type);
        refuseCopiedStore(lowerer, expr.left, target.type, expr.right);
        return { kind: "assignExpr", localId: target.id, value, type: target.type, loc };
      }
      // Bundled numeric enums use e[e["name"] = value] = "name".
      // Capture the receiver and key before the RHS. PutValue coerces the
      // key afterward, then yields the RHS without rereading the property.
      if (ts.isElementAccessExpression(expr.left) && !expr.left.questionDotToken) {
        const recv = tryLowerExpression(lowerer, expr.left.expression);
        if (
          recv &&
          (recv.type.kind === "dyn" ||
            (recv.type.kind === "array" &&
              isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
              lowerer.dynConvertible(recv.type)))
        ) {
          return lowerDynMemberAssignment(
            lowerer,
            expr,
            lowerer.coerceInto(expr.left.expression, recv, DYN),
          );
        }
        if (recv?.type.kind === "array" || recv?.type.kind === "bytes") {
          const receiver = lowerer.declareHiddenLocal("%setArray", recv.type);
          // An undefined index names the "undefined" property
          // (undefined-index.ts), which a typed array cannot hold.
          const rawIndex = lowerer.lowerExpr(expr.left.argumentExpression);
          const split =
            recv.type.kind === "bytes"
              ? splitUndefinedIndex(
                  lowerer,
                  rawIndex,
                  expr.left.argumentExpression,
                  locOf(expr.left.argumentExpression),
                )
              : null;
          const index =
            split?.index ??
            lowerOptionalIndex(
              lowerer,
              rawIndex,
              locOf(expr.left.argumentExpression),
              expr.left.argumentExpression,
            );
          // A JavaScript file's typed-array store with a checked-dynamic
          // index (`used[a] = 1`, an untyped parameter): the write goes
          // through the checked-dynamic property store, whose integer-indexed
          // exotic write coerces the value and ignores an out-of-range index,
          // exactly as Node's does. The statement form of the store takes the
          // same route (element-access.ts, lowerElementWrite).
          if (index.type.kind === "dyn" && recv.type.kind === "bytes")
            return lowerDynMemberAssignment(
              lowerer,
              expr,
              lowerer.coerceInto(expr.left.expression, recv, DYN),
            );
          if (index.type.kind !== "f64")
            lowerer.unsupported(
              "SC1090",
              expr.left.argumentExpression,
              "indexing with non-number keys",
            );
          // An element of a kept array rebuilds an assigned existing array
          // into its own element layout, so a later write through the
          // assigned name would reach only the copy (SC2021): the same
          // refusal the statement form of this store makes.
          if (recv.type.kind === "array")
            refuseCopiedStore(lowerer, expr.left, recv.type.elem, expr.right);
          const key = lowerer.declareHiddenLocal("%setIndex", F64);
          const raw = lowerer.lowerExpr(expr.right);
          // A unit RHS (`void 0`, `undefined`, `null`) has no local of its
          // own: a bare unit type has no representation to hold. The array
          // store takes it in the element's undefined-armed slot type (its
          // arraySetUndefined write), and the assignment yields that armed
          // value — which is also what lets a chain (`a[0] = a[1] = void 0`)
          // feed the outer store instead of a checked-dynamic value it would
          // check against the bare element payload. A checked-dynamic RHS of
          // an element-carrying array takes the same slot so a `undefined`
          // held there lands as an absent element, not a failed check.
          const unit = isUnitType(raw.type);
          const decls: IrStmt[] = [];
          let storeValue: IrExpr = raw;
          let result: IrExpr;
          if (unit && raw.kind !== "unitLit") {
            // A non-literal unit value is run for its effects; the value it
            // produces is the literal (Node evaluates the RHS exactly once).
            decls.push({ kind: "exprStmt", expr: raw, loc });
            storeValue = {
              kind: "unitLit",
              unit: raw.type.kind === "nullT" ? "null" : "undefined",
              type: raw.type,
              loc,
            };
          }
          if (
            recv.type.kind === "array" &&
            (unit || (raw.type.kind === "dyn" && recv.type.optionalElements === true))
          ) {
            const slotT = arrayValueType(lowerer, recv.type.elem);
            const held = lowerer.declareHiddenLocal("%setValue", slotT);
            decls.push({
              kind: "varDecl",
              localId: held.id,
              init: lowerer.coerceInto(expr.right, storeValue, slotT),
              loc,
            });
            storeValue = varRef(held.id, slotT, loc);
            result = storeValue;
          } else if (unit) {
            // A typed array stores ToNumber(undefined) (NaN), but the
            // assignment's value is the unit itself, held checked-dynamic
            // like every other undefined-typed value (`let u = void 0`).
            result =
              raw.type.kind === "nullT"
                ? {
                    kind: "dynFrom",
                    value: { kind: "unitLit", unit: "null", type: raw.type, loc },
                    type: DYN,
                    loc,
                  }
                : dynUndefinedExpr(loc);
          } else {
            const held = lowerer.declareHiddenLocal("%setValue", raw.type);
            decls.push({ kind: "varDecl", localId: held.id, init: storeValue, loc });
            storeValue = varRef(held.id, raw.type, loc);
            result = storeValue;
          }
          const arr = varRef(receiver.id, recv.type, loc);
          const idx = varRef(key.id, F64, loc);
          const store: IrStmt =
            recv.type.kind === "array"
              ? arrayValueStore(lowerer, arr, idx, storeValue, recv.type.elem, loc)
              : {
                  kind: "bytesSet",
                  arr,
                  index: idx,
                  value: lowerer.coerceInto(expr.right, storeValue, F64),
                  loc,
                };
          const write: IrStmt = split
            ? {
                kind: "if",
                cond: split.isUndefined,
                then: [undefinedTypedArrayKeyFence(lowerer, expr.left, loc)],
                else_: [store],
                loc,
              }
            : store;
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: receiver.id, init: recv, loc },
              ...(split?.stmts ?? []),
              { kind: "varDecl", localId: key.id, init: index, loc },
              ...decls,
              write,
            ],
            result,
            type: result.type,
            loc,
          };
        }
      }

      // `h.k = v` on a CHECKED-DYNAMIC receiver in VALUE position
      // (`var _ = module.exports = foo`): receiver first, then RHS
      // (JS's reference-before-value order), the keyed write, and the
      // RHS value is the expression's value — its OWN type, so the
      // consumer sees exactly what the checker typed.
      if (ts.isPropertyAccessExpression(expr.left) && !expr.left.questionDotToken) {
        // A member of a module whose exports object some code takes is
        // written through that object (cjs-exports-object-value.ts).
        {
          let inFunction = false;
          for (let p: ts.Node | undefined = expr.parent; p !== undefined; p = p.parent) {
            if (ts.isFunctionLike(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) {
              inFunction = true;
              break;
            }
          }
          const viaObject = lowerCjsExportsObjectWrite(
            lowerer,
            expr.left,
            expr.right,
            inFunction
              ? cjsExportMemberWriteGlobalOf(lowerer, expr.left)
              : cjsInFileExportGlobalOf(lowerer, expr.left),
          );
          if (viaObject) return viaObject;
        }
        // `const src = exports.src = []`: an export member assigned in
        // value position writes its export global and yields the value.
        {
          let inFunction = false;
          for (let p: ts.Node | undefined = expr.parent; p !== undefined; p = p.parent) {
            if (ts.isFunctionLike(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p)) {
              inFunction = true;
              break;
            }
          }
          const g = inFunction
            ? cjsExportMemberWriteGlobalOf(lowerer, expr.left)
            : cjsInFileExportGlobalOf(lowerer, expr.left);
          if (g) {
            const value = lowerer.lowerExprExpecting(expr.right, g.type);
            const tmp = lowerer.declareHiddenLocal("%exportValue", value.type);
            const result = varRef(tmp.id, value.type, loc);
            return {
              kind: "seqExpr",
              stmts: [
                { kind: "varDecl", localId: tmp.id, init: value, loc },
                { kind: "assign", localId: g.id, value: result, loc },
                // A conditional whole export that selected this table answers
                // Node's shared exports object, so its slots follow the write.
                ...lowerer.cjsConditionalExportMirrorStmts(g.id, result, expr.right, loc),
                // A module of a require() cycle keeps the live exports
                // object: this write lands there too, where it runs.
                ...cjsPartialExportMirror(
                  lowerer,
                  ts.getSourceFileOfNode(expr),
                  expr.left.name.text,
                  result,
                  expr.right,
                  loc,
                ),
              ],
              result,
              type: value.type,
              loc,
            };
          }
        }
        const recv = tryLowerExpression(lowerer, expr.left.expression);
        if (recv && recv.type.kind === "dyn") return lowerDynMemberAssignment(lowerer, expr, recv);
        const unionWrite = lowerUnionFieldWrite(lowerer, expr.left, expr.right);
        if (unionWrite) return unionWrite;
        const field = lowerer.fieldTarget(expr.left);
        if (field) {
          const recvTmp = lowerer.declareHiddenLocal("%setReceiver", field.obj.type);
          const receiver = field.obj;
          field.obj = varRef(recvTmp.id, receiver.type, loc);
          const value = lowerer.lowerExprExpecting(expr.right, field.fieldType);
          refuseCopiedStore(lowerer, expr.left, field.fieldType, expr.right);
          const valTmp = lowerer.declareHiddenLocal("%setValue", value.type);
          const stored = varRef(valTmp.id, value.type, loc);
          // The chain's value is the RIGHT side's value (JS's GetValue of
          // the assigned reference), not the slot's type. When the right
          // side is a bare unit (`void 0`), the field keeps it in its
          // undefined arm while the expression yields undefined itself —
          // typed checked-dynamic, like every other unit-typed value, so an
          // outer link whose destination is a DIFFERENT undefined-armed
          // union (`this.ready = this.result = void 0` with `ready:
          // boolean | undefined`) converts honestly instead of demanding a
          // union-arm mapping that does not exist.
          const result = unitYieldValue(lowerer, expr, loc) ?? stored;
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: recvTmp.id, init: receiver, loc },
              { kind: "varDecl", localId: valTmp.id, init: value, loc },
              lowerer.fieldSetStmt(field, stored, loc, expr.left),
            ],
            result,
            type: result.type,
            loc,
          };
        }
      }
    }
    // Destructuring assignment in VALUE position (`(() => [i] = [i+1])()`,
    // `({} = {x} = a)`, `var d = ([] = src)`): the statement machinery's
    // parts under a seqExpr — the expression's value is the RHS value
    // (JS's GetValue of the right reference), which is exactly the
    // parts' hidden temp.
    if (
      op === ts.SyntaxKind.EqualsToken &&
      (ts.isObjectLiteralExpression(expr.left) || ts.isArrayLiteralExpression(expr.left))
    ) {
      const parts = lowerer.lowerDestructuringAssignParts(expr.left, expr.right, loc);
      return {
        kind: "seqExpr",
        stmts: parts.stmts,
        result: parts.value,
        type: parts.value.type,
        loc,
      };
    }
    // `a[k] = b[k] = v` in a JavaScript file: a member write in value
    // position lowers as its statement form and yields the value. The
    // receiver, the key and the value are evaluated in that order into
    // temporaries first. A receiver held in a temporary must be a
    // checked-dynamic value, which the temporary shares; any other receiver
    // must be a variable or `this`.
    if (
      op === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(expr.left) || ts.isElementAccessExpression(expr.left)) &&
      !expr.left.questionDotToken
    ) {
      const target = expr.left;
      const receiverNode = target.expression;
      const bareReceiver =
        ts.isIdentifier(receiverNode) || receiverNode.kind === ts.SyntaxKind.ThisKeyword;
      if (bareReceiver || tryLowerExpression(lowerer, receiverNode)?.type.kind === "dyn") {
        const stmts: IrStmt[] = [];
        const overrides: { node: ts.Expression; value: IrExpr }[] = [];
        const hold = (node: ts.Expression, name: string): IrExpr => {
          const value = heldAssignValue(lowerer, node);
          const local = lowerer.declareHiddenLocal(name, value.type);
          stmts.push({ kind: "varDecl", localId: local.id, init: value, loc: value.loc });
          const held = varRef(local.id, value.type, value.loc);
          overrides.push({ node, value: held });
          return held;
        };
        if (!bareReceiver) hold(receiverNode, "%assignReceiver");
        if (
          ts.isElementAccessExpression(target) &&
          !ts.isIdentifier(target.argumentExpression) &&
          !ts.isStringLiteral(target.argumentExpression) &&
          !ts.isNumericLiteral(target.argumentExpression)
        )
          hold(target.argumentExpression, "%assignKey");
        const result = hold(expr.right, "%assignValue");
        // A parenthesized RHS is the same expression: the chained
        // whole-export lowering strips the parens to find the value it
        // assigns, so the evaluated result stands for the inner node too —
        // the value is evaluated once, as in Node.
        {
          let inner: ts.Expression = expr.right;
          while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
          if (inner !== expr.right) overrides.push({ node: inner, value: result });
        }
        stmts.push(
          lowerer.withExpressionOverrides(overrides, () => lowerer.lowerExprStatement(expr)),
        );
        return { kind: "seqExpr", stmts, result, type: result.type, loc };
      }
    }
    lowerer.unsupported(
      "SC1090",
      expr,
      op === ts.SyntaxKind.EqualsToken
        ? "assignment to non-variables as an expression (only `x = e` over a variable yields a value; write property/destructuring assignments as statements)"
        : "compound assignment as an expression (write `x op= e` as a statement, or spell out `x = x op e`)",
    );
  }
  // An identity comparison with process.env or a value held from it
  // compares the one environment object, which no snapshot can stand for.
  {
    const identity = lowerEnvironmentIdentity(lowerer, expr, loc);
    if (identity) return identity;
  }
  if (op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
    const nullTest = lowerLooseNullCompare(lowerer, expr, loc);
    if (nullTest) return nullTest;
    const looseLeft = deferredSlotOr(lowerer, lowerer.lowerExpr(expr.left));
    const looseRight = deferredSlotOr(lowerer, lowerer.lowerExpr(expr.right));
    // console against a record it could have flowed into, as for `===`.
    refuseConsoleRecordComparison(lowerer, expr, expr.left, expr.right, looseLeft, looseRight);
    const loose = lowerAbstractEquality(
      lowerer,
      looseLeft,
      looseRight,
      op === ts.SyntaxKind.ExclamationEqualsToken,
      loc,
      expr,
    );
    if (loose) return loose;
    lowerer.unsupported(
      "SC1040",
      expr,
      undefined,
      "object-to-primitive loose equality can call user-defined valueOf/toString methods — compare explicit primitive conversions instead",
    );
  }
  if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
    return lowerLogicalChain(lowerer, expr);
  }
  if (op === ts.SyntaxKind.QuestionQuestionToken) {
    return lowerer.lowerNullishCoalesce(expr, loc);
  }
  if (op === ts.SyntaxKind.CommaToken) {
    // Comma expression in VALUE position (`r = ({} = a, [] = a)` — the
    // conformance corpus's paired-destructuring idiom): the left operand
    // runs for EFFECT exactly as its statement lowering (JS discards its
    // value), the right operand is the expression's value — a seqExpr.
    // The validator restricts seqExpr statements to straight-line writes
    // (the lowering point is mid-expression), so a left operand whose
    // statement lowering needs real control flow keeps a pointed fence
    // instead of tripping the validator downstream.
    const effect = lowerer.lowerExprStatement(expr.left);
    if (!seqExprSafeStmt(effect)) {
      lowerer.unsupported(
        "SC1090",
        expr.left,
        "comma expressions whose left operand needs control flow (run it as its own statement first)",
      );
    }
    const result = lowerer.lowerExpr(expr.right);
    return { kind: "seqExpr", stmts: [effect], result, type: result.type, loc };
  }
  if (op === ts.SyntaxKind.InstanceOfKeyword) {
    // The arguments object is an Object and not an Array (arguments-object.ts).
    const argumentsAnswer = lowerArgumentsObjectInstanceOf(lowerer, expr, loc);
    if (argumentsAnswer !== null) return argumentsAnswer;
    return lowerer.lowerInstanceOf(expr, loc);
  }
  if (op === ts.SyntaxKind.InKeyword) {
    return lowerInExpression(lowerer, expr, loc);
  }
  // `typeof e === "string"` on a catch binding or an `unknown` value: a
  // runtime kind test — intercepted BEFORE the operands lower (a raw
  // read of the binding is the narrowness fence, and bare `typeof e`
  // has no lowering).
  if (
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    const test =
      lowerConstructorGlobalTypeofTest(lowerer, expr, loc) ??
      lowerWebAssemblyTypeofTest(lowerer, expr, loc) ??
      lowerErrorCodeTypeofTest(lowerer, expr, loc) ??
      lowerer.lowerCaughtTypeofTest(expr, loc) ??
      lowerDynTypeofTest(lowerer, expr, loc) ??
      lowerUnionTypeofTest(lowerer, expr, loc);
    // These tests can answer from the operand's type alone (a union
    // whose arms all answer alike): a binding an import cycle can reach
    // before its declaration ran keeps its checked read.
    if (test) return withTypeofTestCycleRead(lowerer, expr, test, loc);
  }
  // A process stream value (a `const` alias widened to `unknown` included)
  // is the stream object, never null: `stream === null` folds.
  if (
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    const negated = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
    for (const [side, other] of [
      [expr.left, expr.right],
      [expr.right, expr.left],
    ] as const) {
      if (!ts.isNullLiteral(withoutParentheses(other))) continue;
      if (processStreamMemberOf(lowerer, side) === null) continue;
      return { kind: "boolLit", value: negated, type: BOOL, loc };
    }
  }
  // `Object.getPrototypeOf(value) === Object.prototype`: the plain-object
  // test, answered from the value's kind (a primitive, a Date, an array or a
  // class instance is not one), intercepted BEFORE the call lowers.
  // `x.constructor === Event` for an instance of a DOM class the program
  // never extends: its static class is the instance's own, and both sides
  // name compile-time class values, so the answer folds. (The runtime's
  // interned constructor the instance answers with is the same value the
  // global name reads.)
  if (
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    const plain = plainObjectPrototypeComparison(lowerer, expr, loc);
    if (plain !== null) return plain;
    const negated = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
    for (const [side, other] of [
      [expr.left, expr.right],
      [expr.right, expr.left],
    ] as const) {
      const instance = domInstanceConstructorClass(lowerer, side);
      const globalClass = domGlobalClassName(lowerer, other);
      if (instance !== null && globalClass !== null) {
        // Both operands are evaluated before the comparison. The class value
        // has no effects; the instance side may (a factory that validates
        // and throws), so it lowers for them and the comparison folds.
        const evaluated = tryLowerExpression(lowerer, instance.receiver);
        if (evaluated === null) continue;
        return {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: evaluated, loc }],
          result: {
            kind: "boolLit",
            value: (instance.className === globalClass) !== negated,
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        };
      }
    }
  }
  // `x.constructor === Readable` for an instance of EventEmitter or a
  // stream class: the instance's own class, compared without a class value.
  if (
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    for (const [side, other] of [
      [expr.left, expr.right],
      [expr.right, expr.left],
    ] as const) {
      const ctor = runtimeConstructorReceiver(lowerer, side);
      const target = ctor ? builtinClassRefOf(lowerer, other) : null;
      if (ctor && (target?.kind === "emitter" || target?.kind === "stream")) {
        const negated = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
        return lowerRuntimeConstructorIs(lowerer, ctor.receiver, target.info, negated, loc);
      }
      // `x.constructor === K` for an instance of a program class: whether
      // the instance's own class is K (class-instance-constructor.ts).
      const programClass = lowerInstanceConstructorIs(
        lowerer,
        side,
        other,
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken,
        loc,
      );
      if (programClass !== null) return programClass;
    }
  }
  // `C === EventEmitter` between two builtin class references: the
  // classes are compile-time values, so the answer folds.
  if (
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken
  ) {
    const leftClass = builtinClassRefOf(lowerer, expr.left);
    const rightClass = leftClass === null ? null : builtinClassRefOf(lowerer, expr.right);
    if (leftClass !== null && rightClass !== null) {
      const negated = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      const same = sameBuiltinClass(leftClass, rightClass);
      return { kind: "boolLit", value: same !== negated, type: BOOL, loc };
    }
  }

  const strictEquality =
    op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  // An identifier whose storage is runtime-optional is compared by its
  // stored value: the checker's narrowing to the present arm is not a
  // runtime proof. Identifier reads are pure, so taking the stored value
  // after both operands lowered keeps the evaluation order. A union on
  // the other side keeps the narrowed read (union-to-union comparison
  // has no lowering).
  let left = strictEquality
    ? (lowerAbsenceProbe(lowerer, expr.left) ?? lowerer.lowerExpr(expr.left))
    : lowerer.lowerExpr(expr.left);
  let right = strictEquality
    ? (lowerAbsenceProbe(lowerer, expr.right) ?? lowerer.lowerExpr(expr.right))
    : lowerer.lowerExpr(expr.right);
  // A primitive constructor held as a value adds as its text, which the
  // checker's type names and the untyped addition does not (programs that
  // hold none skip it).
  if (expr.operatorToken.kind === ts.SyntaxKind.PlusToken && lowerer.constructorFunctionTypes) {
    left = builtinConstructorText(lowerer, expr.left, left) ?? left;
    right = builtinConstructorText(lowerer, expr.right, right) ?? right;
  }
  if (strictEquality && isJsSourceFile(ts.getSourceFileOfNode(expr))) {
    // A module view held in checked-dynamic storage is compared as the
    // object it holds: the checker's handle type (a number) must not pull
    // the read back to it.
    const moduleView = (n: ts.Node, e: IrExpr): IrExpr =>
      e.kind === "dynCheck" && e.value.type.kind === "dyn" && isNodeModuleHandle(lowerer, n)
        ? e.value
        : e;
    left = moduleView(expr.left, left);
    right = moduleView(expr.right, right);
    // A view against a module handle (require.cache's entry, require.main)
    // is Node's object against the same object: the handle is read as its
    // view so the comparison is identity.
    const viewOf = (n: ts.Node, e: IrExpr, other: IrExpr): IrExpr =>
      other.type.kind === "dyn" && isNodeModuleHandle(lowerer, n)
        ? {
            kind: "libCall",
            fn: "module.dynOf",
            args: [lowerer.coerceToExpected(e, DYN)],
            type: DYN,
            loc: e.loc,
          }
        : e;
    left = viewOf(expr.left, left, right);
    right = viewOf(expr.right, right, left);
  }
  if (strictEquality) {
    const storedLeft = runtimeOptionalStorageOperand(lowerer, expr.left);
    const storedRight = runtimeOptionalStorageOperand(lowerer, expr.right);
    if (storedLeft !== null && right.type.kind !== "union") left = storedLeft;
    if (storedRight !== null && left.type.kind !== "union") right = storedRight;
    // A typed-array read compared with a plain number needs no
    // `number | undefined` box.
    const fusedLeft = tryLowerBytesReadNumberEquality(lowerer, left, right, expr.right);
    if (fusedLeft) left = fusedLeft;
    else {
      const fusedRight = tryLowerBytesReadNumberEquality(lowerer, right, left, expr.left);
      if (fusedRight) right = fusedRight;
    }
  }
  if (strictEquality && (left.type.kind === "caught" || right.type.kind === "caught")) {
    if (left.type.kind === "caught")
      left = { kind: "caughtToDyn", value: left, type: DYN, loc: left.loc };
    if (right.type.kind === "caught")
      right = { kind: "caughtToDyn", value: right, type: DYN, loc: right.loc };
  }
  const bigintOperand = lowerBigIntOperandOperator(lowerer, expr, op, left, right);
  if (bigintOperand) return bigintOperand;
  if (left.type.kind === "dyn" || right.type.kind === "dyn") {
    // console against a record it could have flowed into (`logger ===
    // console`): refused by name (console-records.ts).
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      refuseConsoleRecordComparison(lowerer, expr, expr.left, expr.right, left, right);
    // The narrowing unit comparisons ARE answerable on unknown: `v ===
    // undefined` / `v !== null` test the dyn node's kind directly, and
    // tsc's control flow narrows the branches (reads then bridge through
    // maybeNarrow's validated extraction).
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken
    ) {
      const negated = op === ts.SyntaxKind.ExclamationEqualsEqualsToken;
      const unit = left.kind === "unitLit" ? left : right.kind === "unitLit" ? right : null;
      const other = left.kind === "unitLit" ? right : left;
      if (unit && other.type.kind === "dyn") {
        return {
          kind: "dynTest",
          test: unit.unit,
          ...(negated ? { negated: true as const } : {}),
          value: other,
          type: BOOL,
          loc,
        };
      }
      // dyn vs SCALAR strict equality (`value !== ""`, `u === 5` — the
      // normalizePricing filter): a guarded kind test + payload compare,
      // JS-exact (strict equality never coerces; a non-matching dyn kind
      // answers false). dyn vs dyn keeps the fence below.
      const dynSide = left.type.kind === "dyn" ? left : right;
      const scalarSide = dynSide === left ? right : left;
      const reference = scalarSide.type;
      if (
        (reference.kind === "object" ||
          reference.kind === "record" ||
          reference.kind === "array" ||
          reference.kind === "bytes" ||
          reference.kind === "func" ||
          reference.kind === "classval" ||
          reference.kind === "regex" ||
          reference.kind === "url" ||
          reference.kind === "bigint" ||
          reference.kind === "symbol" ||
          reference.kind === "map" ||
          reference.kind === "set" ||
          reference.kind === "union" ||
          // A promise of dyn boxes its own promise; other promise types
          // box an adapter that shares the promise's identity.
          reference.kind === "promise" ||
          DYN_HANDLE_KINDS.has(reference.kind)) &&
        lowerer.dynConvertible(reference)
      ) {
        // Records, arrays and byte views compare by the capsule identity
        // their dyn reads produce, including when they arrive through a
        // union (an optional array field read from a typed record).
        const liveArm = (type: IrType): boolean => {
          if (type.kind === "array" || type.kind === "bytes") return true;
          const shape = type.kind === "record" ? lowerer.shapes.get(type.shapeId) : undefined;
          return !!shape && (shape.fields.length > 0 || shape.indexValue !== undefined);
        };
        // A builtin function boxes as its checked twin, the value its
        // module handle answers, so the two compare equal.
        const boxed: IrExpr = {
          kind: "dynFrom",
          value: lowerer.checkedBuiltinValue(scalarSide),
          type: DYN,
          loc: scalarSide.loc,
          ...(reference.kind === "record" ||
          liveArm(reference) ||
          (reference.kind === "union" &&
            (lowerer.unions.get(reference.unionId)?.arms.some(liveArm) ?? false))
            ? { liveRef: true as const }
            : {}),
        };
        if (reference.kind === "func")
          noteDynamicIdentityComparison(lowerer, expr, expr.left, expr.right);
        return {
          kind: "dynScalarEq",
          left: scalarSide === left ? boxed : left,
          right: scalarSide === right ? boxed : right,
          ...(negated ? { negated: true as const } : {}),
          type: BOOL,
          loc,
        };
      }
      // EventEmitter, a stream class or a node:path family against an
      // untyped value in JavaScript: the untyped value can hold the class's
      // untyped constructor or the module object (coerceToExpected), which
      // compare by identity.
      if (
        dynSide.type.kind === "dyn" &&
        isJsSourceFile(expr.getSourceFile()) &&
        ((scalarSide.type.kind === "moduleNs" &&
          (scalarSide.type.moduleId === "builtin:events" ||
            scalarSide.type.moduleId.startsWith("builtin:path"))) ||
          (scalarSide.kind === "classRef" && builtinClassKind(scalarSide.className) !== null))
      ) {
        const boxed = lowerer.coerceToExpected(scalarSide, DYN);
        return {
          kind: "dynScalarEq",
          left: scalarSide === left ? boxed : left,
          right: scalarSide === right ? boxed : right,
          ...(negated ? { negated: true as const } : {}),
          type: BOOL,
          loc,
        };
      }
      // A Date against an untyped value: the same Date object, whose
      // checked-dynamic handle the untyped value would hold.
      if (dynSide.type.kind === "dyn" && scalarSide.type.kind === "date") {
        const boxed = lowerer.coerceToExpected(scalarSide, DYN);
        return {
          kind: "dynScalarEq",
          left: scalarSide === left ? boxed : left,
          right: scalarSide === right ? boxed : right,
          ...(negated ? { negated: true as const } : {}),
          type: BOOL,
          loc,
        };
      }
      if (
        dynSide.type.kind === "dyn" &&
        (scalarSide.type.kind === "f64" ||
          scalarSide.type.kind === "string" ||
          scalarSide.type.kind === "bool" ||
          // dyn vs dyn (`context.actual !== context.exact` —
          // test/common's exit accounting): the runtime's whole-dyn
          // strict equality — scalars by value, units by kind,
          // reference kinds by identity (scr_dyn_strict_eq).
          scalarSide.type.kind === "dyn")
      ) {
        // A generic declaration read through `unknown` compares as the
        // function object it names, which is one object in JavaScript but
        // one closed instance per signature here: the whole-program check
        // refuses it when the program holds the declaration at more than
        // one signature.
        noteDynamicIdentityComparison(lowerer, expr, expr.left, expr.right);
        return {
          kind: "dynScalarEq",
          left,
          right,
          ...(negated ? { negated: true as const } : {}),
          type: BOOL,
          loc,
        };
      }
    }
    const bitwise: Partial<Record<ts.SyntaxKind, string>> = {
      [ts.SyntaxKind.AmpersandToken]: "&",
      [ts.SyntaxKind.BarToken]: "|",
      [ts.SyntaxKind.CaretToken]: "^",
      [ts.SyntaxKind.LessThanLessThanToken]: "<<",
      [ts.SyntaxKind.GreaterThanGreaterThanToken]: ">>",
      [ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken]: ">>>",
    };
    if (bitwise[op]) {
      const l = lowerer.coerceToExpected(left, DYN);
      const r = lowerer.coerceToExpected(right, DYN);
      if (l.type.kind === "dyn" && r.type.kind === "dyn") {
        const value: IrExpr = {
          kind: "libCall",
          fn: "dyn.bitwise",
          args: [l, r, { kind: "strLit", value: bitwise[op]!, type: STRING, loc }],
          type: DYN,
          loc,
        };
        return left.type.kind === "f64" || right.type.kind === "f64"
          ? { kind: "dynCheck", value, type: F64, loc }
          : value;
      }
    }
    // Numeric operators dispatch on ToNumeric's actual Number/BigInt
    // result, including values flowing through native callable properties.
    if (
      isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
      op === ts.SyntaxKind.PlusToken ||
      [
        ts.SyntaxKind.LessThanToken,
        ts.SyntaxKind.LessThanEqualsToken,
        ts.SyntaxKind.GreaterThanToken,
        ts.SyntaxKind.GreaterThanEqualsToken,
      ].includes(op) ||
      [
        ts.SyntaxKind.MinusToken,
        ts.SyntaxKind.AsteriskToken,
        ts.SyntaxKind.SlashToken,
        ts.SyntaxKind.PercentToken,
        ts.SyntaxKind.AsteriskAsteriskToken,
      ].includes(op)
    ) {
      const other = left.type.kind === "dyn" ? right : left;
      const NUM_BIN: Partial<Record<ts.SyntaxKind, "-" | "*" | "/" | "%" | "**">> = {
        [ts.SyntaxKind.MinusToken]: "-",
        [ts.SyntaxKind.AsteriskToken]: "*",
        [ts.SyntaxKind.SlashToken]: "/",
        [ts.SyntaxKind.PercentToken]: "%",
        [ts.SyntaxKind.AsteriskAsteriskToken]: "**",
      };
      const NUM_CMP: Partial<Record<ts.SyntaxKind, "<" | "<=" | ">" | ">=">> = {
        [ts.SyntaxKind.LessThanToken]: "<",
        [ts.SyntaxKind.LessThanEqualsToken]: "<=",
        [ts.SyntaxKind.GreaterThanToken]: ">",
        [ts.SyntaxKind.GreaterThanEqualsToken]: ">=",
      };
      const arith = NUM_BIN[op];
      const cmp = NUM_CMP[op];
      if (arith) {
        const l = lowerer.coerceToExpected(left, DYN);
        const r = lowerer.coerceToExpected(right, DYN);
        if (l.type.kind === "dyn" && r.type.kind === "dyn") {
          const value: IrExpr = {
            kind: "libCall",
            fn: "dyn.arithmetic",
            args: [l, r, { kind: "strLit", value: arith, type: STRING, loc }],
            type: DYN,
            loc,
          };
          const numeric =
            left.type.kind === "bigint" || right.type.kind === "bigint"
              ? BIGINT_T
              : left.type.kind === "f64" || right.type.kind === "f64"
                ? F64
                : null;
          return numeric ? { kind: "dynCheck", value, type: numeric, loc } : value;
        }
      }
      if (cmp && lowerer.dynConvertible(left.type) && lowerer.dynConvertible(right.type)) {
        // A `string | undefined` operand compares statically: an absent
        // value makes the comparison false, a present one compares as its
        // string.
        const optionalStrings = lowerOptionalStringCompare(lowerer, left, right, cmp, loc);
        if (optionalStrings !== null) return optionalStrings;
        return {
          kind: "libCall",
          fn: "dyn.compare",
          args: [
            lowerer.coerceToExpected(left, DYN),
            lowerer.coerceToExpected(right, DYN),
            { kind: "strLit", value: cmp, type: STRING, loc },
          ],
          type: BOOL,
          loc,
        };
      }
      // Untyped addition chooses concatenation or numeric addition only
      // after both operands have undergone ToPrimitive at runtime.
      if (op === ts.SyntaxKind.PlusToken) {
        const l = lowerer.coerceToExpected(left, DYN);
        const r = lowerer.coerceToExpected(right, DYN);
        if (l.type.kind === "dyn" && r.type.kind === "dyn") {
          const value: IrExpr = { kind: "libCall", fn: "dyn.add", args: [l, r], type: DYN, loc };
          // A statically known string operand guarantees a string result.
          return other.type.kind === "string"
            ? { kind: "dynCheck", value, type: STRING, loc }
            : value;
        }
      }
    }
    // Unsupported `any`-origin operations get their specific diagnostic;
    // unknown retains the narrowing diagnostic below.
    if (
      (left.type.kind === "dyn" && lowerer.anyOrigin(expr.left)) ||
      (right.type.kind === "dyn" && lowerer.anyOrigin(expr.right))
    ) {
      // `JSON.parse` and other checked-dynamic producers deliberately
      // remain dyn when assigned to an `any` local: eagerly converting
      // the binding would deep-copy its data and sever aliases. At an
      // unsupported operator, require an explicit represented type.
      lowerer.anyOpFence(`the '${ts.tokenToString(op) ?? ts.syntaxKindName(op)}' operator`, expr);
    }
    // tsc allows ===/!== on unknown (arithmetic/comparisons it rejects
    // itself); a dynamic equality would need a dyn walk — validate first.
    lowerer.unsupported("SC1100", expr, "operators on 'unknown' values");
  }

  if (left.type.kind === "bigint" && right.type.kind === "bigint") {
    const binary: Partial<
      Record<
        ts.SyntaxKind,
        | "bigint.add"
        | "bigint.sub"
        | "bigint.mul"
        | "bigint.div"
        | "bigint.mod"
        | "bigint.pow"
        | "bigint.and"
        | "bigint.or"
        | "bigint.xor"
        | "bigint.shl"
        | "bigint.shr"
      >
    > = {
      [ts.SyntaxKind.PlusToken]: "bigint.add",
      [ts.SyntaxKind.MinusToken]: "bigint.sub",
      [ts.SyntaxKind.AsteriskToken]: "bigint.mul",
      [ts.SyntaxKind.SlashToken]: "bigint.div",
      [ts.SyntaxKind.PercentToken]: "bigint.mod",
      [ts.SyntaxKind.AsteriskAsteriskToken]: "bigint.pow",
      [ts.SyntaxKind.AmpersandToken]: "bigint.and",
      [ts.SyntaxKind.BarToken]: "bigint.or",
      [ts.SyntaxKind.CaretToken]: "bigint.xor",
      [ts.SyntaxKind.LessThanLessThanToken]: "bigint.shl",
      [ts.SyntaxKind.GreaterThanGreaterThanToken]: "bigint.shr",
    };
    const fn = binary[op];
    if (fn) return { kind: "libCall", fn, args: [left, right], type: BIGINT_T, loc };
    if (
      op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      op === ts.SyntaxKind.ExclamationEqualsEqualsToken
    ) {
      const equal: IrExpr = {
        kind: "libCall",
        fn: "bigint.eq",
        args: [left, right],
        type: BOOL,
        loc,
      };
      return op === ts.SyntaxKind.ExclamationEqualsEqualsToken
        ? { kind: "unary", op: "!", operand: equal, type: BOOL, loc }
        : equal;
    }
    if (
      op === ts.SyntaxKind.LessThanToken ||
      op === ts.SyntaxKind.LessThanEqualsToken ||
      op === ts.SyntaxKind.GreaterThanToken ||
      op === ts.SyntaxKind.GreaterThanEqualsToken
    ) {
      const cmp: IrExpr = {
        kind: "libCall",
        fn: "bigint.cmp",
        args: [left, right],
        type: F64,
        loc,
      };
      const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
      const cmpOp =
        op === ts.SyntaxKind.LessThanToken
          ? "<"
          : op === ts.SyntaxKind.LessThanEqualsToken
            ? "<="
            : op === ts.SyntaxKind.GreaterThanToken
              ? ">"
              : ">=";
      return { kind: "bin", op: cmpOp, left: cmp, right: zero, type: BOOL, loc };
    }
  }
  if (
    (left.type.kind === "bigint" && right.type.kind === "f64") ||
    (left.type.kind === "f64" && right.type.kind === "bigint")
  ) {
    if (
      op === ts.SyntaxKind.LessThanToken ||
      op === ts.SyntaxKind.LessThanEqualsToken ||
      op === ts.SyntaxKind.GreaterThanToken ||
      op === ts.SyntaxKind.GreaterThanEqualsToken
    ) {
      const leftBig = left.type.kind === "bigint";
      const big = leftBig ? left : right;
      // `bigint.cmpNumber` takes the bigint operand first, so the number
      // operand of `number <op> bigint` would otherwise be evaluated after
      // the right one. JavaScript reads both operands left to right, so the
      // number operand is held in a hidden local ahead of the call whenever
      // either side does more than read: a read the bigint side may write
      // (`held + 1 < setHeld()`, `box.n < setField()`), or a number operand
      // whose own evaluation has effects (a call, an assignment). A pair that
      // only reads keeps its place and costs nothing.
      const prefix: IrStmt[] = [];
      const holdNumberOperand = (operand: IrExpr): IrExpr => {
        const tmp = lowerer.declareHiddenLocal("%bignum", F64);
        prefix.push({ kind: "varDecl", localId: tmp.id, init: operand, loc });
        return { kind: "varRef", localId: tmp.id, type: F64, loc };
      };
      const readsOnly = isReadOnlyEvaluation(left) && isReadOnlyEvaluation(right);
      const num = leftBig ? right : readsOnly ? left : holdNumberOperand(left);
      const cmp: IrExpr = {
        kind: "libCall",
        fn: "bigint.cmpNumber",
        args: [big, num],
        type: F64,
        loc,
      };
      const cmpLocal = lowerer.declareHiddenLocal("%bigcmp", F64);
      const cmpRef: IrExpr = { kind: "varRef", localId: cmpLocal.id, type: F64, loc };
      const unordered: IrExpr = {
        kind: "bin",
        op: "===",
        left: cmpRef,
        right: { kind: "numLit", value: 2, type: F64, loc },
        type: BOOL,
        loc,
      };
      const zero: IrExpr = { kind: "numLit", value: 0, type: F64, loc };
      const cmpOp = leftBig
        ? op === ts.SyntaxKind.LessThanToken
          ? "<"
          : op === ts.SyntaxKind.LessThanEqualsToken
            ? "<="
            : op === ts.SyntaxKind.GreaterThanToken
              ? ">"
              : ">="
        : op === ts.SyntaxKind.LessThanToken
          ? ">"
          : op === ts.SyntaxKind.LessThanEqualsToken
            ? ">="
            : op === ts.SyntaxKind.GreaterThanToken
              ? "<"
              : "<=";
      const result: IrExpr = {
        kind: "logical",
        op: "&&",
        left: { kind: "unary", op: "!", operand: unordered, type: BOOL, loc },
        right: { kind: "bin", op: cmpOp, left: cmpRef, right: zero, type: BOOL, loc },
        type: BOOL,
        loc,
      };
      return {
        kind: "seqExpr",
        stmts: [...prefix, { kind: "varDecl", localId: cmpLocal.id, init: cmp, loc }],
        result,
        type: BOOL,
        loc,
      };
    }
  }
  // An unchecked array read keeps its undefined arm in the IR even when
  // the checker typed the binding as `string`. An optional string is not
  // itself a string operand for `+`: `undefined + 1` and
  // `undefined + undefined` are NaN, while a present string concatenates.
  // Keep this predicate exact so a nullable string does not take the
  // string path either.
  const optionalStringType = (type: IrType): boolean => {
    if (type.kind !== "union") return false;
    const arms = lowerer.unions.get(type.unionId)?.arms;
    return (
      !!arms &&
      arms.length === 2 &&
      arms.some((arm) => arm.kind === "string") &&
      arms.some((arm) => arm.kind === "undefinedT")
    );
  };
  const arithmeticNumber = (operand: IrExpr, node: ts.Expression): IrExpr =>
    lowerOperatorNumber(lowerer, operand, loc, node);
  const arithmeticLeft = strictEquality ? left : arithmeticNumber(left, expr.left);
  const arithmeticRight = strictEquality ? right : arithmeticNumber(right, expr.right);
  const bothNum = arithmeticLeft.type.kind === "f64" && arithmeticRight.type.kind === "f64";
  const bothStr = left.type.kind === "string" && right.type.kind === "string";

  const lowerOptionalStringPlus = (): IrExpr | null => {
    const leftOptional = optionalStringType(left.type);
    const rightOptional = optionalStringType(right.type);
    if (!leftOptional && !rightOptional) return null;
    const allowed = (type: IrType): boolean =>
      type.kind === "f64" || type.kind === "string" || optionalStringType(type);
    if (!allowed(left.type) || !allowed(right.type)) return null;

    // The tag tests and the chosen concatenation branch must see the same
    // operand values. This matters for `take()[0] + 1` and for two reads
    // with observable getters/calls.
    const prefix: IrStmt[] = [];
    const snapshot = (operand: IrExpr): IrExpr => {
      const tmp = lowerer.declareHiddenLocal("%plus", operand.type);
      prefix.push({ kind: "varDecl", localId: tmp.id, init: operand, loc });
      return varRef(tmp.id, operand.type, loc);
    };
    const stable = (operand: IrExpr): IrExpr => {
      if (isSafeToRepeat(operand) || isSafeToDiscard(operand)) return operand;
      return snapshot(operand);
    };
    // A left operand that is itself a read stays in place when the right
    // operand only reads. When the right operand may write what the left
    // one reads (`local + (local = "second")`), the left value is
    // snapshotted first so the concatenation sees Node's order.
    const stableLeft =
      isSafeToRepeat(left) && !isReadOnlyEvaluation(right) ? snapshot(left) : stable(left);
    const stableRight = stable(right);
    const leftString = lowerer.ensureString(stableLeft, expr.left);
    const rightString = lowerer.ensureString(stableRight, expr.right);
    const concat: IrExpr = {
      kind: "strConcat",
      left: leftString,
      right: rightString,
      type: STRING,
      loc,
    };
    const nan: IrExpr = {
      kind: "bin",
      op: "/",
      left: numLit(0, loc),
      right: numLit(0, loc),
      type: F64,
      loc,
    };
    const resultT: IrType = { kind: "union", unionId: lowerer.unions.intern([F64, STRING]) };
    lowerer.runtimeOptionalArithmeticTypes.set(expr, resultT);
    const numberTag = lowerer.armTag(resultT.unionId, F64);
    const stringTag = lowerer.armTag(resultT.unionId, STRING);
    if (numberTag < 0 || stringTag < 0)
      throw new InternalCompilerError("lowerer bug: optional string plus result union");
    const number = (): IrExpr => ({
      kind: "unionWrap",
      unionId: resultT.unionId,
      tag: numberTag,
      value: nan,
      type: resultT,
      loc,
    });
    const string = (): IrExpr => ({
      kind: "unionWrap",
      unionId: resultT.unionId,
      tag: stringTag,
      value: concat,
      type: resultT,
      loc,
    });
    const undefinedTest = (operand: IrExpr): IrExpr => ({
      kind: "unionIsTag",
      unionId: operand.type.kind === "union" ? operand.type.unionId : "",
      tag: operand.type.kind === "union" ? lowerer.armTag(operand.type.unionId, UNDEFINED_T) : -1,
      negated: false,
      value: operand,
      type: BOOL,
      loc,
    });
    let result: IrExpr;
    if (leftOptional && rightOptional) {
      const rightMissing = undefinedTest(stableRight);
      const bothMissing: IrExpr = {
        kind: "ternary",
        cond: rightMissing,
        then: number(),
        else_: string(),
        type: resultT,
        loc,
      };
      result = {
        kind: "ternary",
        cond: undefinedTest(stableLeft),
        then: bothMissing,
        else_: string(),
        type: resultT,
        loc,
      };
    } else if (leftOptional) {
      result = {
        kind: "ternary",
        cond: undefinedTest(stableLeft),
        then: number(),
        else_: string(),
        type: resultT,
        loc,
      };
    } else {
      result = {
        kind: "ternary",
        cond: undefinedTest(stableRight),
        then: number(),
        else_: string(),
        type: resultT,
        loc,
      };
    }
    return prefix.length === 0
      ? result
      : { kind: "seqExpr", stmts: prefix, result, type: resultT, loc };
  };

  switch (op) {
    case ts.SyntaxKind.PlusToken:
      if (bothNum)
        return {
          kind: "bin",
          op: "+",
          left: arithmeticLeft,
          right: arithmeticRight,
          type: F64,
          loc,
        };
      if (left.type.kind === "string" || right.type.kind === "string") {
        // A Date on the left converts after the right operand is
        // evaluated, which can run its setters.
        if (left.type.kind === "date" && !isSafeToRepeat(right)) {
          const date = lowerer.declareHiddenLocal("%plus", left.type);
          const other = lowerer.declareHiddenLocal("%plus", right.type);
          return {
            kind: "seqExpr",
            stmts: [
              { kind: "varDecl", localId: date.id, init: left, loc },
              { kind: "varDecl", localId: other.id, init: right, loc },
            ],
            result: {
              kind: "strConcat",
              left: concatOperand(lowerer, varRef(date.id, left.type, loc), expr.left),
              right: concatOperand(lowerer, varRef(other.id, right.type, loc), expr.right),
              type: STRING,
              loc,
            },
            type: STRING,
            loc,
          };
        }
        return {
          kind: "strConcat",
          left: concatOperand(lowerer, left, expr.left),
          right: concatOperand(lowerer, right, expr.right),
          type: STRING,
          loc,
        };
      }
      const optionalStringPlus = lowerOptionalStringPlus();
      if (optionalStringPlus) return optionalStringPlus;
      {
        const primitive = (type: IrType): boolean =>
          type.kind === "f64" ||
          type.kind === "string" ||
          type.kind === "bool" ||
          isUnitType(type) ||
          (type.kind === "union" &&
            (lowerer.unions.get(type.unionId)?.arms.every(primitive) ?? false));
        if (
          (left.type.kind === "union" || right.type.kind === "union") &&
          primitive(left.type) &&
          primitive(right.type)
        ) {
          lowerer.runtimeOptionalArithmeticTypes.set(expr, DYN);
          return {
            kind: "libCall",
            fn: "dyn.add",
            args: [lowerer.coerceToExpected(left, DYN), lowerer.coerceToExpected(right, DYN)],
            type: DYN,
            loc,
          };
        }
      }
      // A JavaScript operand that is neither a string nor a number —
      // `true + null`, `[] + 1`, a record with valueOf — appends or adds
      // only after both operands undergo ToPrimitive at run time, which is
      // the checked-dynamic add. TypeScript sources keep the refusal: their
      // operands are typed, and a non-numeric `+` there is a source error.
      if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
        return lowerJsDynArithmetic(lowerer, expr, left, right);
      }
      operatorUnsupported(lowerer, expr, "+", [left.type, right.type]);
      break;
    case ts.SyntaxKind.MinusToken:
    case ts.SyntaxKind.AsteriskToken:
    case ts.SyntaxKind.SlashToken:
    case ts.SyntaxKind.PercentToken:
    case ts.SyntaxKind.AsteriskAsteriskToken: {
      if (!bothNum && isJsSourceFile(ts.getSourceFileOfNode(expr)))
        return lowerJsDynArithmetic(lowerer, expr, left, right);
      if (!bothNum)
        operatorUnsupported(lowerer, expr, ts.tokenToString(op) ?? "?", [left.type, right.type]);
      const binOp =
        op === ts.SyntaxKind.MinusToken
          ? "-"
          : op === ts.SyntaxKind.AsteriskToken
            ? "*"
            : op === ts.SyntaxKind.SlashToken
              ? "/"
              : op === ts.SyntaxKind.PercentToken
                ? "%"
                : "**";
      return {
        kind: "bin",
        op: binOp,
        left: arithmeticLeft,
        right: arithmeticRight,
        type: F64,
        loc,
      };
    }
    // The bitwise six, JS-exact: operands through ToInt32/ToUint32
    // (NaN/±Infinity → 0, truncate, wrap mod 2^32), the operation in
    // 32-bit space (shift counts masked to 5 bits), the result back to
    // f64 — `>>>` as Uint32, the rest as Int32 (runtime scr_bit_*).
    case ts.SyntaxKind.AmpersandToken:
    case ts.SyntaxKind.BarToken:
    case ts.SyntaxKind.CaretToken:
    case ts.SyntaxKind.LessThanLessThanToken:
    case ts.SyntaxKind.GreaterThanGreaterThanToken:
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken: {
      // Booleans take part as ToNumber converts them, true to 1 and false
      // to 0: JavaScript code writes `isFn(a) ^ isFn(b)` and `flags | ok`.
      // A hoisted JavaScript `var` can also hold undefined, and ToInt32
      // maps ToNumber(undefined) (NaN) and ToNumber(null) to 0.
      const optionalBoolTag = (e: IrExpr): number => {
        if (e.type.kind !== "union") return -1;
        const arms = lowerer.unions.get(e.type.unionId)?.arms ?? [];
        const ok = arms.every(
          (a) => a.kind === "bool" || a.kind === "undefinedT" || a.kind === "nullT",
        );
        return ok ? arms.findIndex((a) => a.kind === "bool") : -1;
      };
      const numeric = (e: IrExpr): boolean =>
        e.type.kind === "f64" || e.type.kind === "bool" || optionalBoolTag(e) >= 0;
      const boolBits = !bothNum && numeric(arithmeticLeft) && numeric(arithmeticRight);
      if (!bothNum && !boolBits && isJsSourceFile(ts.getSourceFileOfNode(expr)))
        return lowerJsDynArithmetic(lowerer, expr, left, right);
      if (!bothNum && !boolBits)
        operatorUnsupported(lowerer, expr, ts.tokenToString(op) ?? "?", [left.type, right.type]);
      const bitPrefix: IrStmt[] = [];
      const oneOrZero = (cond: IrExpr): IrExpr => ({
        kind: "ternary",
        cond,
        then: numLit(1, loc),
        else_: numLit(0, loc),
        type: F64,
        loc,
      });
      // The tag test reads an operand twice: when either side needs it,
      // both sides evaluate once into temporaries, in source order. A left
      // operand that is safe to repeat still takes a temporary when the
      // right one does: the right operand runs first in the prefix, and it
      // can assign what the left operand reads.
      const stash = optionalBoolTag(arithmeticLeft) >= 0 || optionalBoolTag(arithmeticRight) >= 0;
      const rightTemp = stash && !isSafeToRepeat(arithmeticRight);
      const stable = (e: IrExpr, beforeTemp: boolean): IrExpr => {
        if (!stash || (isSafeToRepeat(e) && !beforeTemp)) return e;
        const tmp = lowerer.declareHiddenLocal("%bits", e.type);
        bitPrefix.push({ kind: "varDecl", localId: tmp.id, init: e, loc });
        return varRef(tmp.id, e.type, loc);
      };
      const bitOperand = (operand: IrExpr, beforeTemp: boolean): IrExpr => {
        const e = stable(operand, beforeTemp);
        if (e.type.kind === "bool") return oneOrZero(e);
        const tag = optionalBoolTag(e);
        if (tag < 0 || e.type.kind !== "union") return e;
        const unionId = e.type.unionId;
        return {
          kind: "ternary",
          cond: { kind: "unionIsTag", unionId, tag, negated: false, value: e, type: BOOL, loc },
          then: oneOrZero({ kind: "unionNarrow", unionId, tag, value: e, type: BOOL, loc }),
          else_: numLit(0, loc),
          type: F64,
          loc,
        };
      };
      const bitOp =
        op === ts.SyntaxKind.AmpersandToken
          ? "&"
          : op === ts.SyntaxKind.BarToken
            ? "|"
            : op === ts.SyntaxKind.CaretToken
              ? "^"
              : op === ts.SyntaxKind.LessThanLessThanToken
                ? "<<"
                : op === ts.SyntaxKind.GreaterThanGreaterThanToken
                  ? ">>"
                  : ">>>";
      const bits: IrExpr = {
        kind: "bin",
        op: bitOp,
        left: bitOperand(arithmeticLeft, rightTemp),
        right: bitOperand(arithmeticRight, false),
        type: F64,
        loc,
      };
      return bitPrefix.length === 0
        ? bits
        : { kind: "seqExpr", stmts: bitPrefix, result: bits, type: F64, loc };
    }
    case ts.SyntaxKind.EqualsEqualsEqualsToken:
    case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      return lowerStrictEquality(
        lowerer,
        expr,
        expr.left,
        expr.right,
        left,
        right,
        op === ts.SyntaxKind.ExclamationEqualsEqualsToken,
        loc,
      );
    case ts.SyntaxKind.LessThanToken:
    case ts.SyntaxKind.LessThanEqualsToken:
    case ts.SyntaxKind.GreaterThanToken:
    case ts.SyntaxKind.GreaterThanEqualsToken: {
      const cmpOp =
        op === ts.SyntaxKind.LessThanToken
          ? "<"
          : op === ts.SyntaxKind.LessThanEqualsToken
            ? "<="
            : op === ts.SyntaxKind.GreaterThanToken
              ? ">"
              : ">=";
      if (bothNum)
        return {
          kind: "bin",
          op: cmpOp,
          left: arithmeticLeft,
          right: arithmeticRight,
          type: BOOL,
          loc,
        };
      if (bothStr) return { kind: "strCmp", op: cmpOp, left, right, type: BOOL, loc };
      // Dates compare by time value, the number hint of ToPrimitive. Both
      // operands evaluate before either converts, so a right operand that
      // mutates the left Date (`a < (a.setTime(t), b)`) is seen: with such
      // a right operand, both Dates bind first and their times read after.
      if (left.type.kind === "date" && right.type.kind === "date") {
        // The number hint reads valueOf, which the program may have replaced
        // with an own property this typed path cannot see.
        refuseShadowedImplicitReader(lowerer, expr, left.type, "valueOf", "comparison");
        const time = (d: IrExpr): IrExpr => ({
          kind: "libCall",
          fn: "date.getTime",
          args: [d],
          type: F64,
          loc,
        });
        if (isSafeToRepeat(right))
          return { kind: "bin", op: cmpOp, left: time(left), right: time(right), type: BOOL, loc };
        const leftDate = lowerer.declareHiddenLocal("%date", left.type);
        const rightDate = lowerer.declareHiddenLocal("%date", right.type);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: leftDate.id, init: left, loc },
            { kind: "varDecl", localId: rightDate.id, init: right, loc },
          ],
          result: {
            kind: "bin",
            op: cmpOp,
            left: time(varRef(leftDate.id, left.type, loc)),
            right: time(varRef(rightDate.id, right.type, loc)),
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        };
      }
      if (lowerer.dynConvertible(left.type) && lowerer.dynConvertible(right.type)) {
        // `string | undefined` against a string compares statically.
        const optionalStrings = lowerOptionalStringCompare(lowerer, left, right, cmpOp, loc);
        if (optionalStrings !== null) return optionalStrings;
        return {
          kind: "libCall",
          fn: "dyn.compare",
          args: [
            lowerer.coerceToExpected(left, DYN),
            lowerer.coerceToExpected(right, DYN),
            { kind: "strLit", value: cmpOp, type: STRING, loc },
          ],
          type: BOOL,
          loc,
        };
      }
      lowerer.unsupported("SC1043", expr);
      break;
    }
    default:
      break;
  }
  lowerer.unsupported(
    "SC1090",
    expr,
    `operator '${ts.tokenToString(op) ?? ts.syntaxKindName(op)}'`,
  );
}

/** `left === right` (`!==` when negated) over lowered operands: JS strict
 * equality for every pair of static kinds the program can compare.
 * `node` anchors diagnostics, and `leftNode`/`rightNode` the coercions. */
export function lowerStrictEquality(
  lowerer: Lowerer,
  node: ts.Node,
  leftNode: ts.Node,
  rightNode: ts.Node,
  left: IrExpr,
  right: IrExpr,
  negated: boolean,
  loc: SrcLoc,
): IrExpr {
  // JavaScript: a checked-dynamic name the checker's flow analysis narrowed
  // (`let c; ... (c = s[i]) === " "`) is compared unchecked. Strict
  // equality never throws, and the flow type is the checker's inference
  // (an indexed read past the end is undefined whatever it says).
  const flowNarrowed = (n: ts.Node, e: IrExpr): IrExpr | null =>
    ts.isIdentifier(n) &&
    e.kind === "dynCheck" &&
    e.value.type.kind === "dyn" &&
    isJsSourceFile(ts.getSourceFileOfNode(n))
      ? e.value
      : null;
  const scalar = (e: IrExpr): boolean =>
    e.type.kind === "string" || e.type.kind === "f64" || e.type.kind === "bool";
  {
    const l = flowNarrowed(leftNode, left);
    const r = flowNarrowed(rightNode, right);
    if ((l !== null && (scalar(right) || r !== null)) || (r !== null && scalar(left))) {
      const cmp: IrExpr = {
        kind: "dynScalarEq",
        left: l ?? lowerer.coerceInto(leftNode, left, DYN),
        right: r ?? lowerer.coerceInto(rightNode, right, DYN),
        type: BOOL,
        loc,
      };
      return negated ? { kind: "unary", op: "!", operand: cmp, type: BOOL, loc } : cmp;
    }
  }
  const plainBothNum = left.type.kind === "f64" && right.type.kind === "f64";
  const bothStr = left.type.kind === "string" && right.type.kind === "string";
  const indexed = tryLowerIndexedComparison(lowerer, left, right, negated, loc);
  if (indexed) return indexed;
  if (plainBothNum)
    return { kind: "bin", op: negated ? "!==" : "===", left, right, type: BOOL, loc };
  if (bothStr) {
    if (left.kind === "strLit" && right.kind === "strLit")
      return {
        kind: "boolLit",
        value: (left.value === right.value) !== negated,
        type: BOOL,
        loc,
      };
    return { kind: "strEq", negated, left, right, type: BOOL, loc };
  }
  // bool === bool: a plain value compare (the config-drift checks'
  // `desired.lanMode !== actual.lanMode` shape).
  if (left.type.kind === "bool" && right.type.kind === "bool") {
    return { kind: "bin", op: negated ? "!==" : "===", left, right, type: BOOL, loc };
  }
  const unitTest = lowerer.lowerUnitComparison(left, right, negated, loc);
  if (unitTest) return unitTest;
  if (left.type.kind === "union" || right.type.kind === "union") {
    const compared = lowerUnionEquality(lowerer, left, right, negated, false, loc);
    if (compared) return compared;
    const aliasRefusal = (type: IrType): void => {
      if (tagEqualityMayMissAlias(lowerer, type))
        lowerer.unsupported(
          "SC1090",
          node,
          `comparisons of related class values beside structural union members (${NARROW_FIRST})`,
        );
    };

    // JS strict equality of the ARM values, per union tag (a
    // per-union helper): equal tags compare payloads (f64 ==, string
    // bytes, bool ==, ref-arm POINTER identity), different tags are
    // never equal. Two shapes lower: same union on both sides, and
    // union vs plain arm value (`u === "text"` where the checker
    // didn't narrow) — the plain side wraps into the union, which
    // preserves payload identity. Different unions (tsc admits
    // partially-overlapping ones) still need narrowing first.
    const ut = left.type.kind === "union" ? left.type : (right.type as IrType & { kind: "union" });
    const bothUnion = left.type.kind === "union" && right.type.kind === "union";
    const sameUnion = bothUnion && typeEquals(left.type, right.type);
    const plainFunc = left.type.kind === "func" ? left : right.type.kind === "func" ? right : null;
    const unionArms = lowerer.unions.get(ut.unionId)?.arms ?? [];
    const funcArm = unionArms.find((arm) => arm.kind === "func");
    // `listeners()` reports original prefix callbacks, but the
    // checker views an indexed result as function | undefined. For
    // identity comparison, retain the original closure pointer rather
    // than adapting it to the tuple signature.
    if (
      !bothUnion &&
      plainFunc !== null &&
      funcArm?.kind === "func" &&
      unionArms.filter((arm) => arm.kind === "func").length === 1 &&
      unionArms.some(isUnitType)
    ) {
      return {
        kind: "unionFuncEq",
        unionId: ut.unionId,
        tag: lowerer.armTag(ut.unionId, funcArm),
        union: left.type.kind === "union" ? left : right,
        func: plainFunc,
        negated,
        type: BOOL,
        loc,
      };
    }
    // A promise against a union with a promise arm, or two such unions:
    // converting a promise into a union's promise arm of another payload
    // (`chains.get(id) === tail` with a `Map<K, Promise<unknown>>`, or
    // `a.pending === b.pending` after both were set to one promise) builds a
    // new promise, so either side may hold a conversion of the other's
    // promise, and a value narrowed out of the union may be one too.
    // Promises are objects to ===, so compare both sides as untyped values,
    // where a converted promise answers with its origin's identity (the plain
    // promise-vs-promise rule below).
    const holdsPromise = (type: IrType): boolean =>
      type.kind === "promise" ||
      (type.kind === "union" &&
        (lowerer.unions.get(type.unionId)?.arms ?? []).some((arm) => arm.kind === "promise"));
    if (
      holdsPromise(left.type) &&
      holdsPromise(right.type) &&
      lowerer.dynConvertible(left.type) &&
      lowerer.dynConvertible(right.type)
    ) {
      return {
        kind: "dynScalarEq",
        left: lowerer.coerceToExpected(left, DYN),
        right: lowerer.coerceToExpected(right, DYN),
        ...(negated ? { negated: true as const } : {}),
        type: BOOL,
        loc,
      };
    }
    if ((sameUnion || !bothUnion) && lowerer.eqComparableUnion(ut.unionId)) {
      aliasRefusal(ut);
      return {
        kind: "unionEq",
        unionId: ut.unionId,
        negated,
        sameValue: false,
        left: lowerer.coerceInto(leftNode, left, ut),
        right: lowerer.coerceInto(rightNode, right, ut),
        type: BOOL,
        loc,
      };
    }
    if (left.type.kind === "union" && right.type.kind === "union") {
      const leftDef = lowerer.unions.get(left.type.unionId);
      const rightDef = lowerer.unions.get(right.type.unionId);
      if (leftDef && rightDef) {
        const leftValues = leftDef.arms.filter((arm) => !isUnitType(arm));
        const rightValues = rightDef.arms.filter((arm) => !isUnitType(arm));
        // One side's value arms may be a SUBSET of the other's (a
        // `Readable | null` against a `Writable | Readable | null`
        // element read, the way `child.stdio[1] === child.stdout`
        // compares them): both sides convert into the common union and
        // the tag comparison is then the identity test. Two disjoint
        // value-arm sets still fence.
        const covers = (superset: IrType[], subset: IrType[]): boolean =>
          subset.every((arm) => superset.some((candidate) => typeEquals(candidate, arm)));
        const subsetValueArms = covers(leftValues, rightValues) || covers(rightValues, leftValues);
        if (subsetValueArms) {
          const arms = [...leftDef.arms];
          for (const arm of rightDef.arms) {
            if (!arms.some((candidate) => typeEquals(candidate, arm))) arms.push(arm);
          }
          sortArms(arms);
          const common: IrType & { kind: "union" } = {
            kind: "union",
            unionId: lowerer.unions.intern(arms),
          };
          aliasRefusal(common);
          return {
            kind: "unionEq",
            unionId: common.unionId,
            negated,
            sameValue: false,
            left: lowerer.coerceInto(leftNode, left, common),
            right: lowerer.coerceInto(rightNode, right, common),
            type: BOOL,
            loc,
          };
        }
      }
    }
    lowerer.unsupported("SC1090", node, `comparisons of union-typed values (${NARROW_FIRST})`);
  }
  // Arrays, maps, functions, class instances and records compare by
  // reference identity (pointer compare) — JS-exact object equality.
  // Hierarchy-related classes compare after widening the derived side
  // (same pointer either way — prefix layout).
  let idLeft = left;
  let idRight = right;
  if (left.type.kind === "object" && right.type.kind === "object") {
    if (lowerer.isSubclassOf(left.type.className, right.type.className)) {
      idLeft = lowerer.upcastTo(left, right.type.className);
    } else if (lowerer.isSubclassOf(right.type.className, left.type.className)) {
      idRight = lowerer.upcastTo(right, left.type.className);
    }
  }
  // Two function values compare by identity whatever their STATIC
  // signatures (tsc admits the comparison when one side is
  // assignable to the other — a tuple-typed listeners() element
  // against a prefix-declared handler): the pointer answers it.
  if (idLeft.type.kind === "func" && idRight.type.kind === "func") {
    // Two VALUE INSTANCES of one generic declaration are the SAME function
    // object in JavaScript — the erased closure every unpinned value reads
    // and each pinned signature's compiled closure are separate functions
    // here, so the pointer would answer false against Node's true. The
    // operands' declarations decide it, not their compiled instances.
    const leftDecl = genericDeclarationBehindValue(lowerer, leftNode, true);
    if (leftDecl !== null && leftDecl === genericDeclarationBehindValue(lowerer, rightNode, true)) {
      // JavaScript evaluates both operands, left first, before it compares
      // them — and a read of a binding still in its temporal dead zone
      // throws there. The declaration decides the answer, but the reads
      // keep their place, in that order.
      return {
        kind: "seqExpr",
        stmts: [
          { kind: "exprStmt", expr: idLeft, loc },
          { kind: "exprStmt", expr: idRight, loc },
        ],
        result: boolLit(!negated, loc),
        type: BOOL,
        loc,
      };
    }
    // Two pins of ONE generic declaration at different signatures are
    // different compiled closures; the whole-program check refuses the
    // compare (checkGenericIdentityPins).
    notePinnedIdentityComparison(
      lowerer,
      node,
      leftNode,
      rightNode,
      idLeft.kind === "closure" ? idLeft.fnName : undefined,
      idRight.kind === "closure" ? idRight.fnName : undefined,
    );
    return {
      kind: "bin",
      op: negated ? "!==" : "===",
      left: idLeft,
      right: idRight,
      type: BOOL,
      loc,
    };
  }
  // Two CLASS values compare by identity whatever their static
  // classes — one immortal object per class, one pointer compare
  // (the function-identity rule verbatim; `X === D` through a
  // base-typed slot answers exactly JS).
  if (idLeft.type.kind === "classval" && idRight.type.kind === "classval") {
    return {
      kind: "bin",
      op: negated ? "!==" : "===",
      left: idLeft,
      right: idRight,
      type: BOOL,
      loc,
    };
  }
  if (idLeft.type.kind === "moduleNs" && idRight.type.kind === "moduleNs") {
    if (idLeft.kind === "moduleNsRef" && idRight.kind === "moduleNsRef")
      return boolLit(sameNamespace(lowerer, idLeft.moduleId, idRight.moduleId) !== negated, loc);
    return {
      kind: "bin",
      op: negated ? "!==" : "===",
      left: idLeft,
      right: idRight,
      type: BOOL,
      loc,
    };
  }
  if (
    (idLeft.type.kind === "array" ||
      idLeft.type.kind === "map" ||
      idLeft.type.kind === "set" ||
      idLeft.type.kind === "regex" ||
      idLeft.type.kind === "date" ||
      idLeft.type.kind === "url" ||
      idLeft.type.kind === "object" ||
      idLeft.type.kind === "record" ||
      // Symbols ARE identity: `Symbol('a') === Symbol('a')` is false,
      // a symbol equals exactly itself, and Symbol.for's interned
      // values compare equal across call sites — all one pointer
      // compare, JS's spec without approximation.
      idLeft.type.kind === "symbol" ||
      // Typed arrays / Buffers ARE objects to ===: pointer identity
      // (buf === buf.swap16() — the in-place mutators return this).
      idLeft.type.kind === "bytes" ||
      idLeft.type.kind === "promise") &&
    typeEquals(idLeft.type, idRight.type)
  ) {
    return {
      kind: "bin",
      op: negated ? "!==" : "===",
      left: idLeft,
      right: idRight,
      type: BOOL,
      loc,
    };
  }
  // Runtime HANDLES are objects to === too: one handle per socket/
  // request/response, so pointer identity IS JS's object equality
  // (`c.pause() === c` — Node's chaining assertions). */
  if (DYN_HANDLE_KINDS.has(idLeft.type.kind) && typeEquals(idLeft.type, idRight.type)) {
    return {
      kind: "bin",
      op: negated ? "!==" : "===",
      left: idLeft,
      right: idRight,
      type: BOOL,
      loc,
    };
  }
  if (lowerer.dynConvertible(idLeft.type) && lowerer.dynConvertible(idRight.type)) {
    // A generic declaration read through `unknown` compares as the function
    // object it names, which is one object in JavaScript but one closed
    // instance per signature here: the whole-program check refuses it when
    // the program holds the declaration at more than one signature.
    noteDynamicIdentityComparison(lowerer, node, leftNode, rightNode);
    return {
      kind: "dynScalarEq",
      left: lowerer.coerceToExpected(idLeft, DYN),
      right: lowerer.coerceToExpected(idRight, DYN),
      ...(negated ? { negated: true as const } : {}),
      type: BOOL,
      loc,
    };
  }
  return lowerer.unsupported("SC1043", node);
}

function lowerLogicalChain(lowerer: Lowerer, expr: ts.BinaryExpression): IrExpr {
  // Logical chains have a left-nested AST. Keep the native stack bounded
  // while retaining each pair's checker type and lazy operand evaluation.
  const parents: ts.BinaryExpression[] = [];
  let current = expr;
  let result: IrExpr;
  while (true) {
    if (current.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      const fallback = lowerAbsenceAwareOrChain(lowerer, current);
      if (fallback !== null) {
        result = fallback;
        break;
      }
    }
    const left = current.left;
    if (
      ts.isBinaryExpression(left) &&
      (left.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        left.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
      !lowerer.chainRecvByNode.has(left)
    ) {
      parents.push(current);
      current = left;
      continue;
    }
    result = lowerLogicalPair(
      lowerer,
      current,
      current.operatorToken.kind === ts.SyntaxKind.BarBarToken
        ? lowerPresenceOperand(lowerer, left)
        : (lowerAbsenceProbe(lowerer, left) ?? lowerer.lowerExpr(left)),
    );
    break;
  }
  for (let i = parents.length - 1; i >= 0; i--) {
    result = lowerLogicalPair(lowerer, parents[i]!, result);
  }
  return result;
}

function lowerLogicalPair(lowerer: Lowerer, expr: ts.BinaryExpression, left: IrExpr): IrExpr {
  const op = expr.operatorToken.kind;
  const loc = locOf(expr);
  // Preserve short-circuiting during lowering too: an unreachable member
  // on a specialized value must not poison the surrounding JS statement.
  if (left.kind === "boolLit") {
    const takeRight = op === ts.SyntaxKind.AmpersandAmpersandToken ? left.value : !left.value;
    return takeRight ? lowerer.lowerExpr(expr.right) : left;
  }
  // A constant left operand that decides the result (`DEV && check(x)`,
  // constant-conditions.ts): the right operand never runs and does not
  // lower, and the left operand still runs.
  if (
    left.type.kind === "bool" &&
    (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken)
  ) {
    const constant = constantCondition(lowerer, expr.left);
    if (constant !== null && constant !== (op === ts.SyntaxKind.AmpersandAmpersandToken))
      return left;
  }
  if (left.kind === "unitLit" && op === ts.SyntaxKind.AmpersandAmpersandToken) return left;
  if (op === ts.SyntaxKind.BarBarToken && REF_TRUTHY_KINDS.has(left.type.kind)) return left;
  let right =
    (left.type.kind === "dyn" ? dynamicArrayOperand(lowerer, expr.right, expr) : null) ??
    lowerer.lowerExpr(expr.right);
  // `logger || console` over an optional record: console flows into the
  // record the left operand holds (console-records.ts), so the pair stays
  // typed, as the checker's own result type is.
  if (op === ts.SyntaxKind.BarBarToken && isConsoleObjectRead(right)) {
    const record = soleRecordArm(lowerer, left.type);
    if (record) right = lowerer.coerceToExpected(right, record);
  }
  // A LITERAL-unit left operand (a compile-time undefined/null — the
  // capability-probe members: `process.config.variables.node_use_quic ||
  // fallback` reads undefined in a compiled binary): statically falsy,
  // so the operator folds JS-exactly —
  // `unit || X` IS X, `unit && X` IS the unit (X's side effects never
  // run in JS either; the lowered right is simply dropped). Literal
  // units only — computed unit-typed values keep the fences below.
  if (left.kind === "unitLit") {
    return op === ts.SyntaxKind.BarBarToken ? right : left;
  }
  // A computed value that can only be null or undefined (a `null`-typed
  // parameter or binding: every arm of its type is a unit) is as falsy as
  // the literal: `x || y` is y after x is evaluated, `x && y` is x.
  if (holdsOnlyUnits(lowerer, left.type)) {
    return op === ts.SyntaxKind.BarBarToken ? afterEvaluating(left, right, loc) : left;
  }
  // JS objects and symbols are always truthy. In `ref || fallback`
  // the fallback is therefore unreachable and the result is the
  // already-evaluated left value — the browser-fallback idiom used by
  // packages for `process.argv || []` and `process.env || {}`. The
  // operand itself remains in the IR, preserving reads/calls that
  // produce the reference; only the unreachable right lowering drops.
  if (op === ts.SyntaxKind.BarBarToken && REF_TRUTHY_KINDS.has(left.type.kind)) {
    return left;
  }
  if (left.type.kind === "dyn" || right.type.kind === "dyn") {
    // A checked-dynamic operand (`fn.name || '<anonymous>'` —
    // test/common's _mustCallInner): both sides live in the checked-dynamic tree and
    // the deciding test is ToBoolean over the dyn kind
    // (scr_dyn_truthy) — JS value semantics exactly, result dyn. The
    // non-dyn side converts through the usual boundary; a value with
    // no dyn representation keeps the fence.
    const l = lowerer.coerceToExpected(left, DYN);
    const r = lowerer.coerceToExpected(right, DYN);
    if (l.type.kind !== "dyn" || r.type.kind !== "dyn") {
      lowerer.unsupported("SC1100", expr, "logical operators on 'unknown' values");
    }
    return {
      kind: "logical",
      op: op === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
      left: l,
      right: r,
      type: DYN,
      loc,
    };
  }

  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    op === ts.SyntaxKind.AmpersandAmpersandToken &&
    left.type.kind === "union" &&
    lowerer.unions.get(left.type.unionId)?.arms.some((arm) => arm.kind === "bool") &&
    !typeEquals(left.type, right.type) &&
    lowerer.dynConvertible(left.type) &&
    lowerer.dynConvertible(right.type)
  ) {
    return {
      kind: "logical",
      op: "&&",
      left: lowerer.coerceToExpected(left, DYN),
      right: lowerer.coerceToExpected(right, DYN),
      type: DYN,
      loc,
    };
  }
  // The CHECKER's type can settle the pair before a shared representation is
  // chosen. A left operand whose type has only truthy values (`true`, a
  // non-zero or non-empty literal, an object or a function) answers the
  // RIGHT operand of `&&` and the LEFT operand of `||`; one whose type has
  // only falsy values (`false`, `0`, `""`, `null`, `undefined`, and unions
  // of those) the other way round. JS evaluates the left either way, and
  // the answered operand is the one the checker typed the pair as, so the
  // two operand types never need a shared result: a pair like `1 && "x"`
  // used to have no representation at all (SC1042), and a pair whose result
  // union the left could not enter through any arm trapped on the left value
  // (`1 && (c ? "a" : { … })`).
  const leftTsType = lowerer.typeOf(expr.left);
  const leftTruthy = truthyValuesOnly(leftTsType);
  const leftFalsy = falsyValuesOnly(leftTsType);
  if (
    leftTruthy !== leftFalsy &&
    // A literal-only type can be the checker's flow narrowing of a mutable
    // binding (`let ok = false`) or of a member whose declared type is
    // broader (`gate.open`), and a closure the checker did not follow can
    // have written it since that narrowing: the flow type is not the value's
    // type there, and folding on it would drop the operand the value
    // actually selects. Only a value whose own type carries the literal
    // (a `const`, a binding nothing writes, a member declared that narrow)
    // is folded.
    !flowTypeOnlyNarrows(lowerer, expr.left) &&
    // A union-typed left keeps the union lowering below, whose retag and
    // lift paths already carry a decided left; the fold covers the plain
    // operands that had no representation there.
    left.type.kind !== "union" &&
    // A read that can be absent at run time (an unchecked element read, a
    // deferred-init field) is typed present: it can still be `undefined`,
    // and the absent-aware lowering below keeps its fallback reachable.
    !absentDespiteType(lowerer, expr.left)
  ) {
    const and = op === ts.SyntaxKind.AmpersandAmpersandToken;
    const answersLeft = and === leftFalsy;
    const resultType = resultHoldingBuilt(
      lowerer,
      lowerer.mapTypeOf(lowerer.typeOf(expr)),
      right.type,
      op === ts.SyntaxKind.BarBarToken ? left.type : null,
    );
    // Leave every pair the existing lowering already carries to it: a
    // union result that holds both operands is lifted as before, and a
    // same-kind scalar pair needs no fold. The fold is for the shapes that
    // used to refuse (SC1042) or trap: a result that is not a union although
    // the operand kinds differ, and one whose union cannot hold an operand
    // the old lift would store (`1 && (c ? "a" : { … })` — the left has no
    // arm there).
    const holdsBoth =
      resultType !== null &&
      conversionKeepsValue(lowerer, left.type, resultType) &&
      conversionKeepsValue(lowerer, right.type, resultType);
    const plainScalarPair =
      left.type.kind === right.type.kind &&
      (left.type.kind === "f64" || left.type.kind === "string" || left.type.kind === "bool");
    const uncovered =
      resultType === null || (resultType.kind === "union" ? !holdsBoth : !plainScalarPair);
    // `0 && x` and `"" && x` answer the left; `1 || x` and `"x" || x` do
    // too. The other pairs answer the right operand, after the left runs
    // for its effects. The shapes match the always-truthy reference branch
    // below. A result the answered operand cannot enter is left to the old
    // lowering, which names the conversion it cannot do.
    if (uncovered && answersLeft) {
      const answerType = resultType ?? left.type;
      if (resultType === null || conversionKeepsValue(lowerer, left.type, resultType))
        return lowerer.coerceInto(expr.left, left, answerType);
    }
    if (uncovered && !answersLeft) {
      const answerType = resultType ?? right.type;
      if (
        answerType.kind !== "void" &&
        (resultType === null || conversionKeepsValue(lowerer, right.type, answerType))
      ) {
        const value = lowerer.coerceInto(expr.right, right, answerType);
        return {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: left, loc }],
          result: value,
          type: answerType,
          loc,
        };
      }
    }
  }
  if (left.type.kind === "union" || right.type.kind === "union") {
    // Test the deciding operand in its own representation. The result
    // contains only the values that can survive short-circuit evaluation.
    let target = lowerer.mapTypeOf(lowerer.typeOf(expr));
    let orStop: { value: IrExpr; from: IrType } | null = null;
    // Index reads can be absent without noUncheckedIndexedAccess. Their
    // explicit nullish fallback still runs, even if the checker discarded it.
    if (target !== null) {
      const returned = [
        right.type,
        ...(op === ts.SyntaxKind.AmpersandAmpersandToken ? [left.type] : []),
      ];
      for (const type of returned) {
        const arms =
          type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
        for (const arm of arms) {
          if (arm.kind === "undefinedT" && !isUnitType(target))
            target = lowerer.runtimeOptionalType(target);
          if (arm.kind === "nullT")
            target = withUnitArm(target, arm.kind, lowerer.unions) ?? target;
        }
      }
    }
    target = resultHoldingBuilt(
      lowerer,
      target,
      right.type,
      op === ts.SyntaxKind.BarBarToken ? left.type : null,
    );
    // `a && b` whose left can be a read the checker narrowed to `null` or
    // `undefined` and the lowering restored (restoredAndResult): the pair's
    // checker type says nothing about `b`.
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const restored = restoredAndResult(lowerer, expr, left.type, right.type, target);
      if (restored !== null) target = restored;
    }
    // `rows[at] || spare` over elements that are never falsy by their type:
    // the checker types the expression as the left alone, as it does for
    // `??`, and the read can be absent at run time all the same. The result
    // is the type that holds both sides (droppedDefaultJoin). Where only a
    // copy could bring the left side there, the result stays the left's
    // type and a default that only a copy brings into it stops the program
    // by name where the left side is absent (absentDefaultStop).
    if (
      op === ts.SyntaxKind.BarBarToken &&
      target !== null &&
      left.type.kind === "union" &&
      absentDespiteType(lowerer, expr.left)
    ) {
      const arms = lowerer.unions.get(left.type.unionId)?.arms ?? [];
      const rest = arms.filter((arm) => !isUnitType(arm));
      const rightType = lowerer.mapTypeOf(lowerer.typeOf(expr.right));
      if (rest.length === 1 && arms.some(isUnitType) && rightType && typeEquals(target, rest[0]!)) {
        const joined = droppedDefaultJoin(lowerer, expr, rest[0]!, rightType, left.type);
        if (joined !== null && conversionKeepsValue(lowerer, rest[0]!, joined)) {
          target = joined;
          if (target.kind === "func") lowerer.nullishFuncResults.add(expr);
        } else {
          orStop = absentDefaultStop(lowerer, expr, rest[0]!, rightType, loc);
        }
      }
    }
    // A broad-JSDoc npm-static body can leave the CHECKER result `any`
    // even after declaration-backed specialization has recovered both
    // operands (`helpOption && args.find(...)` in commander). When the
    // left consists only of always-truthy references and falsy units,
    // the static result is exactly the right operand plus those units.
    if (
      op === ts.SyntaxKind.AmpersandAmpersandToken &&
      target === null &&
      lowerer.implicitParamTypes !== null &&
      npmStaticPackageOfPath(ts.getSourceFileOfNode(expr).fileName) !== null &&
      (lowerer.typeOf(expr).flags & ts.TypeFlags.Any) !== 0 &&
      left.type.kind === "union"
    ) {
      const leftArms = lowerer.unions.get(left.type.unionId)?.arms;
      const rightArms =
        right.type.kind === "union" ? lowerer.unions.get(right.type.unionId)?.arms : [right.type];
      const rightIsStatic =
        rightArms?.every(
          (arm) => arm.kind !== "dyn" && arm.kind !== "caught" && arm.kind !== "void",
        ) ?? false;
      if (
        leftArms &&
        rightArms &&
        rightIsStatic &&
        leftArms.some(isUnitType) &&
        leftArms.every((arm) => isUnitType(arm) || REF_TRUTHY_KINDS.has(arm.kind))
      ) {
        const byKey = new Map<string, IrType>();
        for (const arm of [...rightArms, ...leftArms.filter(isUnitType)]) {
          byKey.set(typeKey(arm), arm);
        }
        const arms = sortArms([...byKey.values()]);
        if (arms.length > 1) {
          const source =
            right.type.kind === "union" ? lowerer.unions.get(right.type.unionId) : undefined;
          target = {
            kind: "union",
            unionId: source ? lowerer.unions.transform(source, arms) : lowerer.unions.intern(arms),
          };
        }
      }
    }
    // `&&` over an always-truthy plain left operand (an array, object or
    // function value) whose result union has no arm for it: every JS
    // object is truthy, so `list && list[0]` evaluates the left for its
    // effects and answers the right. Coercing the left into that union
    // would trap at run time where Node answers the right operand.
    if (
      op === ts.SyntaxKind.AmpersandAmpersandToken &&
      target?.kind === "union" &&
      REF_TRUTHY_KINDS.has(left.type.kind) &&
      lowerer.armTag(target.unionId, left.type) < 0
    ) {
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: left, loc }],
        result: lowerer.coerceInto(expr.right, right, target),
        type: target,
        loc,
      };
    }
    if (target?.kind === "union") {
      // `&&` whose left does NOT fit the result union: the checker
      // built that result by DROPPING left arms which are always
      // truthy (`Option | undefined && string | undefined` answers
      // `string | undefined`, not `Option | string | undefined`).
      // Evaluate the left once, test it in its own union, and retag it
      // only on the falsy path. Any stranded reference arms are
      // unreachable there because every JS object is truthy.
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken &&
        left.type.kind === "union" &&
        !typeEquals(left.type, target)
      ) {
        const def = lowerer.unions.get(left.type.unionId);
        const trappable = new Set<number>();
        def?.arms.forEach((arm, tag) => {
          if (lowerer.armTag(target.unionId, arm) < 0 && REF_TRUTHY_KINDS.has(arm.kind)) {
            trappable.add(tag);
          }
        });
        // The reference-arm plan first, unchanged: every program that
        // lowered before keeps byte-identical IR. Only where that plan has
        // no route at all do the checker-proven truthy arms get trapped as
        // well — a widened literal (`const ttl: "1h" | undefined`) maps to
        // a plain `string` arm, and no value of that type survives `&&` as
        // itself, so it is exactly as unreachable on the falsy path as a
        // reference arm. That case used to be the union-conversion refusal
        // this replaces.
        let retag =
          trappable.size === 0
            ? null
            : lowerer.unionRetagHelper(left.type.unionId, target.unionId, loc, trappable);
        if (retag === null && !canBeNonUnitFalsy(lowerer.typeOf(expr.left))) {
          const widened = new Set(trappable);
          def?.arms.forEach((arm, tag) => {
            if (lowerer.armTag(target.unionId, arm) < 0 && !isUnitType(arm)) widened.add(tag);
          });
          if (widened.size > trappable.size)
            retag = lowerer.unionRetagHelper(left.type.unionId, target.unionId, loc, widened);
        }
        if (retag) {
          lowerer.requireTruthyUnion(left.type.unionId, expr);
          const stmts: IrStmt[] = [];
          let stable: IrExpr = left;
          if (!isSafeToRepeat(left)) {
            const local = lowerer.declareHiddenLocal("%and", left.type);
            stmts.push({ kind: "varDecl", localId: local.id, init: left, loc });
            stable = varRef(local.id, left.type, loc);
          }
          const result: IrExpr = {
            kind: "ternary",
            cond: lowerer.ensureBool(stable, expr.left),
            then: lowerer.coerceInto(expr.right, right, target),
            else_: { kind: "call", callee: retag, args: [stable], type: target, loc },
            type: target,
            loc,
          };
          return stmts.length === 0
            ? result
            : { kind: "seqExpr", stmts, result, type: target, loc };
        }
      }
      // `||` whose left does NOT fit the result union: the checker built
      // that result by DROPPING the left's falsy arms (`process.env.X ||
      // null` is `string | null`, `|| 3000` is `string | number` — the
      // `undefined` is gone from both), so coercing the left eagerly, as
      // the shared shape below does, retags an arm the test is about to
      // rule out and throws where Node yields the default. Single-eval
      // instead: test the left in its OWN union and retag only on the
      // truthy side, where the dropped arms are unreachable.
      if (
        op === ts.SyntaxKind.BarBarToken &&
        left.type.kind === "union" &&
        !typeEquals(left.type, target)
      ) {
        const retag = lowerer.unionRetagHelper(left.type.unionId, target.unionId, loc);
        if (retag) {
          lowerer.requireTruthyUnion(left.type.unionId, expr);
          return {
            kind: "orDefault",
            left,
            right: lowerer.coerceInto(expr.right, right, target),
            retag,
            type: target,
            loc,
          };
        }
      }
      lowerer.requireTruthyUnion(target.unionId, expr);
      return {
        kind: "logical",
        op: op === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
        left: lowerer.coerceInto(expr.left, left, target),
        right: lowerer.coerceInto(expr.right, right, target),
        type: target,
        loc,
      };
    }
    // `u || d` NARROWED by the default: the checker types the result
    // as u's single non-unit arm (`marker() || "default"`) — evaluate
    // u once, truthy extracts the arm, falsy takes d lazily (the
    // orDefault node, nullish's truthiness sibling). An UNMAPPABLE
    // checker result takes the same rule (`options.runner ||
    // defaultRunner` — tsc's union of two structurally-compatible
    // function types has no representation, while the left's one
    // non-unit arm is the only representable answer): the default
    // must coerce into the arm or fence on its own.
    if (op === ts.SyntaxKind.BarBarToken && left.type.kind === "union") {
      const def = lowerer.unions.get(left.type.unionId);
      const rest = def ? def.arms.filter((a) => !isUnitType(a)) : [];
      // A value defaulted to one whose type holds it (`grade || remark`, a
      // function whose default returns a wider type; an instance defaulted
      // to one of its base class): the rule of `??` (lowerNullishPair, THE
      // RULE). The result is the checker's type, the left value enters it
      // as the value it is on the truthy side (a function through its
      // adapter, that function to `===`), and the default converts into it
      // too.
      const taken = rest.length === 1 ? rest[0]! : null;
      if (
        taken !== null &&
        target !== null &&
        (taken.kind === "func" || taken.kind === "object") &&
        target.kind === taken.kind &&
        !typeEquals(target, taken) &&
        conversionKeepsValue(lowerer, taken, target)
      ) {
        const helper = lowerer.narrowedArmHelper(left.type.unionId, taken, loc);
        if (helper) {
          lowerer.requireTruthyUnion(left.type.unionId, expr);
          const stmts: IrStmt[] = [];
          let stable: IrExpr = left;
          if (!isSafeToRepeat(left)) {
            const local = lowerer.declareHiddenLocal("%or", left.type);
            stmts.push({ kind: "varDecl", localId: local.id, init: left, loc });
            stable = varRef(local.id, left.type, loc);
          }
          const result: IrExpr = {
            kind: "ternary",
            cond: lowerer.ensureBool(stable, expr.left),
            then: lowerer.withDeclaredCallList(() =>
              lowerer.coerceToExpected(
                { kind: "call", callee: helper, args: [stable], type: taken, loc },
                target,
              ),
            ),
            else_: lowerer.coerceInto(expr.right, right, target),
            type: target,
            loc,
          };
          return stmts.length === 0
            ? result
            : { kind: "seqExpr", stmts, result, type: target, loc };
        }
      }
      // The default adapts into the left's function type only when that
      // type holds its results (resultStrands).
      const funcArmDefault =
        rest[0]?.kind === "func" &&
        (target === null || target.kind === "func") &&
        !(right.type.kind === "func" && resultStrands(lowerer, right.type.ret, rest[0].ret));
      if (
        rest.length === 1 &&
        ((target !== null && typeEquals(target, rest[0]!)) || funcArmDefault)
      ) {
        lowerer.requireTruthyUnion(left.type.unionId, expr);
        if (orStop !== null && target !== null && typeEquals(target, rest[0]!)) {
          lowerer.absentDefaultStops.set(expr, { from: orStop.from, to: rest[0]!, loc });
          return { kind: "orDefault", left, right: orStop.value, type: rest[0]!, loc };
        }
        const dflt = lowerer.lowerExprExpecting(expr.right, rest[0]!);
        return { kind: "orDefault", left, right: dflt, type: rest[0]!, loc };
      }
    }
    // JavaScript defaults can join differently inferred object layouts.
    // When both operands have native checked representations, preserve
    // the deciding value and short-circuit evaluation in that domain.
    if (
      isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
      lowerer.dynConvertible(left.type) &&
      lowerer.dynConvertible(right.type)
    ) {
      return {
        kind: "logical",
        op: op === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
        left: lowerer.coerceInto(expr.left, left, DYN),
        right: lowerer.coerceInto(expr.right, right, DYN),
        type: DYN,
        loc,
      };
    }
    // `u || d` whose checker result is one of u's own arms while u keeps
    // arms flow narrowing ruled out (`typeof o === "string" ? ... : o ||
    // {}` leaves the string arm in the stored union). Test u in its own
    // union and extract the result arm through the checked narrowing: a
    // value of a ruled-out arm traps rather than masquerading as the
    // result type.
    if (op === ts.SyntaxKind.BarBarToken && left.type.kind === "union") {
      const def = lowerer.unions.get(left.type.unionId);
      if (
        target !== null &&
        def !== undefined &&
        def.arms.some(isUnitType) &&
        lowerer.armTag(left.type.unionId, target) >= 0
      ) {
        const helper = lowerer.narrowedArmHelper(left.type.unionId, target, loc);
        if (helper) {
          lowerer.requireTruthyUnion(left.type.unionId, expr);
          const stmts: IrStmt[] = [];
          let stable: IrExpr = left;
          if (!isSafeToRepeat(left)) {
            const local = lowerer.declareHiddenLocal("%or", left.type);
            stmts.push({ kind: "varDecl", localId: local.id, init: left, loc });
            stable = varRef(local.id, left.type, loc);
          }
          const result: IrExpr = {
            kind: "ternary",
            cond: lowerer.ensureBool(stable, expr.left),
            then: { kind: "call", callee: helper, args: [stable], type: target, loc },
            else_: lowerer.lowerExprExpecting(expr.right, target),
            type: target,
            loc,
          };
          return stmts.length === 0
            ? result
            : { kind: "seqExpr", stmts, result, type: target, loc };
        }
      }
    }
    lowerer.unsupported(
      "SC1090",
      expr,
      `logical operators on union-typed values outside conditions (${NARROW_FIRST})`,
    );
  }
  const kind = left.type.kind;
  if (kind !== right.type.kind || (kind !== "f64" && kind !== "string" && kind !== "bool")) {
    // Mixed PLAIN operands (`value || null`, `flag || undefined`,
    // `s || 0`): JS value semantics still compile when the checker
    // types the RESULT as one union both operands coerce into — the
    // same lift the union-operand path above takes, arriving here
    // with two plain arm values instead.
    const target = resultHoldingBuilt(
      lowerer,
      lowerer.mapTypeOf(lowerer.typeOf(expr)),
      right.type,
      op === ts.SyntaxKind.BarBarToken ? left.type : null,
    );
    // An always-truthy left operand (a record, object, array or function
    // value: every JS object is truthy): `o && x` evaluates `o` for its
    // effects and answers `x`; `o || x` answers `o` and never evaluates
    // `x`. supports-color's `stream && stream.isTTY` is the shape. Ahead
    // of the union lift below exactly where that lift would store the
    // object in a result union with no arm for it; a union holding the
    // operand keeps the lift.
    if (
      REF_TRUTHY_KINDS.has(kind) &&
      (target?.kind !== "union" ||
        (op === ts.SyntaxKind.AmpersandAmpersandToken &&
          lowerer.armTag(target.unionId, left.type) < 0))
    ) {
      const and = op === ts.SyntaxKind.AmpersandAmpersandToken;
      const answer = and ? right : left;
      const answerT = target ?? answer.type;
      if (answerT.kind !== "void") {
        const value = lowerer.coerceInto(and ? expr.right : expr.left, answer, answerT);
        if (!and) return value;
        return {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: left, loc }],
          result: value,
          type: answerT,
          loc,
        };
      }
    }
    if (target?.kind === "union") {
      lowerer.requireTruthyUnion(target.unionId, expr);
      return {
        kind: "logical",
        op: op === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
        left: lowerer.coerceInto(expr.left, left, target),
        right: lowerer.coerceInto(expr.right, right, target),
        type: target,
        loc,
      };
    }
    // A JavaScript default that tsc types `any` (`e.title || null` in an
    // instance of a function with untyped parameters, where `e.title` is a
    // string): the checked domain, as for union operands above.
    if (
      target === null &&
      isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
      lowerer.dynConvertible(left.type) &&
      lowerer.dynConvertible(right.type)
    ) {
      return {
        kind: "logical",
        op: op === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
        left: lowerer.coerceInto(expr.left, left, DYN),
        right: lowerer.coerceInto(expr.right, right, DYN),
        type: DYN,
        loc,
      };
    }
    lowerer.unsupported("SC1042", expr);
  }
  return {
    kind: "logical",
    op: op === ts.SyntaxKind.AmpersandAmpersandToken ? "&&" : "||",
    left,
    right,
    type: left.type,
    loc,
  };
}

/** The result type of `a && b` or `a || b` whose right operand the lowering
 * built at a wider type than the checker gave the pair. A fresh object or
 * array literal builds at its contextual type (object-literals.ts:
 * `{ a: null }` answered as `{ a: string | null } | null` builds as that
 * record), while the checker types the pair by the literal's own type
 * (`{ a: null } | null`). That type cannot hold the value as built, and
 * converting it there stopped the program with the stranded-value TypeError
 * where Node answers the object. No assertion is involved, so nothing was
 * asserted falsely: the result holds the operand as built. The arms that
 * only the operand's own type put into the checker's result (the same kind
 * of value, widening into the built type) give way to the built type.
 *
 * The operand can itself be a pair that answers such a literal
 * (`a && (b && { … })`): its type is then a union, and the rule holds for
 * each record or array arm of it.
 *
 * `survivor` is the left operand's type where its object values can be the
 * pair's answer (`||`, `??`): an arm one of them enters the result through
 * (its own type, or the arm it widens into when the result has no arm of
 * its type) stays, and where every arm of the operand's own stays, the
 * built type joins them in a result that is a union. A result that already
 * holds the operand, or that the operand widens into, is unchanged; so is a
 * result with no arm of the operand's own (the coercion's trap or refusal
 * is then the answer, as before), and a result that is one type a left
 * value enters through (the default builds at that type, as before). */
function resultHoldingBuilt(
  lowerer: Lowerer,
  result: IrType | null,
  built: IrType,
  survivor: IrType | null,
): IrType | null {
  if (result === null) return result;
  const armsOf = (type: IrType): readonly IrType[] =>
    type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? []) : [type];
  const builtArms = armsOf(built).filter((arm) => arm.kind === "record" || arm.kind === "array");
  if (builtArms.length === 0) return result;
  const reaches = (from: IrType, to: IrType): boolean =>
    from.kind === to.kind && (typeEquals(from, to) || lowerer.widthLiftPlan(from, to) !== null);
  const kept = survivor === null ? [] : armsOf(survivor);
  let arms = armsOf(result);
  let changed = false;
  for (const value of builtArms) {
    const held = arms;
    if (held.some((arm) => reaches(value, arm))) continue;
    const enters = (left: IrType, arm: IrType): boolean =>
      typeEquals(left, arm) ||
      (left.kind === arm.kind &&
        !held.some((other) => typeEquals(other, left)) &&
        lowerer.widthLiftPlan(left, arm) !== null);
    const own = held.filter(
      (arm) =>
        arm.kind === value.kind &&
        !builtArms.some((other) => typeEquals(other, arm)) &&
        lowerer.widthLiftPlan(arm, value) !== null,
    );
    if (own.length === 0) continue;
    const leaving = own.filter((arm) => !kept.some((left) => enters(left, arm)));
    if (leaving.length === 0 && result.kind !== "union") continue;
    arms = [...held.filter((arm) => !leaving.includes(arm)), value];
    changed = true;
  }
  if (!changed) return result;
  if (arms.length === 1) return arms[0]!;
  return { kind: "union", unionId: lowerer.unions.intern(sortArms([...arms])) };
}

/** Whether `node` is a pair of `&&`, `||` or `??`. */
function isShortCircuitPair(node: ts.Expression): node is ts.BinaryExpression {
  if (!ts.isBinaryExpression(node)) return false;
  const op = node.operatorToken.kind;
  return (
    op === ts.SyntaxKind.AmpersandAmpersandToken ||
    op === ts.SyntaxKind.BarBarToken ||
    op === ts.SyntaxKind.QuestionQuestionToken
  );
}

/** Whether `node` can answer a fresh object or array literal whose
 * contextual type is not the literal's own type, the case in which the
 * literal builds wider than the checker types it (resultHoldingBuilt): that
 * literal itself or, behind parentheses, a pair of `&&`, `||` or `??` whose
 * right operand answers one. */
function answersWiderLiteral(lowerer: Lowerer, node: ts.Expression): boolean {
  let operand = node;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  if (isShortCircuitPair(operand)) return answersWiderLiteral(lowerer, operand.right);
  if (!ts.isObjectLiteralExpression(operand) && !ts.isArrayLiteralExpression(operand)) return false;
  const contextual = lowerer.checker.getContextualType(operand);
  const context = contextual ? lowerer.mapTypeOf(contextual) : null;
  const own = lowerer.mapTypeOf(lowerer.typeOf(operand));
  if (context === null || own === null) return false;
  return context.kind === "union"
    ? lowerer.armTag(context.unionId, own) < 0
    : !typeEquals(context, own);
}

/** The default of `a ?? b` (behind parentheses) when it can be wider than
 * the pair's checker type `result` (answersWiderLiteral): a fresh object
 * literal, or a pair that answers a wider literal. Null for every other
 * default, which lowers as it did. That includes the literals the result
 * itself directs (lowerExprExpecting), which are never wider than it: an
 * array literal builds as the result's array arm, and an object literal
 * builds as the arm its discriminant selects. */
function widerBuiltDefault(
  lowerer: Lowerer,
  node: ts.Expression,
  result: IrType & { kind: "union" },
): ts.Expression | null {
  let operand = node;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  if (!isShortCircuitPair(operand)) {
    if (!ts.isObjectLiteralExpression(operand)) return null;
    if (lowerer.unions.get(result.unionId)?.discriminant) return null;
  }
  return answersWiderLiteral(lowerer, operand) ? operand : null;
}

/** The type of `a && b` where `a` can evaluate to a read the checker
 * narrowed to nothing but `null` or `undefined` and whose stored value the
 * lowering reads instead (NarrowingStability.restoredNothingRead: a `let`
 * that only a closure assigns, a member a callback sets). The checker typed
 * the pair as that nothing, so `b` has no part in its type although `b` is
 * what the pair answers once the binding holds a value. The pair then holds
 * what its operands leave: the left's values that can be falsy, and the
 * right's. Null when the checker's type (`target`) already takes every
 * value of the right operand, which leaves every pair that lowered before
 * as it was, and when an operand has no value to hold. */
function restoredAndResult(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  left: IrType,
  right: IrType,
  target: IrType | null,
): IrType | null {
  const armsOf = (type: IrType): readonly IrType[] | null =>
    type.kind === "union" ? (lowerer.unions.get(type.unionId)?.arms ?? null) : [type];
  const kept = armsOf(left);
  const answered = armsOf(right);
  if (kept === null || answered === null) return null;
  if ([...kept, ...answered].some((arm) => arm.kind === "void" || arm.kind === "dyn")) return null;
  const held = target === null ? [] : (armsOf(target) ?? []);
  if (answered.every((arm) => held.some((other) => typeEquals(other, arm)))) return null;
  if (lowerer.narrowing.restoredNothingRead(expr.left) === null) return null;
  const byKey = new Map<string, IrType>();
  for (const arm of kept) if (!REF_TRUTHY_KINDS.has(arm.kind)) byKey.set(typeKey(arm), arm);
  for (const arm of answered) byKey.set(typeKey(arm), arm);
  const arms = sortArms([...byKey.values()]);
  return arms.length === 1 ? arms[0]! : { kind: "union", unionId: lowerer.unions.intern(arms) };
}

/** Whether the checker leaves any non-unit value of `type` that can be
 * falsy. `null`/`undefined`/`void` answer false (they are the falsy values
 * the result union keeps as arms), objects and functions answer false (JS
 * references are always truthy), and the empty string / 0 / 0n / false
 * literal types answer true. Anything whose static answer is not obvious —
 * a widened `string`, `number` or `boolean`, an enum, `any`, a type
 * parameter — answers true, so the caller keeps its refusal. */
function canBeNonUnitFalsy(type: ts.Type): boolean {
  if (type.isUnionType()) return ts.constituentTypes(type).some(canBeNonUnitFalsy);
  const flags = type.flags;
  if (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never))
    return false;
  if (flags & ts.TypeFlags.BooleanLiteral) return (type as ts.BooleanLiteralType).value === false;
  if (flags & ts.TypeFlags.StringLiteral) return (type as ts.StringLiteralType).value === "";
  if (flags & ts.TypeFlags.NumberLiteral) return (type as ts.NumberLiteralType).value === 0;
  if (flags & ts.TypeFlags.BigIntLiteral) return (type as ts.BigIntLiteralType).value === BigInt(0);
  if (flags & ts.TypeFlags.Object) return false;
  return true;
}

/** Whether the checker's literal-only type for `node` is only a flow
 * narrowing rather than a value the source fixes at compile time. The fold
 * answers one operand statically, so the operand must be a literal here: see
 * literalValueAt. A spread uses the same proof for its guard: a narrowed
 * `false` there does not decide at compile time what the run time flag does. */
export function flowTypeOnlyNarrows(lowerer: Lowerer, node: ts.Expression): boolean {
  // The fold is sound only on a value that IS a compile-time literal at this
  // point: a literal expression, or a const (or a binding nothing in its file
  // writes) whose initializer chain reaches one. A literal-only checker type
  // can also be a flow narrowing of a mutable binding, which a callback, an
  // `any`-typed write or an await can have changed before the value was
  // copied — at any depth of const copies — so any value that flows through
  // one is not literal and the pair keeps the ordinary lowering (SC1042 when
  // no operand representation fits).
  return !literalValueAt(lowerer, node, new Set(), lowerer.currentLiteralValueMemo());
}

/** The checker symbols the literal-value proof has walked, across every pair
 * and lowering pass since the last read. The proof's work is proportional to
 * the program when one memo serves the pass (literalValueAt); a regression
 * test reads this count for chains of different lengths instead of timing
 * them. */
let literalValueProofSymbols = 0;

/** The proof symbols walked since the last read. */
export function takeLiteralValueProofSymbols(): number {
  const count = literalValueProofSymbols;
  literalValueProofSymbols = 0;
  return count;
}

/** While a test watches (watchLiteralValueProofContexts), the binding context
 * that proved each memo entry, so the test can see whether a memo handed one
 * instantiation of a generic body another instantiation's answer. Null in an
 * ordinary build: the record would hold a symbol per entry for the whole
 * pass. The context is the identity of the type mapper's memo for it
 * (Lowerer.currentTypeMemo), which is one object per binding context. */
let watchedLiteralValueProofContexts: Map<ts.Symbol, object> | null = null;

/** The proof answers a memo handed to a binding context other than the one
 * that proved them, since the last read. */
let crossContextLiteralValueReads = 0;

/** Start watching the binding context each literal-value answer is proved
 * in. The proof reads the active type-parameter bindings, so a memo must
 * never answer for a context other than the one it proved in
 * (Lowerer.currentLiteralValueMemo); a regression test reads
 * takeCrossContextLiteralValueReads for that. */
export function watchLiteralValueProofContexts(): void {
  watchedLiteralValueProofContexts = new Map();
  crossContextLiteralValueReads = 0;
}

/** The answers a memo handed to another binding context than the one that
 * proved them since the last read, and stop watching. */
export function takeCrossContextLiteralValueReads(): number {
  const count = crossContextLiteralValueReads;
  watchedLiteralValueProofContexts = null;
  crossContextLiteralValueReads = 0;
  return count;
}

/** A literal expression whose runtime value the source fixes here. */
function isLiteralAtSource(expr: ts.Expression): boolean {
  return (
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword ||
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isNumericLiteral(expr) ||
    ts.isBigIntLiteral(expr)
  );
}

/** Whether `node`'s runtime value is fixed at compile time. Type-only
 * wrappers and a comma's left operand do not change the value; `!` of a
 * literal is still literal. An identifier proves itself only through its
 * initializer, and only a const or a binding its file never writes may be
 * trusted to hold that initializer; a parameter or import has no such
 * initializer, and a call, an await or any other expression is not a
 * literal. `memo` keeps each declaration's answer for the rest of the
 * binding context (Lowerer.currentLiteralValueMemo: the proof reads the
 * active type-parameter bindings, so an answer proved inside one
 * instantiation of a generic body is no other instantiation's answer), and
 * `seen` is the DFS path being walked, so an initializer chain is proved
 * once however many pairs read it. */
function literalValueAt(
  lowerer: Lowerer,
  node: ts.Expression,
  seen: Set<ts.Symbol>,
  memo: Map<ts.Symbol, boolean>,
): boolean {
  let expr = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(expr) ||
      ts.isNonNullExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isTypeAssertion(expr) ||
      ts.isSatisfiesExpression(expr)
    ) {
      expr = expr.expression;
      continue;
    }
    // A comma expression's value is its RIGHT operand; its left runs for
    // effects only.
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.CommaToken) {
      expr = expr.right;
      continue;
    }
    break;
  }
  if (isLiteralAtSource(expr)) return true;
  // `undefined`, `NaN` and `Infinity` are non-writable globals: their value
  // is a literal of the language, and a local shadow resolves to its own
  // symbol (isStdlibGlobal answers false there).
  if (
    ts.isIdentifier(expr) &&
    (lowerer.isStdlibGlobal(expr, "undefined") ||
      lowerer.isStdlibGlobal(expr, "NaN") ||
      lowerer.isStdlibGlobal(expr, "Infinity"))
  )
    return true;
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken)
    return literalValueAt(lowerer, expr.operand, seen, memo);
  // A value the source produces HERE as a reference (a call's result, `new`,
  // an object/array/function literal) is always truthy and cannot have been
  // narrowed earlier; its contents may change, its truthiness cannot.
  if (producesReferenceValue(lowerer, expr)) return true;
  // A nested logical pair whose operands are both literal-valued (or fresh
  // references) answers one of them, so its own value is literal too: the
  // chain `(alwaysTrue && one && text) || "unused"` is fixed at the use.
  // The operands are siblings, not ancestors: the walk removes every symbol
  // it adds before it returns, so both share the one active set instead of
  // copying the ancestry at every pair.
  if (
    ts.isBinaryExpression(expr) &&
    (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expr.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
  )
    return (
      literalValueAt(lowerer, expr.left, seen, memo) &&
      literalValueAt(lowerer, expr.right, seen, memo)
    );
  if (!ts.isIdentifier(expr)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(expr);
  const declaration = symbol?.valueDeclaration;
  if (symbol === undefined || declaration === undefined) return false;
  // A const referenced more than once (a chain where each step uses the
  // previous one twice) must not expand again per reference: one answer per
  // declaration, kept for the rest of the binding context, keeps the
  // analysis linear in the program's size. The `seen` set is the in-progress
  // DFS path, added on entry and removed in `finally`, so a cycle answers
  // false instead of recursing and a sibling operand sees the ancestry its
  // parent had.
  const cached = memo.get(symbol);
  if (cached !== undefined) {
    // A watcher (watchLiteralValueProofContexts) compares the context the
    // answer was proved in with the one asking for it.
    const proved = watchedLiteralValueProofContexts?.get(symbol);
    if (proved !== undefined && proved !== lowerer.currentTypeMemo())
      crossContextLiteralValueReads++;
    return cached;
  }
  literalValueProofSymbols++;
  if (seen.has(symbol)) return false;
  seen.add(symbol);
  try {
    let result: boolean;
    // A parameter's value comes from the caller and an import's from another
    // module: neither has a literal initializer here.
    if (!ts.isVariableDeclaration(declaration)) result = false;
    else {
      const list = declaration.parent;
      const isConst = ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const) !== 0;
      // A binding the file writes can hold another value by the time the copy
      // runs, whatever its initializer says.
      if (!isConst && !bindingNeverReassigned(lowerer.bindingScope(), symbol, declaration))
        result = false;
      else if (declaration.initializer === undefined) result = false;
      else
        result =
          literalValueAt(lowerer, declaration.initializer, seen, memo) ||
          producesReferenceValue(lowerer, declaration.initializer);
    }
    memo.set(symbol, result);
    if (watchedLiteralValueProofContexts !== null)
      watchedLiteralValueProofContexts.set(symbol, lowerer.currentTypeMemo());
    return result;
  } finally {
    seen.delete(symbol);
  }
}

/** Whether `expr` produces a reference value (object, array, function, map,
 * set, promise, generator, bytes or record) at the point it runs: a call, a
 * `new`, or a fresh object/array/function/class literal. Such a value is
 * truthy whatever its contents do afterwards, and it is not a flow narrowing
 * of a mutable binding. */
function producesReferenceValue(lowerer: Lowerer, expr: ts.Expression): boolean {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (
    !(
      ts.isCallExpression(e) ||
      ts.isNewExpression(e) ||
      ts.isObjectLiteralExpression(e) ||
      ts.isArrayLiteralExpression(e) ||
      ts.isFunctionExpression(e) ||
      ts.isArrowFunction(e) ||
      ts.isClassExpression(e)
    )
  )
    return false;
  const type = lowerer.mapTypeOf(lowerer.typeOf(e));
  if (type === null) return false;
  switch (type.kind) {
    case "object":
    case "array":
    case "func":
    case "classval":
    case "record":
    case "map":
    case "set":
    case "promise":
    case "generator":
    case "bytes":
      return true;
    default:
      return false;
  }
}

/** Whether EVERY value the checker gives `type` is truthy: `true`, a
 * non-empty string or non-zero number/bigint literal, an object, a symbol.
 * A union answers true when all its arms do; `never` has no value at all and
 * answers false here and for `falsyValuesOnly`, so a `never` operand never
 * satisfies the exactly-one test the caller makes. */
function truthyValuesOnly(type: ts.Type): boolean {
  if (type.isUnionType()) return ts.constituentTypes(type).every(truthyValuesOnly);
  const flags = type.flags;
  if (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return false;
  if (flags & ts.TypeFlags.BooleanLiteral) return (type as ts.BooleanLiteralType).value === true;
  if (flags & ts.TypeFlags.StringLiteral) return (type as ts.StringLiteralType).value !== "";
  if (flags & ts.TypeFlags.NumberLiteral) return (type as ts.NumberLiteralType).value !== 0;
  if (flags & ts.TypeFlags.BigIntLiteral) return (type as ts.BigIntLiteralType).value !== BigInt(0);
  return (flags & (ts.TypeFlags.Object | ts.TypeFlags.ESSymbolLike)) !== 0;
}

/** Whether EVERY value the checker gives `type` is falsy: the unit types,
 * `false`, the empty string and the zero literals. A union answers true when
 * all its arms do. */
function falsyValuesOnly(type: ts.Type): boolean {
  if (type.isUnionType()) return ts.constituentTypes(type).every(falsyValuesOnly);
  const flags = type.flags;
  if (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) return true;
  if (flags & ts.TypeFlags.BooleanLiteral) return (type as ts.BooleanLiteralType).value === false;
  if (flags & ts.TypeFlags.StringLiteral) return (type as ts.StringLiteralType).value === "";
  if (flags & ts.TypeFlags.NumberLiteral) return (type as ts.NumberLiteralType).value === 0;
  if (flags & ts.TypeFlags.BigIntLiteral) return (type as ts.BigIntLiteralType).value === BigInt(0);
  return false;
}

function lowerAbsenceAwareOrChain(lowerer: Lowerer, expr: ts.BinaryExpression): IrExpr | null {
  const nodes: ts.Expression[] = [];
  const pending: ts.Expression[] = [expr];
  while (pending.length !== 0) {
    const node = pending.pop()!;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      pending.push(node.right, node.left);
    } else {
      nodes.push(node);
    }
  }
  if (nodes.length < 3) return null;
  const lowered = nodes.map((node) => lowerAbsenceProbe(lowerer, node) ?? lowerer.lowerExpr(node));
  if (
    !lowered.some(
      (value) =>
        value.type.kind === "union" && lowerer.armTag(value.type.unionId, UNDEFINED_T) >= 0,
    )
  ) {
    return null;
  }
  let result = lowered[lowered.length - 1]!;
  for (let i = lowered.length - 2; i >= 0; i--) {
    const left = lowered[i]!;
    const loc = locOf(nodes[i]!);
    if (left.type.kind === "union") {
      const def = lowerer.unions.get(left.type.unionId);
      const nonUnit = def?.arms.filter((arm) => !isUnitType(arm)) ?? [];
      if (nonUnit.length !== 1 || !typeEquals(nonUnit[0]!, result.type)) return null;
      lowerer.requireTruthyUnion(left.type.unionId, expr);
      result = { kind: "orDefault", left, right: result, type: result.type, loc };
      continue;
    }
    if (!typeEquals(left.type, result.type)) return null;
    result = { kind: "logical", op: "||", left, right: result, type: result.type, loc };
  }
  return result;
}

/** `typeof WebAssembly === "object"` and `typeof WebAssembly.<member> ===
 * "function"`: the operand needs no value, so the test folds as bare typeof
 * does (builtins/webassembly.ts) before any dyn-typed operand lowers. */
function lowerWebAssemblyTypeofTest(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  for (const [a, b] of operandPairs(expr)) {
    if (!ts.isTypeOfExpression(a) || !ts.isStringLiteral(b)) continue;
    const folded = lowerWebAssemblyTypeof(lowerer, a.expression);
    if (folded?.kind !== "strLit") continue;
    return { kind: "boolLit", value: (folded.value === b.text) !== negated, type: BOOL, loc };
  }
  return null;
}

/** `typeof v === "lit"` / `typeof v !== "lit"` where v is UNION-typed: the
 * arms whose static typeof answer equals the literal form a tag set, and
 * the test is a runtime tag test — one `unionIsTag` for a single matching
 * arm (the operand embeds once, so even effectful operands compose), a
 * short-circuit chain for several (pure reads only — the operand rides
 * every test, exactly the `== null` composition rule). When every arm
 * answers the same way the comparison is statically decided and folds to
 * a bool literal — dropping only a side-effect-free read, the same
 * trust-the-checker bet as lowerUnitComparison. tsc's control-flow
 * narrowing then types the branches, and reads bridge through
 * maybeNarrow's unionNarrow as usual. Null when neither side is a typeof
 * over a union-typed operand or the literal side isn't a literal (the
 * bare-typeof value form then composes with strEq for pure operands). */
function lowerUnionTypeofTest(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  for (const [a, b] of operandPairs(expr)) {
    if (!ts.isTypeOfExpression(a)) continue;
    const stored = runtimeOptionalStorageOperand(lowerer, a.expression);
    if (stored === null && lowerer.mapTypeOf(lowerer.typeOf(a.expression))?.kind !== "union")
      continue;
    if (!ts.isStringLiteral(b)) continue; // bare-typeof + strEq handles pure operands
    const value = stored ?? lowerer.lowerExpr(a.expression);
    if (value.type.kind !== "union") continue; // defensive: an already-narrowed use
    const unionId = value.type.unionId;
    const def = lowerer.unions.get(unionId);
    const answers = def?.arms.map(typeofAnswerOf(lowerer));
    if (!def || !answers || !answers.every((s): s is string => s !== null)) continue;
    const tags = answers.flatMap((s, i) => (s === b.text ? [i] : []));
    if (tags.length === 0 || tags.length === def.arms.length) {
      const folded: IrExpr = {
        kind: "boolLit",
        value: (tags.length !== 0) !== negated,
        type: BOOL,
        loc,
      };
      if (isSafeToRepeat(value)) return folded;
      // The answer needs no part of the operand, but JavaScript still
      // evaluates it: a getter runs, a call runs, a throwing read throws
      // before the comparison answers. Read it once for that effect, then
      // answer the constant — the same order Node runs.
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: value, loc }],
        result: folded,
        type: BOOL,
        loc,
      };
    }
    const isTag = (tag: number): IrExpr => ({
      kind: "unionIsTag",
      unionId,
      tag,
      negated,
      value,
      type: BOOL,
      loc,
    });
    if (tags.length === 1) return isTag(tags[0]!);
    if (!isSafeToRepeat(value)) {
      lowerer.unsupported(
        "SC1090",
        expr,
        "'typeof' tests matching several union arms over operands that aren't plain reads (bind the value to a const first)",
      );
    }
    // Tag-in-set as a short-circuit chain (De Morgan for `!==`).
    let acc = isTag(tags[0]!);
    for (const t of tags.slice(1)) {
      acc = {
        kind: "logical",
        op: negated ? "&&" : "||",
        left: acc,
        right: isTag(t),
        type: BOOL,
        loc,
      };
    }
    return acc;
  }
  return null;
}

/** The DOM classes whose instances answer `.constructor` with the runtime's
 * interned constructor value: the value the global name reads, so identity
 * against the class is exact. */
const DOM_CONSTRUCTOR_CLASSES: ReadonlySet<string> = new Set([
  "Event",
  "CustomEvent",
  "EventTarget",
  "AbortController",
  "DOMException",
  "MessageChannel",
]);

/** The class name of `x.constructor` where `x` is typed by a DOM class the
 * program never extends (so the static class is the instance's own class)
 * and the receiver is not an array or a program class. Null otherwise. */
function domInstanceConstructorClass(
  lowerer: Lowerer,
  node: ts.Expression,
): { className: string; receiver: ts.Expression } | null {
  const access = withoutParentheses(node);
  if (!ts.isPropertyAccessExpression(access) || access.questionDotToken) return null;
  if (access.name.text !== "constructor") return null;
  const receiverType = lowerer.typeOf(access.expression);
  const symbol = receiverType.getSymbol();
  // Only the STANDARD LIBRARY's own class: an application class that happens
  // to be named Event (or CustomEvent, ...) has a different symbol, and its
  // `.constructor` read is a real comparison whose receiver may validate and
  // throw (security review 741).
  if (symbol === undefined || !lowerer.isStdlibSymbol(symbol)) return null;
  const mapped = lowerer.mapTypeOf(receiverType);
  if (mapped?.kind !== "object" || !DOM_CONSTRUCTOR_CLASSES.has(mapped.className)) return null;
  const info = lowerer.classes.get(mapped.className);
  if (info !== undefined && (info.subclasses?.length ?? 0) > 0) return null;
  return { className: mapped.className, receiver: access.expression };
}

/** The DOM class name `node` reads as the standard library's global class
 * value. */
function domGlobalClassName(lowerer: Lowerer, node: ts.Expression): string | null {
  const value = withoutParentheses(node);
  const canonical = stdlibGlobalNameOf(lowerer, value);
  if (canonical === null || !DOM_CONSTRUCTOR_CLASSES.has(canonical)) return null;
  const symbol = lowerer.typeOf(value).getSymbol();
  if (symbol === undefined || !lowerer.isStdlibSymbol(symbol)) return null;
  return canonical;
}
