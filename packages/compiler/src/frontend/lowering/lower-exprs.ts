import {
  lowerCjsExportsObjectCall,
  lowerCjsExportsObjectRead,
} from "./cjs-exports-object-value.js";
import {
  lowerCjsPartialCycleMemberCall,
  lowerCjsPartialCycleMemberRead,
} from "./cjs-exports-object.js";
import type { DiagnosticCode } from "../../diagnostics/codes.js";
import {
  arrayClassMemberOwner,
  arrayOfClassInstance,
  arrayRootOf,
} from "./builtins/array-classes.js";
import { keyedHelperName } from "./stable-names.js";
import {
  isNewTarget,
  lowerNewTarget,
  lowerNewTargetComparison,
  lowerNewTargetName,
} from "./new-target.js";
import { lowerWebAssemblyValue, refuseWebAssemblyUse } from "./builtins/webassembly.js";
import { islandFunctionView, lowerIslandExpr } from "./lower-node-island.js";
import { lowerOwnKeyQuestion } from "./own-key-lists.js";
import { lowerAwaitedUniformPromiseAll, promiseAllValueUnread } from "./builtins/promises.js";
import { dynUndefinedExpr, nodeThrowExpr, numLit, strLit, varRef } from "../../ir/build.js";
import { InternalCompilerError } from "../../errors.js";
/* Expression lowering: the expression dispatch (lowerExpr), literals
 * (array/object/regex/template), operators (binary incl. compound targets,
 * unary, instanceof, caught-typeof tests), union narrowing and unit
 * comparisons, nullish coalescing and optional chains, conditions and
 * ToBoolean/ToString coercion helpers, and field/element reads and writes
 * (FieldTarget). */
import * as ts from "../ts7/adapter.js";
import { withoutParentheses, withoutParenthesesAsSatisfiesNonNull } from "../outer-expressions.js";
import { checkedPrivateReceiver, localPrivateBrandClass } from "./private-brands.js";
import { staticCondition } from "./static-typeof.js";
import { noteBuiltinMemberWrite } from "./builtin-member-writes.js";
import { constituentTypes } from "../ts7/checker.js";
import { lowerDeferredCallbackCall } from "./expressions/library-callbacks.js";
import { PoisonError } from "./lowerer.js";
import type { Lowerer } from "./lowerer.js";
import {
  CONSTRUCTOR_FUNCTION_PREFIX,
  holdsConstructorFunction,
  namedConstructorBox,
} from "./held-constructors.js";
import { recordMayKeepSource } from "./record-sources.js";
import { recordStringCall } from "./record-links.js";
import { nullProtoRecordShape } from "./null-prototype.js";
import {
  lowerMaybePromiseAwait,
  maybePromiseUnionOf,
  promiseArmedUnionOf,
} from "./maybe-promise.js";
import { checkedClassUnionAssertion } from "./class-assertions.js";
import {
  BIGINT_T,
  BOOL,
  CAUGHT,
  DYN,
  F64,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrLocal,
  type IrRecordShape,
  type IrStmt,
  type IrType,
  NULL_T,
  REF_TRUTHY_KINDS,
  REGEX,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  arrayOf,
  funcOf,
  isUnitType,
  keyedRecordFields,
  primitiveConstructorType,
  typeEquals,
  sortArms,
} from "../../ir/ir.js";
import {
  cjsExportAssignmentOf,
  cjsExportDiscardReason,
  cjsExportTargetLiteral,
  isCjsJsFile,
  isJsSourceFile,
  locOf,
  orderedImportsOf,
} from "../program.js";
import {
  cjsExportChangesAfterInit,
  cjsNamespaceTargetOf,
  cjsRuntimeOptionalExportStorage,
} from "./cjs-inline-require.js";
import { npmStaticLexerVisibleNames } from "../npm-static.js";
import {
  ARRAY_CALLBACK_METHODS,
  type CompoundOp,
  NARROW_FIRST,
  UNSUPPORTED_EXPR,
  sideEffectFreeOptionValue,
  stdlibGlobalNameOf,
} from "./surfaces.js";
import { UNSUPPORTED } from "../../diagnostics/diagnostic.js";
import { isCompilerCrash, noteCrashSite } from "../../diagnostics/crash-site.js";
import { lowerHelperReturnCall } from "./containers/iterator-helpers.js";
import {
  lowerSafeIndexRead,
  tryLowerIndexTruthiness,
  tryLowerNumericIndexRead,
} from "./array-values.js";
import { cjsNamespaceImportDep, nsMemberIdentOf } from "./lower-namespaces.js";
import { bindingNeverReassigned } from "./binding-analysis.js";
import { implicitMonoFile } from "./generic-functions.js";
import {
  lowerAwaitedVoidTruthinessCall,
  lowerPrimitiveUnionNumber,
  lowerTaggedTemplate,
} from "./lower-calls.js";
import { unitOnlyUnion } from "../type-mapper.js";
import { lowerYield } from "./lower-generators.js";
import { unionWideningTags } from "../../ir/analysis.js";
import { isSafeToDiscard, isSafeToRepeat } from "./expressions/evaluation-safety.js";
import { everyExprChild } from "../../ir/traverse.js";
import { importMetaValue } from "./import-meta.js";
import { declareContextLocal } from "./function-context.js";
import { mayResolveThroughThen } from "./promise-resolution.js";
import { hasOptionalChainGuard, isOptionalChainTail } from "./expressions/optional-chains.js";
import { classToStringConversion, classUnionToString } from "./class-to-primitive.js";
import { lowerCjsTopLevelThis, lowerRequireCacheElement } from "./lower-node-module.js";
import {
  coerceStringSearchValue,
  defaultAfterUndefined,
  lowerStaticallyUndefinedArgument,
} from "./optional-arguments.js";
import { classSymbolKeyOf } from "./symbol-fields.js";
import { lowerTypeofExpr } from "./expressions/typeof.js";
import { lowerIdentifierExpr } from "./expressions/identifiers.js";
import { lowerFieldCompoundValue, lowerIncDec } from "./expressions/updates.js";
import {
  lowerTernary,
  noteStrandedInstanceRead,
  staleReadMessage,
} from "./expressions/narrowing.js";
import { checkedArmExtraction } from "./coercions/unions.js";
import {
  cjsExportTableAccessorOf,
  classFieldTarget,
  lowerPropertyAccessExpr,
  lowerUnionKeyedRead,
} from "./expressions/property-access.js";
import { lowerNullishPair } from "./expressions/binary.js";
import { lowerElementCompoundParts, recordKeyLiteralText } from "./expressions/element-access.js";
import { heldEnvValueType } from "./builtins/environment.js";
import { OBJECT_PROTOTYPE_MEMBERS } from "../shape-inference/domain.js";
export {
  DEFERRED_READ_MESSAGE,
  abstractPropertyDeclOf,
  builtinFunctionValue,
  builtinGlobalValue,
  fieldGetExpr,
  fieldTarget,
  isMatchSliceType,
  lowerFieldRead,
  lowerGroupsProjection,
  lowerIntrinsicProperty,
  lowerUnionProperty,
  matchResultNamedGroupsOf,
  primitiveConstructorOr,
} from "./expressions/property-access.js";
export {
  lowerAsExpression,
  lowerTernary,
  maybeNarrow,
  runtimeOptionalGuardIds,
  runtimeOptionalTrueIds,
  v8CalleeText,
  withRuntimeOptionalNarrowed,
} from "./expressions/narrowing.js";
export {
  ensureString,
  lowerBinary,
  lowerCompoundValueToTarget,
  lowerElementCompound,
  lowerNativeFunctionAssignment,
  lowerStrictEquality,
  lowerUnitComparison,
} from "./expressions/binary.js";
export {
  jsHoldsDynObject,
  jsHoldsMixedClassConstructors,
  lowerArrayLiteral,
} from "./expressions/array-literals.js";
export {
  lowerElementAccess,
  lowerElementWrite,
  lowerEnvironmentKey,
  lowerRecordKeyRead,
} from "./expressions/element-access.js";
export {
  fieldSetStmt,
  lowerIncDec,
  lowerIncDecTarget,
  lowerPrefixUnary,
} from "./expressions/updates.js";
import { lowerDeleteExpression } from "./primitive-throws.js";
import {
  awaitDynThenable,
  awaitTypedThenable,
  programMayDefineThenables,
  thenableParts,
} from "./thenables.js";
import { awaitsChildThenable } from "./handle-properties.js";
export { lowerInstanceOf } from "./expressions/relational.js";

/** An assignable `obj.field` target — a class field, a record field, or a
 * class ACCESSOR property (reads become getter calls, writes setter calls;
 * fieldType is the property's one type). */
export type FieldTarget =
  | { container: "dynamic"; obj: IrExpr; field: string; fieldType: IrType }
  | { container: "errorStackLimit"; obj: IrExpr; field: "stackTraceLimit"; fieldType: IrType }
  | {
      container: "errorPrepareStackTrace";
      obj: IrExpr;
      field: "prepareStackTrace";
      fieldType: IrType;
    }
  | { container: "errorCause"; obj: IrExpr; field: "cause"; fieldType: IrType }
  | { container: "class"; obj: IrExpr; className: string; field: string; fieldType: IrType }
  | { container: "record"; obj: IrExpr; shapeId: string; field: string; fieldType: IrType }
  // An UNDECLARED key of an index-signature shape in dot spelling
  // (`r.openai` on `Record<string, T>`): the same overflow read/write path
  // as the bracket form — fieldType is the index signature's VALUE type
  // (the write-slot type; reads arm it with undefined under
  // noUncheckedIndexedAccess in fieldGetExpr).
  | { container: "recordOvf"; obj: IrExpr; shapeId: string; field: string; fieldType: IrType }
  // A computed key of a record in a read-modify-write (`r[k] += v`,
  // `r[k]++`, `r[k] ??= v`; keyed-field-targets.ts): `keys` lists the
  // declared fields a literal-union key can name, which share fieldType;
  // null keys mean a string key into a pure index-signature record, whose
  // entries fieldType types. `key` is null when the one literal is static.
  | {
      container: "recordKeyed";
      obj: IrExpr;
      shapeId: string;
      field: string;
      keys: readonly string[] | null;
      key: IrExpr | null;
      fieldType: IrType;
      missNaN?: true;
    }
  | { container: "accessor"; obj: IrExpr; className: string; field: string; fieldType: IrType }
  // A STATIC accessor named through its own class (`C.x`, or `this.x` in a
  // static member; staticAccessorFieldTarget): reads call the getter and
  // writes the setter with that class as the receiver — fieldType is the
  // setter's parameter type, the type an in-place update stores. `obj` is a
  // placeholder for the target-saving paths (there is no receiver value).
  | {
      container: "staticAccessor";
      obj: IrExpr;
      className: string;
      field: string;
      fieldType: IrType;
    }
  // A class member of a UNION receiver (`A | B` where every arm declares the
  // member as a field or an accessor): the write dispatches on the union's
  // tag and each arm's own field or setter takes the value, as Node's
  // [[Set]] walks the receiver it has. `fieldType` is the one type the arms
  // agree on; `arms` carries each arm's narrowed type for the dispatch.
  | {
      container: "unionMember";
      obj: IrExpr;
      unionId: string;
      field: string;
      fieldType: IrType;
      arms: readonly { tag: number; type: IrType & { kind: "object" } }[];
    }
  // A RECORD accessor property (an object-literal `get x()`/`set x(v)` —
  // the shape carries %get:/%set: closure slots): reads call the getter
  // closure, writes the setter; fieldType is the property's one value type
  // (getter return = setter param — divergent pairs never map). The slot
  // types ride along so the dispatch needs no shape re-lookup.
  | {
      container: "recordAccessor";
      obj: IrExpr;
      shapeId: string;
      field: string;
      fieldType: IrType;
      getType?: IrType & { kind: "func" };
      setType?: IrType & { kind: "func" };
    };

/** A template piece's RAW text (String.raw's contract: escapes stay
 * characters). 7's client AST ships no rawText at runtime (the typing
 * declares it; the serialized node data omits it), so the raw span comes
 * off the SOURCE: between the piece's delimiters — backticks for the
 * no-substitution form, `\`...${` / `}...${` / `}...\`` for head/middle/
 * tail. 5.9.3's rawText, when a build ever supplies it, wins unchanged. */
export function templateRawTextOf(
  node: ts.NoSubstitutionTemplateLiteral | ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail,
): string {
  const own = (node as { rawText?: string }).rawText;
  if (own !== undefined) return own;
  const sf = ts.getSourceFileOfNode(node);
  const start = ts.tokenStartOfNode(node);
  const end = node.end;
  const tailTrim =
    node.kind === ts.SyntaxKind.TemplateHead || node.kind === ts.SyntaxKind.TemplateMiddle ? 2 : 1;
  return sf.text.slice(start + 1, end - tailTrim);
}

/** Expression lowering recurses once per operand nesting level (plus the
 * recursive locOf/API walks riding each level), so a pathologically deep
 * expression — a ~3000-term left-nested binary chain (the
 * binderBinaryExpressionStress corpus pair) — overflows the JS stack as an
 * ICE. Real programs sit orders of magnitude below this floor; past it, the
 * honest answer is a named fence, not a crash. The threshold leaves ample
 * stack headroom for the fence itself: rendering the diagnostic walks the
 * node's PARENT chain (the remote layer's recursive getSourceFile), which
 * costs roughly one frame per nesting level on top of the lowering's own. */
const LOWER_EXPR_MAX_DEPTH = 200;
let lowerExprDepth = 0;

/** Lowering an expression probes its operands (tryLowerExpression) to pick
 * a form, and a probe lowers the operand in full, so an operand can be
 * lowered once per form its parent tries and a chain of calls multiplies
 * that at every link: a chain of array methods taking arrow functions costs
 * three times as much per link, which is 3 million lowerings (over a
 * minute) at 12 links and the heap limit at 14. A refused probe is not
 * repeated (Lowerer.refusedProbes); the rest are bounded here. One
 * outermost statement (or expression, where no statement is being
 * lowered) gets this many lowerings of its parts, or
 * LOWER_EXPR_ATTEMPTS_PER_NODE for each of its nodes when that is more (a
 * module wrapped in one call is one statement); past that the answer is a
 * named fence rather than a build that does not end. */
let lowerExprAttemptsFloor = 5_000_000;
const LOWER_EXPR_ATTEMPTS_PER_NODE = 2_000;

/** Sets the attempt floor and returns the one it replaced: a test reaches
 * the fence without the minutes the shipped floor stands for. */
export function setLowerExprAttemptsFloor(floor: number): number {
  const previous = lowerExprAttemptsFloor;
  lowerExprAttemptsFloor = floor;
  return previous;
}

let loweringBudgetDepth = 0;
let loweringBudgetRoot: ts.Node | null = null;
let lowerExprAttempts = 0;
let lowerExprAttemptLimit = lowerExprAttemptsFloor;
let lowerExprAttemptLimitSized = false;
let lowerExprAttemptsSpent = false;

/** Enters a statement or an expression. The outermost one owns the attempt
 * budget; answers whether this is it. Pair with closeLoweringBudget. */
export function openLoweringBudget(node: ts.Node): boolean {
  if (loweringBudgetDepth++ > 0) return false;
  loweringBudgetRoot = node;
  lowerExprAttempts = 0;
  lowerExprAttemptLimit = lowerExprAttemptsFloor;
  lowerExprAttemptLimitSized = false;
  lowerExprAttemptsSpent = false;
  return true;
}

export function closeLoweringBudget(): void {
  if (--loweringBudgetDepth === 0 && lowerExprAttempts > lowerExprAttemptsPeak)
    lowerExprAttemptsPeak = lowerExprAttempts;
}

let lowerExprAttemptsPeak = 0;

/** The most lowerings one outermost statement has taken since the last
 * call, which starts the count again. A count, not a time: the chain
 * scaling test compares it across chain lengths to hold lowering linear. */
export function takeLowerExprAttemptsPeak(): number {
  const peak = lowerExprAttemptsPeak;
  lowerExprAttemptsPeak = 0;
  return peak;
}

/** Refuses the budget's owner when its lowering returned after the budget
 * was spent: a form that could finish from operands it had already probed
 * is not the form the full search would have picked. */
export function refuseSpentLowering(lowerer: Lowerer): void {
  if (!lowerExprAttemptsSpent) return;
  lowerer.unsupported(
    "SC1090",
    loweringBudgetRoot!,
    `statements that take more than ${lowerExprAttemptLimit} lowering attempts (each call in a chain is lowered once for every form its caller tries)`,
    "assign parts of the chain to variables",
  );
}

/** The attempt count passed its limit: size the limit to the budget's owner
 * the first time, and fence once it is truly exceeded. From then on every
 * lowering inside the owner is refused. */
function lowerExprAttemptsExceeded(lowerer: Lowerer): void {
  if (!lowerExprAttemptLimitSized) {
    lowerExprAttemptLimitSized = true;
    let nodes = 0;
    ts.walkPreorder(loweringBudgetRoot!, () => {
      nodes++;
    });
    lowerExprAttemptLimit = Math.max(lowerExprAttemptsFloor, nodes * LOWER_EXPR_ATTEMPTS_PER_NODE);
    if (lowerExprAttempts <= lowerExprAttemptLimit) return;
  }
  lowerExprAttemptsSpent = true;
  refuseSpentLowering(lowerer);
}

/** Node's ReferenceError for a member read whose receiver is a require
 * binding that has not returned yet. The binding is alias plumbing with no
 * storage, and a module-member read resolves the member without reading the
 * binding, so the check is emitted before the read instead: module.tdzCheck
 * throws while the binding is in its TDZ. */
function requireReceiverDoneCheck(
  lowerer: Lowerer,
  receiver: ts.Expression,
  loc: SrcLoc,
): { check: IrStmt; id: ts.Identifier; flag: IrGlobal } | null {
  if (lowerer.requireTdzDone.size === 0) return null;
  const id = withoutParenthesesAsSatisfiesNonNull(receiver);
  if (!ts.isIdentifier(id)) return null;
  const flag = lowerer.requireTdzDone.get(id);
  if (flag === undefined) return null;
  return {
    id,
    flag,
    check: {
      kind: "exprStmt",
      expr: {
        kind: "intrinsic",
        name: "module.tdzCheck",
        args: [
          { kind: "varRef", localId: flag.id, type: BOOL, loc },
          { kind: "strLit", value: id.text, type: STRING, loc },
        ],
        type: VOID,
        loc,
      },
      loc,
    },
  };
}

export function lowerExpr(lowerer: Lowerer, expr: ts.Expression): IrExpr {
  if (lowerExprDepth >= LOWER_EXPR_MAX_DEPTH) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `expressions nested deeper than ${LOWER_EXPR_MAX_DEPTH} levels`,
    );
  }
  // A probe of this operand was refused while an enclosing expression or
  // statement was being lowered, and it is asked for again inside a probe
  // with nothing around it changed: the refusal stands. Without this, a
  // call chain whose innermost link cannot be lowered is lowered twice at
  // every link (once to probe the receiver, once to use it), which doubles
  // the work per link.
  if (lowerer.diagSink !== null && lowerer.refusedProbes.size > 0) {
    const refusal = lowerer.standingRefusal(expr);
    if (refusal !== null) {
      for (const diagnostic of refusal.diagnostics) lowerer.diagSink.push(diagnostic);
      throw new PoisonError();
    }
  }
  const outermost = openLoweringBudget(expr);
  const frame = lowerer.openRefusedProbeFrame();
  const operands = lowerer.openOperandFrame();
  lowerExprDepth++;
  try {
    if (!outermost && ++lowerExprAttempts > lowerExprAttemptLimit)
      lowerExprAttemptsExceeded(lowerer);
    // An own-key question about a record held under its type is answered
    // from the type (own-key-lists.ts). Only a `.length` read and a strict
    // equality can be one.
    let lowered =
      (ts.isPropertyAccessExpression(expr) || ts.isBinaryExpression(expr)
        ? lowerOwnKeyQuestion(lowerer, expr)
        : null) ?? lowerExprInner(lowerer, expr);
    // An island's function in a slot the program types as a function is its
    // typed view there. Programs without islands skip it.
    if (lowerer.nodeIslands !== null && lowered.type.kind === "dyn")
      lowered = islandFunctionView(lowerer, lowered, expr) ?? lowered;
    // A value that holds a primitive constructor by the constructor's own
    // function type: a refusal of the statement around it is counted
    // (held-constructors.ts). Counted before the program writes its first
    // constructor value too, since lowering order is not evaluation order:
    // a statement lowered earlier can still hold one the program writes
    // later.
    if (holdsConstructorFunction(lowerer, lowered.type)) lowerer.constructorTouches++;
    const nanCoded = lowerer.nanCodedReads;
    if (nanCoded) {
      if (lowered.type.kind === "f64" && nanCoded.reboxes(expr))
        lowered = reboxNanCoded(lowerer, lowered, locOf(expr));
      else if (lowered.type.kind === "union" && nanCoded.convertsSource(expr))
        lowered = lowerOptionalNumber(lowerer, lowered, locOf(expr));
    }
    if (lowered.type.kind === "void" && (lowerer.typeOf(expr).flags & ts.TypeFlags.Never) !== 0)
      lowerer.neverValued.add(lowered);
    if (ts.isAwaitExpression(expr)) lowered = markSuspension(lowerer, lowered, locOf(expr));
    if (outermost) refuseSpentLowering(lowerer);
    return lowered;
  } catch (e) {
    // An internal error or a checker panic on its way out: the innermost
    // expression being lowered is where the diagnostic belongs
    // (diagnostics/crash-site.ts). A poison passes untouched.
    if (!(e instanceof PoisonError) && isCompilerCrash(e)) noteCrashSite(e, () => locOf(expr));
    throw e;
  } finally {
    lowerExprDepth--;
    lowerer.closeOperandFrame(operands);
    lowerer.closeRefusedProbeFrame(frame);
    closeLoweringBudget();
  }
}

/** Record that the enclosing arrow resumed: the assignment runs right after
 * the await's value lands, so anything the body does later reads it. The
 * await expression itself is the sequence's result, which keeps void awaits
 * representable. */
function markSuspension(lowerer: Lowerer, awaited: IrExpr, loc: SrcLoc): IrExpr {
  const flag = lowerer.ctx.suspendedFlag;
  if (!flag) return awaited;
  return {
    kind: "seqExpr",
    stmts: [
      {
        kind: "assign",
        localId: flag.id,
        value: { kind: "boolLit", value: true, type: BOOL, loc },
        loc,
      },
    ],
    result: awaited,
    type: awaited.type,
    loc,
  };
}

/** `number | undefined` from a NaN-coded double whose slot never holds a
 * genuine NaN (nan-coded-reads.ts): NaN is exactly undefined. */
function reboxNanCoded(lowerer: Lowerer, value: IrExpr, loc: SrcLoc): IrExpr {
  const optional = lowerer.withUndefinedArm(F64);
  const stmts: IrStmt[] = [];
  let stable = value;
  if (value.kind !== "varRef") {
    const tmp = lowerer.declareHiddenLocal("%nanCoded", F64);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
    stable = varRef(tmp.id, F64, loc);
  }
  const result: IrExpr = {
    kind: "ternary",
    cond: { kind: "libCall", fn: "num.isNaN", args: [stable], type: BOOL, loc },
    then: lowerer.wrappedUndefined(optional, loc)!,
    else_: lowerer.coerceToExpected(stable, optional),
    type: optional,
    loc,
  };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: optional, loc };
}

function lowerExprInner(lowerer: Lowerer, expr: ts.Expression): IrExpr {
  const loc = locOf(expr);

  // An optional chain's guarded receiver: already evaluated by the
  // enclosing optChain — read the bind temp instead of re-lowering.
  const chainRecv = lowerer.chainRecvByNode.get(expr);
  if (chainRecv) return { ...chainRecv, loc };

  // Node islands (scope-B NI-4): member operations on island values and
  // island import bindings. Programs without islands skip it.
  if (lowerer.nodeIslands !== null) {
    const island = lowerIslandExpr(lowerer, expr);
    if (island !== null) return island;
  }

  // --external-types supplies CHECKER truth only. A value rooted in one
  // of those declarations has no runtime implementation in scriptc, so
  // every use fences at its expression instead of accidentally lowering
  // as an ambient ReferenceError or a structural value. This keeps the
  // rest of coverage measurable without overstating the host boundary.
  const externalTypeSpecifier = lowerer.externalTypeSpecifierOf(expr);
  if (externalTypeSpecifier !== null) {
    lowerer.externalHostFence(externalTypeSpecifier, expr);
  }
  // WebAssembly API values lower; every other reached use of the API
  // fences at its expression.
  const webAssemblyValue = lowerWebAssemblyValue(lowerer, expr);
  if (webAssemblyValue !== null) return webAssemblyValue;
  refuseWebAssemblyUse(lowerer, expr);

  // A callback that may be unassigned, with observable arguments after it:
  // the library checks it once they are evaluated
  // (expressions/library-callbacks.ts). A program whose bindings are all
  // stored before they are read skips it.
  if (lowerer.earlyReadVars.size > 0 && (ts.isCallExpression(expr) || ts.isNewExpression(expr))) {
    const deferred = lowerDeferredCallbackCall(lowerer, expr);
    if (deferred !== null) return deferred;
  }

  if (ts.isNumericLiteral(expr)) {
    const value = Number(expr.text.replace(/_/g, ""));
    // Ask 4's representability input: a DECIMAL INTEGER source spelling
    // that does not survive the trip through f64 (parse, format back,
    // compare) rides the literal so the library integer-boundary check
    // can refuse on the author's source text. `expr.text` is the
    // scanner's COOKED value (already the nearest double), so the
    // source spelling comes from the file text; numeric separators are
    // spelling sugar and strip first. Round-tripping literals (every
    // integer within ±(2^53−1)) and non-integer spellings carry
    // nothing, so the IR is unchanged for programs that held their
    // numbers.
    const spelled = ts.getTextOfNode(expr).replace(/_/g, "");
    if (/^\d+$/.test(spelled) && String(Number(spelled)) !== spelled) {
      return { kind: "numLit", value: Number(spelled), spelling: spelled, type: F64, loc };
    }
    return { kind: "numLit", value, type: F64, loc };
  }
  if (ts.isBigIntLiteral(expr)) {
    const spelling = ts.getTextOfNode(expr).replace(/_/g, "").replace(/n$/i, "");
    return {
      kind: "libCall",
      fn: "bigint.parse",
      args: [{ kind: "strLit", value: spelling, type: STRING, loc }],
      type: BIGINT_T,
      loc,
    };
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) {
    return { kind: "boolLit", value: true, type: BOOL, loc };
  }
  if (expr.kind === ts.SyntaxKind.FalseKeyword) {
    return { kind: "boolLit", value: false, type: BOOL, loc };
  }
  if (expr.kind === ts.SyntaxKind.NullKeyword) {
    // A unit literal: representable only where a union slot's coercion
    // immediately wraps it (coerceToExpected), or against a union in
    // ===/!== (lowerUnitComparison). Anything else fails on its type.
    return { kind: "unitLit", unit: "null", type: NULL_T, loc };
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return { kind: "strLit", value: expr.text, type: STRING, loc };
  }
  if (ts.isRegularExpressionLiteral(expr)) return lowerer.lowerRegexLiteral(expr);
  if (ts.isTemplateExpression(expr)) return lowerer.lowerTemplate(expr);
  if (ts.isTaggedTemplateExpression(expr)) {
    // `String.raw` — the ONE lowered tag: the template's RAW text,
    // escapes staying characters (String.raw`C:\System` keeps the
    // backslash; the wslpath idiom). Substitutions splice exactly like
    // an untagged template, just over the raw spans. Every other tag
    // is the general lowering — an interned per-site strings object
    // plus an ordinary call (lowerTaggedTemplate).
    if (
      ts.isPropertyAccessExpression(expr.tag) &&
      lowerer.stdlibGlobalMember(expr.tag, "String") === "raw"
    ) {
      if (ts.isNoSubstitutionTemplateLiteral(expr.template)) {
        return { kind: "strLit", value: templateRawTextOf(expr.template), type: STRING, loc };
      }
      const t = expr.template;
      const pieces: IrExpr[] = [];
      const headRaw = templateRawTextOf(t.head);
      if (headRaw !== "") pieces.push({ kind: "strLit", value: headRaw, type: STRING, loc });
      for (const span of t.templateSpans.nodes) {
        pieces.push(
          lowerer.caughtToString(span.expression) ??
            lowerer.ensureString(lowerer.lowerExpr(span.expression), span.expression),
        );
        const raw = templateRawTextOf(span.literal);
        if (raw !== "") {
          pieces.push({ kind: "strLit", value: raw, type: STRING, loc: locOf(span.literal) });
        }
      }
      if (pieces.length === 0) return { kind: "strLit", value: "", type: STRING, loc };
      return pieces.reduce((acc, p) => ({
        kind: "strConcat",
        left: acc,
        right: p,
        type: STRING,
        loc,
      }));
    }
    return lowerTaggedTemplate(lowerer, expr);
  }
  if (ts.isParenthesizedExpression(expr)) return lowerer.lowerExpr(expr.expression);
  // Type-level wrappers: `satisfies` and `!` erase completely; the runtime
  // value is the inner expression's. `as` erases too UNLESS the inner
  // value is dyn ('unknown') — then the cast is THE dynamic boundary and
  // compiles to a runtime validation (see lowerAsExpression). The one
  // static exception is a record assertion that changes monomorphic
  // shape: it uses the established copy/reshape path so subsequent
  // record reads name the representation the assertion selected.
  // `x!` erases the TYPE but must NARROW the VALUE: tsc types the
  // assertion as the non-nullish type, so a union-typed inner bridges to
  // the asserted arm (`groups.get(k)!.push(v)` — the Map get-or-init
  // idiom). Unlike checker-PROVEN narrowing, `!` is an unchecked
  // assertion, so the extraction is CHECKED: a lying `!` (the value
  // still held undefined/null, or another arm) throws the catchable
  // TypeError — divergence 38's stance, matching the widening-site
  // traps. Sub-union assertions and non-union inners keep their
  // historic erasure (the widening sites re-tag with traps already).
  if (ts.isNonNullExpression(expr)) {
    // An asserted element read forwarded into a slot that holds undefined
    // (see analyzeRuntimeOptionalArrayReads) reads without the bounds trap.
    if (
      lowerer.runtimeOptionalAssertions.has(expr) &&
      ts.isElementAccessExpression(expr.expression)
    ) {
      const probe = lowerAbsenceProbe(lowerer, expr.expression);
      if (probe?.type.kind === "union") return probe;
    }
    const dereferenced = dereferencedElementReceiver(lowerer, expr, loc);
    if (dereferenced) return dereferenced;
    const element = assertedElementOperand(lowerer, expr, loc);
    if (element) return element;
    const inner = lowerer.lowerExpr(expr.expression);
    // `record[key]!` on a checked-dynamic dictionary: `!` performs no check,
    // so the read keeps its runtime value (undefined for a missing key) and
    // the consumer decides what it observes. A numeric use coerces with
    // ToNumber (one inline unbox for a present number; NaN for a missing
    // key, exactly what `undefined + n` computes), while a value or string
    // use sees the undefined itself (String(x) is "undefined"). This is the
    // fast path the scalar-union extraction replaced.
    if (inner.type.kind === "dyn" && assertedDictionaryRead(lowerer, expr.expression)) {
      const asserted = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (assertedDictionaryReadUse(lowerer, expr) === "raw") {
        // A value or string use observes the runtime value, so the read
        // keeps the index value's own arms and the undefined arm: typeof
        // answers "undefined", String() and templates print it, JSON omits
        // an object member, and a typed argument receives the absence as
        // the record's own missing-key read does. The armed value only
        // serves non-hot uses.
        const declared = assertedDictionaryReadType(lowerer, expr.expression);
        // The dictionary crossed the checker through a cast, so a present
        // cell may hold null whatever the index value type says: the raw
        // value keeps the null arm beside the undefined one, and String(),
        // templates, equality and JSON observe it as Node does.
        const withNull = declared === null ? null : (lowerer.withNullArmOf(declared) ?? declared);
        const armed = withNull === null ? null : (lowerer.withUndefinedArmOf(withNull) ?? withNull);
        return armed !== null ? lowerer.coerceToExpected(inner, armed) : inner;
      }
      if (
        asserted !== null &&
        numericAssertionType(lowerer, asserted) &&
        numericDictionaryReadConsumer(lowerer, expr)
      )
        // A numeric consumer (arithmetic, Math.*, a number-typed parameter)
        // gets ToNumber with the missing key answered as NaN on the inline
        // fast path (js.toNumberOrNaN), so the read stays unboxed: a present
        // number unboxes in place, `undefined` is NaN and `null` is 0,
        // exactly what the arithmetic computes. Every other consumer keeps
        // the runtime value; a string slot must never receive a NaN.
        return { kind: "libCall", fn: "dyn.toNumberOrNaN", args: [inner], type: F64, loc };
      return inner;
    }
    // The same reader through a receiver that lowers straight to the index
    // value's undefined-bearing union (an annotated dictionary local, an
    // interface or type literal with a string or numeric index signature):
    // `!` performs no check there either, so a missing key reaches a value
    // consumer as undefined (typeof answers "undefined", String() prints it,
    // a binding keeps the arm for its later uses) and a numeric consumer as
    // NaN (undefined + n). Arrays, typed arrays and strings keep their own
    // asserted-read handling even though the checker gives them an index
    // signature too.
    if (
      inner.type.kind === "union" &&
      !assertionIsStoreReceiver(expr) &&
      // A call's callee is not a value consumer: `table[key]!(…)` must
      // narrow to the function arm (a missing key throws Node's call
      // TypeError), so it falls through to the checked extraction below.
      runtimeOptionalUseOf(expr)?.kind !== "call" &&
      assertedDictionaryReceiverIsPlainDictionary(lowerer, expr.expression) &&
      assertedDictionaryRead(lowerer, expr.expression)
    ) {
      if (assertedDictionaryReadUse(lowerer, expr) === "raw") return inner;
      const asserted = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (
        asserted !== null &&
        numericAssertionType(lowerer, asserted) &&
        numericDictionaryReadConsumer(lowerer, expr)
      ) {
        const numeric = lowerPrimitiveUnionNumber(lowerer, inner, expr, loc);
        if (numeric !== null) return numeric;
      }
      // Any other slot (a string, object or boolean parameter) keeps the
      // union: its own coercion runs the checked extraction, so a string
      // slot never receives a NaN.
      return inner;
    }
    if (inner.type.kind === "union") {
      // `!` performs no runtime check: a missing array element stays
      // undefined where its destination can hold it.
      if (
        ts.isElementAccessExpression(expr.expression) &&
        assertedElementKeepsUndefined(lowerer, expr)
      )
        return inner;
      // A forwarded assertion whose destination was promoted to hold
      // undefined (see analyzeRuntimeOptionalArrayReads), or an equality
      // operand, keeps the value: `!` performs no runtime check.
      const target = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (
        lowerer.runtimeOptionalAssertions.has(expr) ||
        (target?.kind === "object" && isEqualityOperand(expr))
      )
        return inner;
      const use = runtimeOptionalUseOf(expr);
      if (runtimeOptionalAssertionErases(lowerer, expr, inner, use)) return inner;
      // A destination that holds null or undefined keeps the value, as `!`
      // does in JavaScript (`return cache.get(key)!` from a function that
      // returns `T | null`); the destination's own coercion re-tags it.
      if (assertionDestinationHoldsNullish(lowerer, expr, inner.type)) return inner;
      const operand = assertionOperand(lowerer, expr, inner, target ?? null, loc);
      if (operand) return operand;
      if (target && target.kind !== "union" && !typeEquals(target, inner.type)) {
        const unionId = inner.type.unionId;
        const messages = assertedFailureMessages(lowerer, expr, unionId, target);
        if (messages !== null && messages.size > 1) {
          // Each failing arm throws the TypeError Node gives the operation
          // that consumes the value (`x!.f` on null or on undefined).
          const local = lowerer.declareHiddenLocal("%asserted", inner.type);
          const extracted = checkedArmExtraction(
            lowerer,
            varRef(local.id, inner.type, loc),
            lowerer.armTag(unionId, target),
            target,
            (found) => staleReadMessage(expr, found),
          );
          if (extracted)
            return {
              kind: "seqExpr",
              stmts: [{ kind: "varDecl", localId: local.id, init: inner, loc }],
              result: extracted,
              type: target,
              loc,
            };
        }
        const helper = lowerer.narrowedArmHelper(
          unionId,
          target,
          loc,
          messages?.size === 1 ? [...messages][0] : undefined,
        );
        if (helper) {
          return lowerer.checkedNarrowCall(helper, inner, target, loc);
        }
      }
      return inner;
    }
    return lowerer.maybeNarrow(inner, expr);
  }
  if (ts.isSatisfiesExpression(expr)) {
    return lowerer.lowerExpr(expr.expression);
  }
  if (ts.isAsExpression(expr) || ts.isTypeAssertion(expr)) return lowerer.lowerAsExpression(expr);
  if (ts.isVoidExpression(expr)) {
    // `void e` in VALUE position is the undefined value after evaluating
    // e. A side-effect-free operand drops entirely (`void 0` — the
    // classic undefined spelling; the surrounding slot's coercion wraps
    // the unit like any bare `undefined`). Effectful operands compile
    // where the value is DISCARDED — statement position
    // (lowerExprStatement) and void-returning arrow bodies — but here
    // the value is consumed and the effect would need to sequence before
    // it, which no expression shape carries: fence by name.
    if (sideEffectFreeOptionValue(expr.expression)) {
      return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) };
    }
    // An effectful operand runs for its effects and the expression answers
    // the undefined value: a sequence carries the statement before the
    // result, exactly like statement-position `void e`.
    const effect = lowerer.lowerExpr(expr.expression);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: effect, loc: locOf(expr) }],
      result: { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc: locOf(expr) },
      type: UNDEFINED_T,
      loc: locOf(expr),
    };
  }
  if (ts.isTypeOfExpression(expr)) return lowerTypeofExpr(lowerer, expr, loc);
  if (ts.isIdentifier(expr)) {
    const value = lowerIdentifierExpr(lowerer, expr, loc);
    // A generic instance's binding that came out as one of its records.
    if (lowerer.typeParamBindings !== null) noteStrandedInstanceRead(lowerer, expr, value.type);
    return value;
  }
  if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
    return lowerer.lowerLambda(expr);
  }
  // `class {…}` in expression position: a class definition plus a
  // classRef over it (top-level evaluation positions only — each
  // evaluation mints a distinct class in JS, and the immortal class
  // object is exact exactly when the expression evaluates once).
  if (ts.isClassExpression(expr)) {
    return lowerer.lowerClassExpression(expr);
  }
  // `identity<number>` / `Box<number>` — an INSTANTIATION EXPRESSION (a
  // generic function or class reference with explicit type arguments, in
  // value position): the expression's own checker type is the
  // substituted signature, so it pins the instance like a
  // contextually-typed reference. For a generic CLASS the value is the
  // instantiation's class object (classRef — construction, statics,
  // identity and instanceof through it ride the classval machinery).
  if (ts.isExpressionWithTypeArguments(expr) && ts.isIdentifier(expr.expression)) {
    const gfn = lowerer.genericFnOf(expr.expression);
    if (gfn) return lowerer.lowerGenericFnValue(expr, gfn);
    const clsSym = lowerer.resolveValueSymbol(expr.expression);
    const cls = clsSym ? lowerer.classBySymbol.get(clsSym) : undefined;
    if (cls?.generic) {
      const t = lowerer.typeOf(expr);
      const mapped = lowerer.mapTypeOf(t);
      const instInfo =
        mapped?.kind === "classval" ? lowerer.classes.get(mapped.className) : undefined;
      if (!instInfo) lowerer.badType(expr, t);
      return lowerer.classValueRef(instInfo, expr);
    }
  }
  if (expr.kind === ts.SyntaxKind.ThisKeyword) {
    // A lifted export-table accessor has no receiver: `this.<member>` reads
    // resolve statically (property-access.ts), and other uses are refused.
    if (cjsExportTableAccessorOf(expr) !== null) {
      lowerer.unsupported(
        "SC1090",
        expr,
        "uses of 'this' in a CommonJS export-table accessor other than reading one of its members",
      );
    }
    // Only arrows can see an enclosing method's `this` (JS lexical-this);
    // `this` in plain nested functions is already a tsc error under
    // noImplicitThis, so the generic scope walk here is preflight-safe.
    const local = lowerer.resolveThis(expr);
    if (local) {
      let value: IrExpr = { kind: "varRef", localId: local.id, type: local.type, loc };
      // `this` in a class declared `extends Array` is the array, except as
      // the receiver of a member the class declares.
      if (local.type.kind === "object") {
        const arrayClass = lowerer.classes.get(local.type.className);
        const parent = expr.parent;
        if (
          arrayClass &&
          arrayRootOf(arrayClass) &&
          !(
            ts.isPropertyAccessExpression(parent) &&
            parent.expression === expr &&
            arrayClassMemberOwner(lowerer, parent) !== null
          )
        )
          value = arrayOfClassInstance(arrayClass, value, loc);
      }
      // `this.#x` in a function-local class's prototype method, whose `this`
      // is the call-site value: the field lives on the native instance of
      // this evaluation (checkedPrivateReceiver).
      const access = expr.parent;
      if (
        local.type.kind === "dyn" &&
        ts.isPropertyAccessExpression(access) &&
        access.expression === expr &&
        ts.isPrivateIdentifier(access.name)
      ) {
        const owner = localPrivateBrandClass(lowerer, access.name);
        if (owner)
          return checkedPrivateReceiver(lowerer, owner.info, owner.decl, access, value, loc);
      }
      const initialized = lowerer.ctx.superInitialized;
      if (initialized)
        return {
          kind: "seqExpr",
          stmts: [
            {
              kind: "if",
              cond: {
                kind: "unary",
                op: "!",
                operand: { kind: "varRef", localId: initialized.id, type: BOOL, loc },
                type: BOOL,
                loc,
              },
              then: [
                {
                  kind: "exprStmt",
                  expr: nodeThrowExpr(
                    5,
                    "",
                    "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
                    DYN,
                    loc,
                  ),
                  loc,
                },
              ],
              else_: null,
              loc,
            },
          ],
          result: value,
          type: value.type,
          loc,
        };
      return value;
    }
    // `this` in a plain JS FUNCTION (not a method): the AMBIENT
    // RECEIVER (libCall dyn.this — scr_dyn_this_get). Firing sites bind
    // the emitting handle around each listener call (Node calls
    // listeners with `this` === the server/socket/req/res:
    // `server.listen(0, function() { this.address().port })`), dyn OBJ
    // method dispatch binds the object, and apply/call bind their
    // thisArg — so the wrapper idiom `fn.apply(this, arguments)`
    // (test/common's mustCall) forwards the receiver. With no binding
    // the read answers the strict-mode plain-call undefined, the old
    // constant. TypeScript keeps the fence (noImplicitThis makes it a
    // compile-time story there).
    if (isJsSourceFile(ts.getSourceFileOfNode(expr))) {
      // Module scope of a CommonJS file: `this` is module.exports.
      const exportsThis = lowerCjsTopLevelThis(lowerer, expr);
      if (exportsThis) return exportsThis;
      return { kind: "libCall", fn: "dyn.this", args: [], type: DYN, loc };
    }
    lowerer.unsupported("SC1080", expr);
  }
  if (expr.kind === ts.SyntaxKind.SuperKeyword) {
    // super(...) and super.method(...) are handled at their call sites;
    // any other super position (field reads, bare references) stays out.
    lowerer.unsupported("SC1090", expr, "'super' outside super() and super.method() calls");
  }
  if (ts.isNewExpression(expr)) {
    const value = lowerer.lowerNew(expr);
    // `new X()` for a class declared `extends Array` is the array, except
    // as the receiver of a member the class declares (as `this` above).
    if (value.type.kind !== "object") return value;
    const arrayClass = lowerer.classes.get(value.type.className);
    if (!arrayClass || !arrayRootOf(arrayClass)) return value;
    let operand: ts.Expression = expr;
    while (ts.isParenthesizedExpression(operand.parent)) operand = operand.parent;
    const parent = operand.parent;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === operand &&
      arrayClassMemberOwner(lowerer, parent) !== null
    )
      return value;
    return arrayOfClassInstance(arrayClass, value, loc);
  }
  if (ts.isAwaitExpression(expr)) {
    if (!lowerer.ctx.isAsync) {
      // A tsc-clean occurrence here is outside both an async function
      // and an async module initializer. CommonJS/script files are
      // normally rejected by tsc before lowering; keep the defensive
      // boundary for malformed/upstream ASTs.
      lowerer.unsupported("SC1090", expr, "top-level await (await outside async functions)");
    }
    const uniformAll = lowerAwaitedUniformPromiseAll(lowerer, expr);
    if (uniformAll) return uniformAll;
    // A void-typed call whose awaited result a truthiness test reads: the
    // call runs through the checked-dynamic invocation and the await
    // adopts its value, which the test reads (lower-calls.ts).
    const awaitedVoid = lowerAwaitedVoidTruthinessCall(lowerer, expr, loc);
    if (awaitedVoid !== null) return awaitedVoid;
    const value = lowerer.lowerExpr(expr.expression);
    // A module namespace whose static type shows no `then` but may HOLD a
    // callable one at run time: Node's await adopts it, and a namespace has
    // no promise lowering, so the plain path would resolve with the
    // namespace itself and fail on the first use that needs a primitive.
    // The awaited value could not fit the declared type either, so the shape
    // refuses by name.
    if (
      value.type.kind === "moduleNs" &&
      mayResolveThroughThen(lowerer, lowerer.typeOf(expr.expression))
    )
      lowerer.unsupported(
        "SC1090",
        expr,
        "awaiting a module namespace whose static type shows no `then` but may hold a callable one at run time (Node adopts it as a thenable, so the awaited value would not be the namespace)",
      );
    // A promise-or-absent union (`Promise<T> | undefined` values, calls
    // of `(...) => Promise<void> | void` callbacks): the await handles
    // both arms — the promise arm parks like any await, a unit arm takes
    // exactly one microtask hop (JS: await of a non-thenable) and yields
    // itself. The result is void when the inner is void and the only
    // unit is undefined; otherwise the union of the inner type and the
    // unit arms — what the checker types the await as.
    if (value.type.kind === "union") {
      const def = lowerer.unions.get(value.type.unionId);
      const promiseTag = def ? def.arms.findIndex((a) => a.kind === "promise") : -1;
      if (def && promiseTag >= 0 && def.arms.every((a, i) => i === promiseTag || isUnitType(a))) {
        const promiseArm = def.arms[promiseTag]!;
        const inner = promiseArm.kind === "promise" ? promiseArm.inner : VOID;
        const units = def.arms.filter(isUnitType);
        // A checked-dynamic inner: the whole operand is a dyn value (the
        // promise boxes by reference, the unit as itself), and the dyn
        // await adopts the promise or hops once for the unit.
        if (inner.kind === "dyn" && lowerer.dynConvertible(value.type)) {
          return {
            kind: "libCall",
            fn: "async.awaitDyn",
            args: [lowerer.coerceToExpected(value, DYN)],
            type: DYN,
            loc,
          };
        }
        if (inner.kind === "union") {
          // A UNION inner (`Promise<A | B> | undefined`): the awaited
          // result is the checker's own `Awaited` of the operand, which
          // the maybe-promise lowering already produces — it awaits the
          // narrowed promise arm and coerces its settled union, and the
          // unit arms keep JS's one-microtask hop. Only the promise-or-
          // unit shape reaches here, so the maybe-promise union is the
          // same union with its only data arms being units.
          const armed = promiseArmedUnionOf(lowerer, value.type);
          if (armed) return lowerMaybePromiseAwait(lowerer, expr, value, armed, loc);
          lowerer.unsupported(
            "SC1090",
            expr,
            `awaiting '${lowerer.fmt(value.type)}' (the promise's inner type has no combined result union — await the promise arm after narrowing instead)`,
          );
        }
        if (inner.kind === "dyn") {
          lowerer.unsupported(
            "SC1090",
            expr,
            `awaiting '${lowerer.fmt(value.type)}' (the promise's inner type has no combined result union — await the promise arm after narrowing instead)`,
          );
        }
        let type: IrType;
        if (inner.kind === "void" && units.every((u) => u.kind === "undefinedT")) {
          type = VOID;
        } else if (inner.kind === "void") {
          // `Promise<void> | null`: the result would mix undefined and
          // null units with no non-unit arm — degenerate; keep it out.
          lowerer.unsupported(
            "SC1090",
            expr,
            `awaiting '${lowerer.fmt(value.type)}' (narrow the null away first)`,
          );
        } else {
          const arms = [inner, ...units];
          sortArms(arms);
          type = { kind: "union", unionId: lowerer.unions.intern(arms) };
        }
        return { kind: "awaitUnionExpr", value, promiseTag, type, loc };
      }
      const maybePromise = maybePromiseUnionOf(lowerer, value.type);
      if (maybePromise) return lowerMaybePromiseAwait(lowerer, expr, value, maybePromise, loc);
    }
    if (value.type.kind !== "promise") {
      // A CHECKED-DYNAMIC operand (`await v` where v rode an untyped
      // binding — a destructured helper's return, a dyn call result):
      // the runtime decides — a dyn promise adopts (rejections
      // re-throw), anything else takes JS's one-hop non-thenable await
      // and answers itself. Thenable adoption stays unmodeled
      // (SEMANTICS.md).
      if (value.type.kind === "dyn") {
        // A program that can define thenables adopts them (thenables.ts).
        if (programMayDefineThenables(lowerer)) return awaitDynThenable(lowerer, value, loc);
        return { kind: "libCall", fn: "async.awaitDyn", args: [value], type: DYN, loc };
      }

      if (awaitsChildThenable(lowerer, expr, value)) {
        return awaitDynThenable(lowerer, lowerer.coerceToExpected(value, DYN), loc);
      }
      // A TYPED operand whose static type has a callable `then`: the
      // await calls it, as it does for a checked-dynamic thenable.
      {
        const adopted = awaitTypedThenable(lowerer, expr, value, loc);
        if (adopted !== null) return adopted;
      }
      // A thenable this lowering cannot carry into checked-dynamic form (a
      // union with a thenable arm, a value whose type has no dynamic
      // representation) would otherwise take the non-thenable hop below
      // and never call its `then`: refuse by name instead.
      if (thenableParts(lowerer, lowerer.typeOf(expr.expression), expr.expression).length > 0)
        lowerer.unsupported(
          "SC1090",
          expr,
          "awaiting a thenable whose value has no checked-dynamic form (the await would not call its 'then')",
        );
      // A TYPED non-promise operand (`await 42`, an awaited record):
      // JS awaits non-thenables through exactly one microtask turn and
      // yields the value itself — evaluate the operand, hop, answer it.
      // Void operands (an awaited void call) hop and stay void.
      if (value.type.kind === "void") {
        return {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: value, loc }],
          result: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
          type: VOID,
          loc,
        };
      }
      // A bare-UNIT operand (`await null`, `await undefined` — the
      // async-hooks tests' turn-forcing idiom): same one-hop non-thenable
      // await, but a bare unit has no standalone representation (locals
      // and results may not carry bare unit types) — the value rides the
      // unit-only union, its literal wrapping into the matching arm (the
      // `const x = null` slot rule).
      if (isUnitType(value.type)) {
        const uT = unitOnlyUnion(lowerer.unions);
        const wrapped = lowerer.coerceToExpected(value, uT);
        const vLocal = lowerer.declareHiddenLocal("%awaited", uT);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: vLocal.id, init: wrapped, loc },
            {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
              loc,
            },
          ],
          result: { kind: "varRef", localId: vLocal.id, type: uT, loc },
          type: uT,
          loc,
        };
      }
      {
        const vLocal = lowerer.declareHiddenLocal("%awaited", value.type);
        return {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: vLocal.id, init: value, loc },
            {
              kind: "exprStmt",
              expr: { kind: "libCall", fn: "async.hop", args: [], type: VOID, loc },
              loc,
            },
          ],
          result: { kind: "varRef", localId: vLocal.id, type: value.type, loc },
          type: value.type,
          loc,
        };
      }
    }
    return { kind: "awaitExpr", value, type: value.type.inner, loc };
  }
  if (ts.isYieldExpression(expr)) return lowerYield(lowerer, expr);
  // A write to a member of a built-in object is recorded for the check at
  // the end of lowering (builtin-member-writes.ts) and lowers as usual.
  noteBuiltinMemberWrite(lowerer, expr);
  if (ts.isPrefixUnaryExpression(expr)) return lowerer.lowerPrefixUnary(expr);
  // `x++` / `x--` in expression position: yields the OLD value.
  if (ts.isPostfixUnaryExpression(expr)) return lowerIncDec(lowerer, expr, false);
  if (ts.isBinaryExpression(expr))
    return lowerNewTargetComparison(lowerer, expr) ?? lowerer.lowerBinary(expr);
  if (ts.isCallExpression(expr)) {
    const call = (): IrExpr => {
      // A member call of a module of a partial require() cycle calls the
      // value the live exports object holds as it stands now.
      if (lowerer.program.analysis.partialCjsCycleMembers.size > 0) {
        const viaPartial = lowerCjsPartialCycleMemberCall(lowerer, expr);
        if (viaPartial) return viaPartial;
      }
      // A member call of a module whose exports object some code takes calls
      // through that object (cjs-exports-object-value.ts).
      if (lowerer.cjsExportsObjects.size > 0) {
        const viaObject = lowerCjsExportsObjectCall(lowerer, expr);
        if (viaObject) return viaObject;
      }
      // `h.return?.()` on a helper object: the method exists, so the
      // optional call is the call.
      const helperReturn = lowerHelperReturnCall(lowerer, expr);
      if (helperReturn) return helperReturn;
      // The tail of an optional chain whose `?.` sits deeper
      // (`x?.trim().toLowerCase()`): the whole tail short-circuits together.
      if (isOptionalChainTail(lowerer, expr)) return lowerer.lowerOptionalChain(expr);
      return lowerer.lowerCall(expr);
    };
    // A call evaluates its callee reference before its arguments: a
    // require binding still in its TDZ throws here, however the callee
    // itself is resolved.
    const callee = expr.expression;
    const early = requireReceiverDoneCheck(
      lowerer,
      ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)
        ? callee.expression
        : callee,
      loc,
    );
    if (early === null) return call();
    lowerer.requireTdzDone.delete(early.id);
    try {
      const result = call();
      return { kind: "seqExpr", stmts: [early.check], result, type: result.type, loc };
    } finally {
      lowerer.requireTdzDone.set(early.id, early.flag);
    }
  }
  if (ts.isArrayLiteralExpression(expr)) return lowerer.lowerArrayLiteral(expr);
  if (ts.isObjectLiteralExpression(expr)) return lowerer.lowerObjectLiteral(expr);
  if (ts.isElementAccessExpression(expr)) {
    // The receiver of a member read is evaluated: a require binding still
    // in its TDZ throws here, however the member itself is resolved.
    const early = requireReceiverDoneCheck(lowerer, expr.expression, loc);
    if (early === null) return lowerer.lowerElementAccess(expr);
    lowerer.requireTdzDone.delete(early.id);
    try {
      const read = lowerer.lowerElementAccess(expr);
      return { kind: "seqExpr", stmts: [early.check], result: read, type: read.type, loc };
    } finally {
      lowerer.requireTdzDone.set(early.id, early.flag);
    }
  }
  if (ts.isConditionalExpression(expr)) return lowerTernary(lowerer, expr);

  if (ts.isPropertyAccessExpression(expr)) {
    const read = (): IrExpr => {
      // A member of a module of a partial require() cycle reads the live
      // exports object as it stands (cjs-exports-object.ts).
      if (lowerer.program.analysis.partialCjsCycleMembers.size > 0) {
        const viaPartial = lowerCjsPartialCycleMemberRead(lowerer, expr);
        if (viaPartial) return viaPartial;
      }
      // A member of a module whose exports object some code takes reads
      // through that object (cjs-exports-object-value.ts).
      if (lowerer.cjsExportsObjects.size > 0) {
        const viaObject = lowerCjsExportsObjectRead(lowerer, expr);
        if (viaObject) return viaObject;
      }
      return lowerNewTargetName(lowerer, expr) ?? lowerPropertyAccessExpr(lowerer, expr, loc);
    };
    // The receiver of a member read is evaluated: a require binding still
    // in its TDZ throws here, however the member itself is resolved.
    const early = requireReceiverDoneCheck(lowerer, expr.expression, loc);
    if (early === null) return read();
    lowerer.requireTdzDone.delete(early.id);
    try {
      const member = read();
      return { kind: "seqExpr", stmts: [early.check], result: member, type: member.type, loc };
    } finally {
      lowerer.requireTdzDone.set(early.id, early.flag);
    }
  }

  // Meta-properties, named: `new.target` reflects HOW a function was
  // invoked (compiled functions are never constructors of themselves —
  // no runtime invocation record exists), and `import.meta`/
  // `import.defer` are module-loader surface a native binary does not
  // carry.
  if (isNewTarget(expr)) return lowerNewTarget(lowerer, expr);
  if (ts.isMetaProperty(expr)) {
    if (expr.keywordToken === ts.SyntaxKind.ImportKeyword && expr.name.text === "meta")
      return importMetaValue(lowerer, expr);
    const name =
      expr.keywordToken === ts.SyntaxKind.NewKeyword ? "new.target" : `import.${expr.name.text}`;
    lowerer.unsupported(
      "SC1090",
      expr,
      name === "new.target"
        ? "'new.target' (no runtime invocation record exists in compiled code)"
        : `'${name}' (module-loader metadata has no equivalent in a compiled binary)`,
    );
  }

  // `delete` in expression position: a primitive base answers the way the
  // statement form does (true, or Node's ToObject TypeError); other bases
  // keep the fence.
  if (ts.isDeleteExpression(expr)) return lowerDeleteExpression(lowerer, expr);
  const entry = UNSUPPORTED_EXPR[expr.kind];
  if (entry)
    lowerer.unsupported(
      entry.code as DiagnosticCode & keyof typeof UNSUPPORTED,
      expr,
      entry.feature,
    );
  lowerer.unsupported("SC1090", expr, `syntax '${ts.syntaxKindName(expr.kind)}'`);
}

type RuntimeOptionalUse =
  | {
      kind: "property";
      access: ts.PropertyAccessExpression;
      optional: boolean;
      complex: boolean;
      comma: boolean;
    }
  | {
      kind: "element";
      access: ts.ElementAccessExpression;
      optional: boolean;
      complex: boolean;
      comma: boolean;
    }
  | {
      kind: "call";
      access: ts.CallExpression;
      optional: boolean;
      complex: boolean;
      comma: boolean;
    };

export function runtimeOptionalUseOf(expr: ts.Expression): RuntimeOptionalUse | null {
  let receiver = expr;
  let complex = false;
  let comma = false;
  for (;;) {
    const parent = receiver.parent;
    if (
      (ts.isParenthesizedExpression(parent) ||
        ts.isAssertionExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isNonNullExpression(parent)) &&
      parent.expression === receiver
    ) {
      receiver = parent;
      continue;
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      parent.right === receiver
    ) {
      comma = true;
      receiver = parent;
      continue;
    }
    if (
      (ts.isBinaryExpression(parent) &&
        (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
          parent.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
        (parent.left === receiver || parent.right === receiver)) ||
      (ts.isConditionalExpression(parent) &&
        (parent.condition === receiver ||
          parent.whenTrue === receiver ||
          parent.whenFalse === receiver))
    ) {
      complex = true;
      receiver = parent;
      continue;
    }
    break;
  }
  const access = receiver.parent;
  if (ts.isPropertyAccessExpression(access) && access.expression === receiver) {
    return {
      kind: "property",
      access,
      optional: access.questionDotToken !== undefined,
      complex,
      comma,
    };
  }
  if (ts.isElementAccessExpression(access) && access.expression === receiver) {
    return {
      kind: "element",
      access,
      optional: access.questionDotToken !== undefined,
      complex,
      comma,
    };
  }
  if (ts.isCallExpression(access) && access.expression === receiver) {
    return {
      kind: "call",
      access,
      optional: access.questionDotToken !== undefined,
      complex,
      comma,
    };
  }
  return null;
}

export function runtimeOptionalElementKey(expr: ts.Expression): string | null {
  if (ts.isStringLiteral(expr) || ts.isNumericLiteral(expr)) return expr.text;
  if (ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  return null;
}

/** An operand of `===`, `!==`, `==` or `!=` (through parentheses). */
function isEqualityOperand(node: ts.Expression): boolean {
  let outer: ts.Expression = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
  );
}

/** Whether a non-null assertion is the receiver of a keyed or member write
 * (`d[k]!["x"] = v`, `d[k]!.x = v`, `delete d[k]!.x`). The assertion there
 * is a destination, not an observation: the store needs the present record,
 * so the missing-element union the read lowers to must be extracted. */
function assertionIsStoreReceiver(node: ts.NonNullExpression): boolean {
  let outer: ts.Expression = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  if (!ts.isElementAccessExpression(parent) && !ts.isPropertyAccessExpression(parent)) return false;
  // Only the access's receiver is the store's destination. The same
  // assertion can be its computed key (`obj[record[k]!] = v`), which is a
  // value the write converts, not the receiver.
  if (parent.expression !== outer) return false;
  let target: ts.Node | undefined = parent.parent;
  while (
    target !== undefined &&
    (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target))
  )
    target = target.parent;
  return (
    (ts.isBinaryExpression(target) && target.left === parent) ||
    (ts.isDeleteExpression(target) && target.expression === parent)
  );
}

/** Whether `xs[i]!` lands where an absent element's undefined is
 * representable: array storage (a literal element, a push/unshift
 * argument, an element assignment — arrays record the undefined state),
 * an equality operand, or a slot whose contextual type admits undefined.
 * TypeScript's `!` has no runtime effect, so such reads stay optional. */
export function assertedElementKeepsUndefined(
  lowerer: Lowerer,
  node: ts.NonNullExpression,
): boolean {
  let outer: ts.Expression = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  // A keyed or member write's receiver is a destination, not an
  // observation: the store needs the present record, so the assertion is
  // extracted instead of keeping the missing-element union the store
  // lowering has no receiver for.
  if (
    (ts.isElementAccessExpression(parent) || ts.isPropertyAccessExpression(parent)) &&
    parent.expression === outer
  ) {
    let target: ts.Node | undefined = parent.parent;
    while (
      target !== undefined &&
      (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target))
    )
      target = target.parent;
    if (
      (ts.isBinaryExpression(target) && target.left === parent) ||
      (ts.isDeleteExpression(target) && target.expression === parent)
    )
      return false;
  }
  if (ts.isArrayLiteralExpression(parent)) return true;
  // An equality test observes the missing element itself.
  if (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
      parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
  )
    return true;
  const isArray = (receiver: ts.Expression): boolean =>
    lowerer.checker.isArrayType(lowerer.typeOf(receiver));
  if (
    ts.isCallExpression(parent) &&
    parent.arguments.nodes.includes(outer) &&
    ts.isPropertyAccessExpression(parent.expression) &&
    (parent.expression.name.text === "push" || parent.expression.name.text === "unshift") &&
    isArray(parent.expression.expression)
  )
    return true;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === outer &&
    ts.isElementAccessExpression(parent.left) &&
    isArray(parent.left.expression)
  )
    return true;
  const contextual = lowerer.checker.getContextualType(outer);
  if (!contextual) return false;
  const admits = (type: ts.Type): boolean =>
    (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Undefined)) !== 0;
  return (
    admits(contextual) ||
    ((contextual.flags & ts.TypeFlags.Union) !== 0 && constituentTypes(contextual).some(admits))
  );
}

/** Whether `node!` is a returned value, an arrow function's body or a call
 * argument whose destination type (the return or parameter type) is `any`
 * or `unknown` (as for `String(x!)` and `Number(x!)`) or holds null or
 * undefined that the union `inner` holds and the assertion would remove.
 * Bindings and assignments are left out: the checker narrows them to the
 * asserted type for later reads. */
function assertionDestinationHoldsNullish(
  lowerer: Lowerer,
  node: ts.NonNullExpression,
  inner: IrType & { kind: "union" },
): boolean {
  const holdsNull = lowerer.armTag(inner.unionId, NULL_T) >= 0;
  const holdsUndefined = lowerer.armTag(inner.unionId, UNDEFINED_T) >= 0;
  if (!holdsNull && !holdsUndefined) return false;
  let outer: ts.Expression = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  const destination =
    (ts.isReturnStatement(parent) && parent.expression === outer) ||
    (ts.isArrowFunction(parent) && parent.body === outer) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.arguments?.nodes.includes(outer) === true);
  if (!destination) return false;
  const contextual = lowerer.checker.getContextualType(outer);
  if (!contextual) return false;
  const nullish =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    (holdsNull ? ts.TypeFlags.Null : 0) |
    (holdsUndefined && !optionalStdlibParameter(lowerer, parent, outer)
      ? ts.TypeFlags.Undefined
      : 0);
  if ((contextual.flags & ts.TypeFlags.Union) === 0) return (contextual.flags & nullish) !== 0;
  return constituentTypes(contextual).some((type) => (type.flags & nullish) !== 0);
}

/** Whether `declaration` is TextDecoder's `decode` method. */
function isTextDecoderDecode(declaration: ts.Node): boolean {
  if (!ts.isMethodSignatureDeclaration(declaration) && !ts.isMethodDeclaration(declaration))
    return false;
  if (!ts.isIdentifier(declaration.name) || declaration.name.text !== "decode") return false;
  const owner = declaration.parent;
  return (
    (ts.isInterfaceDeclaration(owner) || ts.isClassDeclaration(owner)) &&
    owner.name?.text === "TextDecoder"
  );
}

/** Whether `argument` of `call` binds an optional parameter of a standard
 * library declaration (`decoder.decode(input?)`). The undefined such a
 * parameter's type holds comes from its optionality, and the builtin
 * lowerings read the argument as the declared type, so `x!` keeps the
 * checked narrowing there. */
function optionalStdlibParameter(
  lowerer: Lowerer,
  call: ts.Node,
  argument: ts.Expression,
): boolean {
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return false;
  const declaration = lowerer.checker.getResolvedSignature(call)?.declaration;
  if (declaration === undefined || !lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration)))
    return false;
  // TextDecoder.decode reads an undefined input as no bytes, as Node does
  // (builtins/text-codecs.ts lowerDecodeInput).
  if (isTextDecoderDecode(declaration)) return false;
  const index = call.arguments?.nodes.indexOf(argument) ?? -1;
  const parameter = declaration.parameters?.nodes[index];
  return (
    parameter !== undefined &&
    parameter.dotDotDotToken === undefined &&
    (parameter.questionToken !== undefined || parameter.initializer !== undefined)
  );
}

/** `x!` as the operand of an operator that converts its operands: an
 * arithmetic, bitwise, relational or equality operator, `+`, a compound
 * assignment, a unary `-`, `+`, `~` or `!`, a template span, or an argument
 * of a Math function. `!` performs no runtime check,
 * so a value that still holds undefined or null reaches the operator, which
 * converts it as JavaScript does: NaN or 0 in arithmetic, false in a
 * comparison, "undefined" or "null" in a string. Returns the operand to
 * use, or null where the assertion narrows as usual. A numeric use gets the
 * value converted with ToNumber; other uses get the union itself. */
function assertionOperand(
  lowerer: Lowerer,
  expr: ts.NonNullExpression,
  inner: IrExpr,
  target: IrType | null,
  loc: SrcLoc,
): IrExpr | null {
  if (inner.type.kind !== "union" || target === null || target.kind === "union") return null;
  if (!scalarUnion(lowerer, inner.type.unionId)) return null;
  // Array element reads take assertedElementOperand or keep their own
  // handling of a missing element. A typed-array read is optional here only
  // where its use tells undefined from NaN (assertedReadObservesUndefined).
  let operand: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(operand)) operand = operand.expression;
  if (ts.isElementAccessExpression(operand)) {
    const kind = lowerer.mapTypeOf(lowerer.typeOf(operand.expression))?.kind;
    if (kind === "array") return null;
  }
  const use = convertingUseOf(lowerer, expr);
  if (use === null) return null;
  if (use === "value" || use === "string") return inner;
  return lowerPrimitiveUnionNumber(lowerer, inner, expr, loc);
}

/** `xs[i]!` on an array as the operand of a converting use (see
 * assertionOperand). The read answers undefined for a missing element, as
 * in Node, instead of trapping: a numeric use reads NaN for it, and other
 * uses get the optional element value. Returns null for other reads and
 * uses. */
function assertedElementOperand(
  lowerer: Lowerer,
  expr: ts.NonNullExpression,
  loc: SrcLoc,
): IrExpr | null {
  let read: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(read)) read = read.expression;
  if (!ts.isElementAccessExpression(read) || read.questionDotToken) return null;
  // Plain arrays only: regex match results and other array subtypes keep
  // their own element reads.
  const receiverType = lowerer.typeOf(read.expression);
  if (
    !lowerer.checker.isArrayType(receiverType) ||
    lowerer.mapTypeOf(receiverType)?.kind !== "array"
  )
    return null;
  // A counter below the length reads an existing index: the read keeps
  // its plain element access.
  if (lowerer.nanCodedReads?.counterIndexInBounds(read)) return null;
  const target = lowerer.mapTypeOf(lowerer.typeOf(expr));
  if (!target || !isScalarArm(target)) return null;
  const use = convertingUseOf(lowerer, expr);
  if (use === null) return null;
  if (use === "string" && target.kind === "string")
    return stringElementOrUndefined(lowerer, read, loc);
  const probe = lowerAbsenceProbe(lowerer, read);
  if (probe?.type.kind !== "union" || !scalarUnion(lowerer, probe.type.unionId)) return null;
  if (use === "value" || use === "string") return probe;
  return lowerer.stripUndefinedArm(probe.type).kind === "f64"
    ? lowerOptionalNumber(lowerer, probe, loc)
    : lowerPrimitiveUnionNumber(lowerer, probe, expr, loc);
}

/** `xs[i]!` on an array as the receiver of a member read
 * (`xs[i]!.name`, `xs[i]!.size()`, `xs[i]![0]`). `!` performs no runtime
 * check, so a missing element is undefined there and the member access
 * throws Node's TypeError ("Cannot read properties of undefined (reading
 * 'name')") instead of the bounds trap. The receiver is the element when it
 * is present. A write (`xs[i]!.name = v`) is lowered as a statement by
 * lowerDereferencedElementWrite, which evaluates the value before the
 * receiver throws; elsewhere it keeps the bounds trap. Returns null for
 * other reads and uses. */
function dereferencedElementReceiver(
  lowerer: Lowerer,
  expr: ts.NonNullExpression,
  loc: SrcLoc,
): IrExpr | null {
  const use = runtimeOptionalUseOf(expr);
  if (!use || isAssignmentTarget(use.access)) return null;
  const parts = dereferencedElementParts(lowerer, expr, loc, false);
  if (parts?.message == null) return null;
  const message = parts.message;
  const value: IrExpr = {
    kind: "ternary",
    cond: parts.present,
    then: parts.element,
    else_: nodeTypeError(message, parts.element.type, loc),
    type: parts.element.type,
    loc,
  };
  return parts.stmts.length === 0
    ? value
    : { kind: "seqExpr", stmts: parts.stmts, result: value, type: value.type, loc };
}

/** The parts of a member access through `xs[i]!` (see
 * dereferencedElementReceiver): statements that evaluate the array and the
 * index, whether the element is present, the element read, and Node's
 * TypeError message for a missing one. A `write` holds its key, so its
 * message may be left for dereferencedElementWrite to build from the key. */
export function dereferencedElementParts(
  lowerer: Lowerer,
  expr: ts.NonNullExpression,
  loc: SrcLoc,
  write: boolean,
): { stmts: IrStmt[]; present: IrExpr; element: IrExpr; message: IrExpr | null } | null {
  let read: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(read)) read = read.expression;
  if (!ts.isElementAccessExpression(read) || read.questionDotToken) return null;
  const receiverType = lowerer.typeOf(read.expression);
  if (
    !lowerer.checker.isArrayType(receiverType) ||
    lowerer.mapTypeOf(receiverType)?.kind !== "array"
  )
    return null;
  if (lowerer.nanCodedReads?.counterIndexInBounds(read)) return null;
  const use = runtimeOptionalUseOf(expr);
  if (!use || use.optional || use.complex || use.comma || use.kind === "call") return null;
  // A write holds its key, so the message can name any number or string
  // key (dereferencedElementWrite builds it).
  const message =
    memberAccessMessage(lowerer, use.access) ??
    (write && ts.isElementAccessExpression(use.access) && namedKey(lowerer, use.access)
      ? null
      : undefined);
  if (message === undefined) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(read.argumentExpression))?.kind !== "f64") return null;
  // The element must already have the asserted type: an element union the
  // assertion or a guard narrows keeps its checked narrow.
  const target = lowerer.mapTypeOf(lowerer.typeOf(expr));
  const declared = lowerer.mapTypeOf(receiverType);
  if (
    !target ||
    declared?.kind !== "array" ||
    declared.elem.kind === "void" ||
    !typeEquals(declared.elem, target)
  )
    return null;
  const arr = lowerer.lowerExpr(read.expression);
  if (arr.type.kind !== "array" || !typeEquals(arr.type.elem, target)) return null;
  const elem = arr.type.elem;
  const index = lowerer.lowerExprExpecting(read.argumentExpression, F64);
  // Plain reads (a local, a field of one) evaluate once more instead of
  // through a hidden local: the receiver then stays a borrowed element
  // read, like the plain `xs[i]` it replaces. An index that can assign
  // can replace the array binding or field (`xs[(xs = other, 0)]!`), so the
  // array is held before it, as JavaScript reads it first.
  const stmts: IrStmt[] = [];
  const plain = (value: IrExpr): boolean => isSafeToRepeat(value) || plainProjection(value);
  const held = (value: IrExpr, name: string): IrExpr => {
    const tmp = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
    return varRef(tmp.id, value.type, loc);
  };
  const a = !mayAssign(index) && plain(arr) ? arr : held(arr, "%elementArray");
  const i = plain(index) || repeatableIndex(index) ? index : held(index, "%elementIndex");
  return {
    stmts,
    present: {
      kind: "bin",
      op: "===",
      left: { kind: "arrayState", arr: a, index: i, type: F64, loc },
      right: numLit(1, loc),
      type: BOOL,
      loc,
    },
    element: { kind: "arrayGet", arr: a, index: i, type: elem, loc },
    message,
  };
}

/** A write through `xs[i]!` (`xs[i]!.name = v`, `xs[i]![k] = v`): as in
 * Node, the array, the index, the key and the value evaluate in order (the
 * statements), then a missing element makes the write throw Node's
 * TypeError and a present one takes the write, which reads the element,
 * the key and the value through `overrides`. Null for other targets. */
export function dereferencedElementWrite(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): {
  stmts: IrStmt[];
  present: IrExpr;
  message: IrExpr;
  overrides: { node: ts.Expression; value: IrExpr }[];
} | null {
  if (expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return null;
  const target = expr.left;
  if (
    !(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) ||
    target.questionDotToken ||
    lowerer.chainRecvByNode.has(target.expression)
  )
    return null;
  let receiver: ts.Expression = target.expression;
  while (ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
  if (!ts.isNonNullExpression(receiver)) return null;
  const loc = locOf(expr);
  const keyValue = ts.isElementAccessExpression(target)
    ? lowerer.lowerExpr(target.argumentExpression)
    : null;
  const rightValue = lowerer.lowerExpr(expr.right);
  const parts = dereferencedElementParts(lowerer, receiver, loc, true);
  if (parts === null) return null;
  const stmts = [...parts.stmts];
  let present = parts.present;
  let element = parts.element;
  // JavaScript reads the element before the key and the value. When either
  // has an effect, which can replace, remove or add the element, its
  // presence and value are read first; otherwise the write tests and reads
  // it after them.
  if (!unobservable(rightValue) || (keyValue !== null && !unobservable(keyValue))) {
    const presentLocal = lowerer.declareHiddenLocal("%elementPresent", BOOL);
    // Assigned only when the element is present.
    const elementLocal = declareContextLocal(
      lowerer.ctx,
      "%elementValue",
      element.type,
      true,
      undefined,
      undefined,
    );
    stmts.push(
      { kind: "varDecl", localId: presentLocal.id, init: present, loc },
      { kind: "varDecl", localId: elementLocal.id, init: null, loc },
    );
    present = varRef(presentLocal.id, BOOL, loc);
    stmts.push({
      kind: "if",
      cond: present,
      then: [{ kind: "assign", localId: elementLocal.id, value: element, loc }],
      else_: null,
      loc,
    });
    element = varRef(elementLocal.id, element.type, loc);
  }
  const overrides: { node: ts.Expression; value: IrExpr }[] = [];
  // The write lowers the node with or without its parentheses.
  const override = (node: ts.Expression, value: IrExpr): void => {
    for (let n: ts.Expression = node; ; n = n.expression) {
      overrides.push({ node: n, value });
      if (!ts.isParenthesizedExpression(n)) break;
    }
  };
  const held = (value: IrExpr, name: string, inline: boolean): IrExpr => {
    if (inline) return value;
    // A call without a result evaluates to undefined.
    if (value.type.kind === "void") {
      stmts.push({ kind: "exprStmt", expr: value, loc });
      return { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
    }
    const tmp = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
    return varRef(tmp.id, value.type, loc);
  };
  override(target.expression, element);
  let message = parts.message;
  if (ts.isElementAccessExpression(target) && keyValue !== null) {
    // The key evaluates before the value, which can assign the binding or
    // field it reads; a literal, or an unobservable key the value cannot
    // change, may evaluate in the write.
    const key = held(
      keyValue,
      "%elementWriteKey",
      keyValue.kind === "numLit" ||
        keyValue.kind === "strLit" ||
        (unobservable(keyValue) && !mayAssign(rightValue)),
    );
    override(target.argumentExpression, key);
    // The message names the key's value as the write evaluated it.
    if (key !== keyValue || message === null)
      message = keyMessage(messageHead(target), key, loc) ?? message;
  }
  // A value whose evaluation is unobservable may evaluate in the write
  // itself, after the element is tested.
  override(
    expr.right,
    held(rightValue, "%elementWriteValue", isSafeToRepeat(rightValue) || unobservable(rightValue)),
  );
  if (message === null) return null;
  return { stmts, present, message, overrides };
}

/** dereferencedElementWrite in value position (`f(xs[i]!.name = v)`). */
export function lowerDereferencedElementAssignment(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrExpr | null {
  const write = dereferencedElementWrite(lowerer, expr);
  if (write === null) return null;
  const loc = locOf(expr);
  const value = lowerer.withExpressionOverrides(write.overrides, () => lowerer.lowerExpr(expr));
  return {
    kind: "seqExpr",
    stmts: write.stmts,
    result: {
      kind: "ternary",
      cond: write.present,
      then: value,
      else_: nodeTypeError(write.message, value.type, loc),
      type: value.type,
      loc,
    },
    type: value.type,
    loc,
  };
}

/** Whether evaluating `e` has no effect and cannot throw: a discardable
 * expression, or the compiler's element-or-undefined read of one. */
function unobservable(e: IrExpr): boolean {
  if (e.kind === "call" && e.callee.startsWith("%arr.idxOr.")) return e.args.every(unobservable);
  return isSafeToDiscard(e);
}

/** Whether evaluating `e` can assign a binding or a field: it contains an
 * assignment, an increment, statements, a suspension, or a call that can
 * run program code (a library call only through a function it is given). */
function mayAssign(e: IrExpr): boolean {
  switch (e.kind) {
    case "call":
      // The compiler's element-or-undefined read and union narrows run no
      // program code.
      if (!e.callee.startsWith("%arr.idxOr.") && !e.callee.startsWith("%union.narrow."))
        return true;
      break;
    case "assignExpr":
    case "incDec":
    case "seqExpr":
    case "callValue":
    case "virtualCall":
    case "dynCall":
    case "dynInvoke":
    case "ffiCall":
    case "new":
    case "newValue":
    case "awaitExpr":
    case "awaitUnionExpr":
    case "yieldExpr":
      return true;
    case "closure":
      return false;
    case "libCall":
      if (e.args.some((arg) => arg.type.kind === "func")) return true;
      break;
  }
  return !everyExprChild(
    e,
    (child) => !mayAssign(child),
    () => false,
  );
}

/** Node's TypeError, thrown in place of a value of `type`. */
export function nodeTypeError(message: IrExpr, type: IrType, loc: SrcLoc): IrExpr {
  return {
    kind: "libCall",
    fn: "error.nodeThrow",
    args: [numLit(1, loc), strLit("", loc), message],
    type,
    loc,
  };
}

/** Whether `access` is the target of `=`. */
function isAssignmentTarget(access: ts.Expression): boolean {
  let outer: ts.Expression = access;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === outer &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/** A local, a number literal, or a field or record member read through a
 * local: reading it again has no effect and yields the same value. */
function plainProjection(e: IrExpr): boolean {
  if (e.kind === "varRef" || e.kind === "numLit") return true;
  return (e.kind === "fieldGet" || e.kind === "recordGet") && plainProjection(e.obj);
}

/** A number computed from plain reads, number literals and the lengths of
 * arrays read through them (`xs.length - 1`): evaluating it again, with
 * nothing in between, has no effect and yields the same value. An element
 * read through `xs[xs.length - 1]!` then evaluates its index twice instead
 * of holding it in a hidden local, and stays a borrowed element read. */
function repeatableIndex(e: IrExpr): boolean {
  if (e.type.kind !== "f64") return false;
  switch (e.kind) {
    case "numLit":
    case "varRef":
    case "fieldGet":
    case "recordGet":
      return plainProjection(e);
    case "bin":
      return repeatableIndex(e.left) && repeatableIndex(e.right);
    case "unary":
      return repeatableIndex(e.operand);
    case "arrIntrinsic":
      return e.method === "length" && e.args.length === 0 && plainProjection(e.receiver);
    default:
      return false;
  }
}

/** Node's TypeError message for a member access on undefined: reading the
 * member, or setting it when the access is the target of `=`. Null when
 * the key is not a name, a literal, or a plain read of a number or string
 * (which the message reads a second time). */
function memberAccessMessage(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.CallExpression,
): IrExpr | null {
  const head = messageHead(access);
  const loc = locOf(access);
  if (ts.isPropertyAccessExpression(access)) {
    if (ts.isPrivateIdentifier(access.name)) return null;
    return strLit(`${head}${access.name.text}')`, loc);
  }
  if (!ts.isElementAccessExpression(access)) return null;
  const key = runtimeOptionalElementKey(access.argumentExpression);
  if (key !== null) return strLit(`${head}${key}')`, loc);
  let keyNode = access.argumentExpression;
  while (ts.isParenthesizedExpression(keyNode)) keyNode = keyNode.expression;
  if (!ts.isIdentifier(keyNode)) return null;
  const keyType = lowerer.mapTypeOf(lowerer.typeOf(keyNode))?.kind;
  if (keyType !== "f64" && keyType !== "string") return null;
  const keyValue = lowerer.lowerExpr(keyNode);
  if (!isSafeToRepeat(keyValue) || keyValue.type.kind !== keyType) return null;
  return keyMessage(head, keyValue, loc);
}

/** The start of Node's TypeError message for a member access on undefined:
 * setting the member when the access is the target of `=`, else reading
 * it. */
function messageHead(access: ts.Expression): string {
  return isAssignmentTarget(access)
    ? "Cannot set properties of undefined (setting '"
    : "Cannot read properties of undefined (reading '";
}

/** Whether `access`'s key is typed a number or a string, which the message
 * can name from its value. */
function namedKey(lowerer: Lowerer, access: ts.ElementAccessExpression): boolean {
  const kind = lowerer.mapTypeOf(lowerer.typeOf(access.argumentExpression))?.kind;
  return kind === "f64" || kind === "string";
}

/** The message naming a key from its value (a number or a string), or null
 * for another type. */
function keyMessage(head: string, key: IrExpr, loc: SrcLoc): IrExpr | null {
  if (key.type.kind !== "f64" && key.type.kind !== "string") return null;
  const text: IrExpr =
    key.type.kind === "string" ? key : { kind: "toString", operand: key, type: STRING, loc };
  const concat = (left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "strConcat",
    left,
    right,
    type: STRING,
    loc,
  });
  return concat(concat(strLit(head, loc), text), strLit("')", loc));
}

/** A string array's element converted to a string: the element, or
 * "undefined" for a missing index or a hole. */
function stringElementOrUndefined(
  lowerer: Lowerer,
  read: ts.ElementAccessExpression,
  loc: SrcLoc,
): IrExpr | null {
  if (lowerer.mapTypeOf(lowerer.typeOf(read.argumentExpression))?.kind !== "f64") return null;
  const arr = lowerer.lowerExpr(read.expression);
  if (arr.type.kind !== "array" || arr.type.elem.kind !== "string") return null;
  const index = lowerer.lowerExprExpecting(read.argumentExpression, F64);
  const stmts: IrStmt[] = [];
  const held = (value: IrExpr, name: string): IrExpr => {
    const tmp = lowerer.declareHiddenLocal(name, value.type);
    stmts.push({ kind: "varDecl", localId: tmp.id, init: value, loc });
    return varRef(tmp.id, value.type, loc);
  };
  // An index that can assign can replace the array binding or field, so
  // the array is held before it, as JavaScript reads it first.
  const a = !mayAssign(index) && isSafeToRepeat(arr) ? arr : held(arr, "%elementArray");
  const i = isSafeToRepeat(index) ? index : held(index, "%elementIndex");
  const value: IrExpr = {
    kind: "ternary",
    cond: {
      kind: "bin",
      op: "===",
      left: { kind: "arrayState", arr: a, index: i, type: F64, loc },
      right: numLit(1, loc),
      type: BOOL,
      loc,
    },
    then: { kind: "arrayGet", arr: a, index: i, type: STRING, loc },
    else_: strLit("undefined", loc),
    type: STRING,
    loc,
  };
  return stmts.length === 0 ? value : { kind: "seqExpr", stmts, result: value, type: STRING, loc };
}

function isScalarArm(arm: IrType): boolean {
  return arm.kind === "f64" || arm.kind === "string" || arm.kind === "bool" || isUnitType(arm);
}

/** A union of numbers, strings, booleans, null and undefined with at least
 * one unit arm. */
function scalarUnion(lowerer: Lowerer, unionId: string): boolean {
  const arms = lowerer.unions.get(unionId)?.arms;
  return !!arms?.some(isUnitType) && arms.every(isScalarArm);
}

/** How the converting use of `x!` (see assertionOperand) reads it:
 * "number" where the use applies ToNumber, "string" where it converts the
 * value to a string (a template span, `+` with a string), "value" where the
 * consumer lowers the union itself (equality, truthiness, a comparison with
 * a string), null for other uses. */
/** Whether the asserted type of a dictionary read is a number, or a union of
 * a number with null and undefined: ToNumber has a value for every arm
 * (undefined and null both convert), so a numeric use can lower inline. */
function numericAssertionType(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "f64") return true;
  if (type.kind !== "union") return false;
  return (lowerer.unions.get(type.unionId)?.arms ?? []).every(
    (arm) => arm.kind === "f64" || isUnitType(arm),
  );
}

/** Whether `node` reads a checked-dynamic dictionary through its string
 * index signature (the read #4192 arms with an undefined arm), so a
 * surrounding non-null assertion keeps the runtime value for the consumer. */
function assertedDictionaryRead(lowerer: Lowerer, node: ts.Expression): boolean {
  return assertedDictionaryReadType(lowerer, node) !== null;
}

/** Whether the receiver of an asserted element read is a plain dictionary
 * (an object with an index signature) rather than an array, typed array or
 * string, whose reads keep their own asserted-read handling. */
function assertedDictionaryReceiverIsPlainDictionary(
  lowerer: Lowerer,
  node: ts.Expression,
): boolean {
  let read = node;
  while (ts.isParenthesizedExpression(read)) read = read.expression;
  if (!ts.isElementAccessExpression(read) && !ts.isPropertyAccessExpression(read)) return false;
  const receiverType = lowerer.typeOf(read.expression);
  if (lowerer.checker.isArrayType(receiverType)) return false;
  const kind = lowerer.mapTypeOf(receiverType)?.kind;
  return kind !== "bytes" && kind !== "string";
}

/** The declared index-signature value type of a dictionary read, or null
 * when `node` is not one. The runtime value may be absent (undefined) or the
 * index value's own null arm whatever the assertion claims. */
function assertedDictionaryReadType(lowerer: Lowerer, node: ts.Expression): IrType | null {
  let read = node;
  while (ts.isParenthesizedExpression(read)) read = read.expression;
  if (!ts.isElementAccessExpression(read) && !ts.isPropertyAccessExpression(read)) return null;
  return lowerer.dynIndexSignatureValueRead(read);
}

/** The callee of the call `expr` is an argument of, when it resolves to a
 * function or method the program declares (not a standard-library
 * signature). Such a call passes its argument through unchanged in Node, and
 * its parameter — even one declared `number` — can inspect the value
 * (Number.isNaN(n), String(n), typeof), so the read must not be converted
 * to NaN on the way in. Null for every other use. */
function programCalleeOf(lowerer: Lowerer, expr: ts.NonNullExpression): ts.Node | null {
  let outer: ts.Expression = expr;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  if (!ts.isCallExpression(parent) || !parent.arguments.nodes.includes(outer)) return null;
  return callableDeclOf(lowerer, parent.expression, 0);
}

/** The declaration a callee expression really calls: a function or method
 * the program declares, or null for a standard-library one. A local alias
 * (`const abs = Math.abs`, `const parse = parseInt`, `const { abs } = Math`)
 * resolves to the builtin it copies, so it is not mistaken for a program
 * function whose parameter could observe an undefined differently. */
function callableDeclOf(lowerer: Lowerer, callee: ts.Expression, depth: number): ts.Node | null {
  let node: ts.Expression = callee;
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertion(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  let decl: ts.Node | undefined;
  if (ts.isPropertyAccessExpression(node)) {
    // `Math.abs(...)` itself, or any member of a standard-library namespace.
    if (stdlibGlobalNameOf(lowerer, node.expression) !== null) return null;
    const symbol = lowerer.checker.getSymbolAtLocation(node.name);
    decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  } else if (ts.isIdentifier(node)) {
    if (lowerer.isStdlibGlobal(node, node.text)) return null;
    const symbol = lowerer.checker.getSymbolAtLocation(node);
    decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  } else if (ts.isElementAccessExpression(node)) {
    // `ops["read"]` names the same property as `ops.read`: a literal key
    // resolves the property through the receiver's type. A non-literal key
    // names no provable declaration.
    if (stdlibGlobalNameOf(lowerer, node.expression) !== null) return null;
    const key = node.argumentExpression;
    if (
      !ts.isStringLiteral(key) &&
      !ts.isNoSubstitutionTemplateLiteral(key) &&
      !ts.isNumericLiteral(key)
    )
      return null;
    const property = lowerer.checker.getPropertyOfType(
      lowerer.checker.getTypeAtLocation(node.expression),
      key.text,
    );
    decl = property?.valueDeclaration ?? property?.declarations?.[0];
  } else return null;
  if (decl === undefined || ts.getSourceFileOfNode(decl).isDeclarationFile) return null;
  if (depth < 4 && ts.isVariableDeclaration(decl) && decl.initializer !== undefined) {
    // The binding must still hold the initializer at the call. A `let`/`var`
    // a program reassigns (`let fn = Math.abs; fn = validator`) names
    // whatever it holds then, so only a binding nothing ever writes keeps
    // the initializer's classification; anything else is the program's own
    // callee and its number slot keeps refusing a missing value.
    const constBinding =
      ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & ts.NodeFlags.Const) !== 0;
    if (!constBinding) {
      const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
      if (symbol === undefined || !bindingNeverReassigned(lowerer.bindingScope(), symbol, decl))
        return decl;
    }
    let init: ts.Expression = decl.initializer;
    while (
      ts.isParenthesizedExpression(init) ||
      ts.isNonNullExpression(init) ||
      ts.isAsExpression(init) ||
      ts.isTypeAssertion(init) ||
      ts.isSatisfiesExpression(init)
    )
      init = init.expression;
    // A function literal the alias names is the program's own callee.
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return decl;
    if (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init))
      return callableDeclOf(lowerer, init, depth + 1);
    return decl;
  }
  // A numeric builtin stored in a const object literal's property
  // (`const ops = { abs: Math.abs }; ops.abs(x!)`): the property still names
  // the builtin while nothing writes it and the object never escapes.
  if (depth < 4 && ts.isPropertyAssignment(decl)) {
    const literal = decl.parent;
    if (
      ts.isObjectLiteralExpression(literal) &&
      ts.isIdentifier(decl.name) &&
      objectLiteralPropertyStable(lowerer, literal, decl.name.text)
    ) {
      let init: ts.Expression = decl.initializer;
      while (
        ts.isParenthesizedExpression(init) ||
        ts.isNonNullExpression(init) ||
        ts.isAsExpression(init) ||
        ts.isTypeAssertion(init) ||
        ts.isSatisfiesExpression(init)
      )
        init = init.expression;
      if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) return decl;
      if (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init))
        return callableDeclOf(lowerer, init, depth + 1);
    }
    return decl;
  }
  // `const { abs } = Math`: the binding copies a standard-library member.
  // A destructured `let` that is written later does not.
  if (depth < 4 && ts.isBindingElement(decl)) {
    const binding = decl.parent;
    const variable = binding?.parent;
    if (
      variable !== undefined &&
      ts.isVariableDeclaration(variable) &&
      variable.initializer !== undefined &&
      stdlibGlobalNameOf(lowerer, variable.initializer) !== null
    ) {
      const constBinding =
        ts.isVariableDeclarationList(variable.parent) &&
        (variable.parent.flags & ts.NodeFlags.Const) !== 0;
      if (constBinding) return null;
      const bindingName = decl.name;
      if (bindingName === undefined) return decl;
      const symbol = lowerer.checker.getSymbolAtLocation(bindingName);
      if (symbol !== undefined && bindingNeverReassigned(lowerer.bindingScope(), symbol, decl))
        return null;
      return decl;
    }
  }
  return decl;
}

/** Whether the object of a `const obj = { ... }` literal still holds
 * `propertyName` unchanged at the call: the binding is const (or never
 * written), the literal has no spread, the name is spelled once, and the
 * object is never written or let out of the scan's sight — see
 * objectBindingReadOnly. Conservative by construction: anything not proven
 * here leaves the callee program-defined. */
function objectLiteralPropertyStable(
  lowerer: Lowerer,
  literal: ts.ObjectLiteralExpression,
  propertyName: string,
): boolean {
  const variable = literal.parent;
  if (
    variable === undefined ||
    !ts.isVariableDeclaration(variable) ||
    !ts.isIdentifier(variable.name)
  )
    return false;
  const constBinding =
    ts.isVariableDeclarationList(variable.parent) &&
    (variable.parent.flags & ts.NodeFlags.Const) !== 0;
  const objectSymbol = lowerer.checker.getSymbolAtLocation(variable.name);
  if (objectSymbol === undefined) return false;
  if (!constBinding && !bindingNeverReassigned(lowerer.bindingScope(), objectSymbol, variable))
    return false;
  if (literal.properties.nodes.some(ts.isSpreadAssignment)) return false;
  const named = literal.properties.nodes.filter(
    (prop) =>
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === propertyName,
  );
  if (named.length !== 1 || !ts.isPropertyAssignment(named[0]!)) return false;
  return objectBindingReadOnly(lowerer, variable, objectSymbol, literal);
}

/** Whether every use of the object binding provably only reads one of its
 * properties, and nothing can write the object or let it escape. Structural,
 * not a catalogue of write forms: a use counts only when it is a property or
 * element access that is not a write target; every other use — an argument,
 * a spread, a return, a stored reference, a destructuring target, delete,
 * increment — leaves the object open. A method of the literal that mentions
 * `this` can write any property through its receiver, which the binding's
 * identifier uses cannot see, so it opens the object too. Cached per binding
 * symbol: a file with many calls through one literal walks it once. */
const objectReadOnlyScans = new WeakMap<ts.Symbol, boolean>();
function objectBindingReadOnly(
  lowerer: Lowerer,
  variable: ts.VariableDeclaration,
  objectSymbol: ts.Symbol,
  literal: ts.ObjectLiteralExpression,
): boolean {
  const cached = objectReadOnlyScans.get(objectSymbol);
  if (cached !== undefined) return cached;
  const result = ((): boolean => {
    if (!ts.isIdentifier(variable.name)) return false;
    if (literalMembersUseThis(literal)) return false;
    let readOnly = true;
    const visit = (node: ts.Node): void => {
      if (!readOnly) return;
      if (
        ts.isIdentifier(node) &&
        node !== variable.name &&
        node.text === variable.name.text &&
        lowerer.checker.getSymbolAtLocation(node) === objectSymbol &&
        !objectUseReadsProperty(node)
      ) {
        readOnly = false;
        return;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(ts.getSourceFileOfNode(variable), visit);
    return readOnly;
  })();
  objectReadOnlyScans.set(objectSymbol, result);
  return result;
}

/** Whether one use of the object binding is a property or element read that
 * writes nothing. Every other use is unprovable: the object may be written
 * through it or escape the scan's sight. */
function objectUseReadsProperty(ident: ts.Identifier): boolean {
  let outer: ts.Node = ident;
  let parent = outer.parent;
  while (parent !== undefined && ts.isParenthesizedExpression(parent)) {
    outer = parent;
    parent = outer.parent;
  }
  if (parent === undefined) return false;
  if (
    (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
    parent.expression === outer
  )
    return !isWrittenTarget(parent);
  return false;
}

/** Whether a member of the literal that receives the object as `this` — a
 * method, an accessor, or a function-valued property — mentions `this`. Such
 * a member can write any property through its receiver, and the binding's
 * identifier uses do not show it. An arrow does not bind `this`, so its
 * mentions are the enclosing scope's. */
function literalMembersUseThis(literal: ts.ObjectLiteralExpression): boolean {
  for (const member of literal.properties.nodes) {
    let holder: ts.Node | undefined;
    if (
      ts.isMethodDeclaration(member) ||
      ts.isGetAccessorDeclaration(member) ||
      ts.isSetAccessorDeclaration(member)
    )
      holder = member;
    else if (ts.isPropertyAssignment(member) && ts.isFunctionExpression(member.initializer))
      holder = member.initializer;
    if (holder === undefined) continue;
    let usesThis = false;
    const visit = (node: ts.Node): void => {
      if (usesThis) return;
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        usesThis = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(holder, visit);
    if (usesThis) return true;
  }
  return false;
}

/** Whether `node` is assigned to, deleted, incremented, or the target of a
 * destructuring pattern or a for-of/for-in head. An object or array literal
 * above it is a possible destructuring target (`({a: obj.x} = src)`,
 * `[obj.x] = [v]`). */
function isWrittenTarget(node: ts.Expression): boolean {
  let outer: ts.Node = node;
  let parent = outer.parent;
  while (parent !== undefined && ts.isParenthesizedExpression(parent)) {
    outer = parent;
    parent = outer.parent;
  }
  if (parent === undefined) return false;
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === outer &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return true;
  if (ts.isDeleteExpression(parent)) return true;
  if (
    (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
    (parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return true;
  if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === outer)
    return true;
  // A literal that holds this position is a write only when the literal is
  // itself a destructuring target: `({ read: ops.read } = src)` and
  // `[ops.read] = [fn]` write; `{ read: ops.read }` in a value position
  // reads.
  if (ts.isArrayLiteralExpression(parent)) return isPatternContainerTarget(parent);
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === outer &&
    ts.isObjectLiteralExpression(parent.parent)
  )
    return isPatternContainerTarget(parent.parent);
  return false;
}

/** Whether a literal holding a destructuring position is the target of an
 * assignment or a for-of/for-in head, possibly nested in another pattern
 * (`[a, { b: [c] }] = src`). */
function isPatternContainerTarget(container: ts.Expression): boolean {
  let outer: ts.Node = container;
  let parent = outer.parent;
  while (parent !== undefined && ts.isParenthesizedExpression(parent)) {
    outer = parent;
    parent = outer.parent;
  }
  if (parent === undefined) return false;
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === outer &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return true;
  if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === outer)
    return true;
  if (ts.isArrayLiteralExpression(parent)) return isPatternContainerTarget(parent);
  if (ts.isSpreadElement(parent) && ts.isArrayLiteralExpression(parent.parent))
    return isPatternContainerTarget(parent.parent);
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === outer &&
    ts.isObjectLiteralExpression(parent.parent)
  )
    return isPatternContainerTarget(parent.parent);
  return false;
}

/** How the consumer of a non-null asserted checked-dynamic dictionary read
 * observes it: "raw" keeps the runtime value (a missing key is undefined, so
 * String(x) is "undefined" and JSON.stringify answers undefined), "number"
 * coerces it with ToNumber (a missing key is NaN, a present number unboxes
 * in place). */
function assertedDictionaryReadUse(lowerer: Lowerer, expr: ts.NonNullExpression): "raw" | "number" {
  const use = convertingUseOf(lowerer, expr);
  if (use === "string" || use === "value") return "raw";
  let outer: ts.Expression = expr;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  // An object literal property holds the value itself: a missing read keeps
  // its undefined arm, so the record field widens and JSON drops it (or
  // typeof answers "undefined"), as Node does.
  if (ts.isPropertyAssignment(parent) && parent.initializer === outer) return "raw";
  if (ts.isShorthandPropertyAssignment(parent)) return "raw";
  // A binding holds the runtime value: a missing read keeps its undefined
  // arm, so a later typeof, string conversion or arithmetic observes
  // undefined as Node does instead of a NaN the declarator made.
  if (ts.isVariableDeclaration(parent) && parent.initializer === outer) return "raw";
  if (ts.isCallExpression(parent) && parent.arguments.nodes.includes(outer)) {
    const callee = parent.expression;
    if (
      ts.isIdentifier(callee) &&
      callee.text === "String" &&
      lowerer.isStdlibGlobal(callee, "String")
    )
      return "raw";
    if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "stringify" &&
      lowerer.isStdlibGlobal(callee.expression, "JSON")
    )
      return "raw";
    // The Number statics never coerce: Number.isNaN(undefined) is false, and
    // a NaN from ToNumber would answer true.
    if (
      ts.isPropertyAccessExpression(callee) &&
      lowerer.isStdlibGlobal(callee.expression, "Number")
    )
      return "raw";
    // A parameter of a function the program declares receives the value
    // itself: the callee's own checks see the missing key's undefined.
    if (programCalleeOf(lowerer, expr) !== null) return "raw";
    // A parameter typed unknown or any receives the value itself: a typeof
    // test through such a call must observe the undefined, not a number.
    const contextual = lowerer.checker.getContextualType(outer);
    if (contextual && (contextual.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) !== 0)
      return "raw";
  }
  return "number";
}

/** Whether the consumer of an asserted dictionary read applies a numeric
 * conversion itself: arithmetic and the numeric unary operators, Math.*
 * calls, or a parameter typed exactly number. A call argument in any other
 * slot — a string, object or boolean parameter, or a number | undefined
 * parameter that can hold the absence — keeps the read's union so the
 * slot's own coercion runs, as it did before the direct lowering; a string
 * slot must never receive a NaN and a slot that can hold undefined keeps
 * it. */
function numericDictionaryReadConsumer(lowerer: Lowerer, expr: ts.NonNullExpression): boolean {
  if (convertingUseOf(lowerer, expr) === "number") return true;
  let outer: ts.Expression = expr;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  if (!ts.isCallExpression(parent) || !parent.arguments.nodes.includes(outer)) return false;
  if (programCalleeOf(lowerer, expr) !== null) return false;
  const contextual = lowerer.checker.getContextualType(outer);
  if (contextual === undefined) return false;
  return lowerer.mapTypeOf(contextual)?.kind === "f64";
}

export function convertingUseOf(
  lowerer: Lowerer,
  expr: ts.NonNullExpression,
): "number" | "string" | "value" | null {
  let outer: ts.Expression = expr;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  if (ts.isTemplateSpan(parent)) return parent.expression === outer ? "string" : null;
  if (ts.isTypeOfExpression(parent)) return "value";
  if (ts.isPrefixUnaryExpression(parent)) {
    if (parent.operator === ts.SyntaxKind.ExclamationToken) return "value";
    return parent.operator === ts.SyntaxKind.MinusToken ||
      parent.operator === ts.SyntaxKind.PlusToken ||
      parent.operator === ts.SyntaxKind.TildeToken
      ? "number"
      : null;
  }
  if (ts.isCallExpression(parent) && parent.arguments.nodes.includes(outer)) {
    const callee = parent.expression;
    return ts.isPropertyAccessExpression(callee) &&
      stdlibGlobalNameOf(lowerer, callee.expression) === "Math"
      ? "number"
      : null;
  }
  if (!ts.isBinaryExpression(parent)) return null;
  const op = parent.operatorToken.kind;
  if (EQUALITY_OPERATORS.has(op)) return "value";
  const other = parent.left === outer ? parent.right : parent.left;
  const isString = (node: ts.Expression): boolean =>
    (lowerer.typeOf(node).flags & ts.TypeFlags.StringLike) !== 0;
  // With a string on either side, `+` concatenates and a comparison
  // compares strings. `undefined + 1` and `undefined + undefined` are NaN,
  // which a string-typed result cannot hold, so `+` takes the union only
  // with a string partner that is not itself asserted. A partner that may
  // hold a string or a number at run time (`any`, `unknown`) also gets the
  // union, and `+` decides between concatenation and addition when it runs.
  if (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.PlusEqualsToken) {
    if (op === ts.SyntaxKind.PlusEqualsToken && parent.right !== outer) return null;
    let partner = other;
    while (ts.isParenthesizedExpression(partner)) partner = partner.expression;
    if (isString(other)) return ts.isNonNullExpression(partner) ? null : "string";
    if (!numericPartner(lowerer.typeOf(other))) return "value";
    return isString(expr) ? null : "number";
  }
  if (RELATIONAL_OPERATORS.has(op)) return isString(other) || isString(expr) ? "value" : "number";
  if (NUMERIC_OPERATORS.has(op)) return "number";
  return NUMERIC_COMPOUNDS.has(op) && parent.right === outer ? "number" : null;
}

/** A `+` partner whose every value is a number, a boolean, null or
 * undefined: `+` adds with it. */
function numericPartner(type: ts.Type): boolean {
  const numeric =
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.Null |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Void;
  return (type.flags & ts.TypeFlags.Union) !== 0
    ? constituentTypes(type).every((part) => (part.flags & numeric) !== 0)
    : (type.flags & numeric) !== 0;
}

const EQUALITY_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

const RELATIONAL_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

const NUMERIC_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
]);

const NUMERIC_COMPOUNDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);

/** The TypeErrors Node throws when the operation consuming `expr!` (a
 * member read, a call) finds one of the union's other arms instead of
 * `target`, or null when that operation does not throw for them (the
 * stranded-value message applies). A call on a value of another arm throws
 * "<callee> is not a function" in V8's spelling of the callee, because `!`
 * is erased and the call itself throws. */
function assertedFailureMessages(
  lowerer: Lowerer,
  expr: ts.NonNullExpression,
  unionId: string,
  target: IrType,
): Set<string> | null {
  const arms = lowerer.unions.get(unionId)?.arms ?? [];
  const messages = new Set<string>();
  for (const found of arms) {
    if (typeEquals(found, target)) continue;
    const message = staleReadMessage(expr, found);
    if (message === null) return null;
    messages.add(message);
  }
  return messages.size > 0 ? messages : null;
}

/** Whether the use of `t[i]!` tells undefined from NaN: a converting use
 * that takes the value itself (see convertingUseOf), or a destination that
 * holds a missing element (see assertedElementKeepsUndefined) other than a
 * return, whose slot has the function's number type. */
export function assertedReadObservesUndefined(
  lowerer: Lowerer,
  node: ts.NonNullExpression,
): boolean {
  const use = convertingUseOf(lowerer, node);
  if (use === "value" || use === "string") return true;
  let outer: ts.Expression = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  const parent = outer.parent;
  if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === outer))
    return false;
  return assertedElementKeepsUndefined(lowerer, node);
}

export function runtimeOptionalAssertionErases(
  lowerer: Lowerer,
  expr: ts.Expression,
  inner: IrExpr,
  use: RuntimeOptionalUse | null,
): boolean {
  if (
    inner.type.kind !== "union" ||
    !use?.optional ||
    use.complex ||
    lowerer.armTag(inner.type.unionId, UNDEFINED_T) < 0
  )
    return false;
  const target = lowerer.mapTypeOf(lowerer.typeOf(expr));
  return (
    !!target && target.kind !== "union" && typeEquals(lowerer.stripUndefinedArm(inner.type), target)
  );
}

/** `a ?? b` — JS-exact nullish coalescing: ONLY null/undefined take the
 * default (0, "", and false do not), and the right side evaluates lazily.
 * On a unit-armed union left this is the `nullish` node (a runtime tag
 * test against the unit arms, docs/ir.md); the two lowered shapes follow
 * the checker's result type — pass-through (`(s: string | undefined) ??
 * t` with t also `string | undefined`) and narrowed (`s ?? "d"` → plain
 * string, the single non-unit arm). A left the checker types non-nullish
 * never takes the right side, so the whole expression folds to the left
 * value — dropping only the never-evaluated default, the same
 * trust-the-checker bet as lowerUnitComparison's static fold. Sub-union
 * results (several non-unit arms) and defaults that change the result
 * type are fenced with narrow-first hints. */
export function lowerNullishCoalesce(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr {
  // `a ?? b ?? c` is a left-nested AST. Lower its spine bottom-up so
  // long dispatch chains do not retain a full expression/binary lowering
  // frame per operand in a native compiler. The pair lowering still
  // decides each result layout and preserves the lazy right operand.
  const parents: ts.BinaryExpression[] = [];
  let first = expr;
  while (
    ts.isBinaryExpression(first.left) &&
    first.left.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    !lowerer.chainRecvByNode.has(first.left)
  ) {
    parents.push(first);
    first = first.left;
  }
  let result = lowerNullishPair(
    lowerer,
    first,
    first === expr ? loc : locOf(first),
    assertedPresenceOperand(lowerer, first.left),
  );
  for (let i = parents.length - 1; i >= 0; i--) {
    const parent = parents[i]!;
    result = lowerNullishPair(lowerer, parent, parent === expr ? loc : locOf(parent), result);
  }
  return result;
}

/** The left side of `??` (see lowerPresenceOperand). The absence probe
 * reads optional storage beneath erased assertions; a union assertion that
 * narrows a stored class arm still applies its checked class view, so
 * `(node.parent as Sub | undefined) ?? node` sees the asserted arm on both
 * sides of the default. */
function assertedPresenceOperand(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const probe = lowerAbsenceProbe(lowerer, node);
  // An unassigned deferred-init field takes the default too.
  if (probe === null)
    return (
      runtimeOptionalStorageOperand(lowerer, node) ??
      deferredSlotOr(lowerer, lowerer.lowerExpr(node))
    );
  const slot = lowerer.deferredFieldSlot(probe);
  if (slot) return slot;
  if (probe.type.kind !== "union" && probe.type.kind !== "object") return probe;
  let outer = node;
  while (ts.isParenthesizedExpression(outer)) outer = outer.expression;
  if (!ts.isAsExpression(outer) && !ts.isTypeAssertion(outer)) return probe;
  const target = lowerer.mapTypeOf(lowerer.checker.getTypeFromTypeNode(outer.type));
  if (target?.kind !== "union" || typeEquals(target, probe.type)) return probe;
  return checkedClassUnionAssertion(lowerer, probe, target, locOf(outer)) ?? probe;
}

/** The undefined-armed slot behind a checked deferred-init field read, or
 * the value itself (Lowerer.deferredFieldSlot). */
export function deferredSlotOr(lowerer: Lowerer, value: IrExpr): IrExpr {
  return lowerer.deferredFieldSlot(value) ?? value;
}

/** Test the original storage before projecting its present value. Both
 * branches are lazy, and an effectful receiver is evaluated exactly once.
 * Keeping the original tags matters when the checker has removed an arm
 * or the default changes the union's layout. */
export function nullishBranches(
  lowerer: Lowerer,
  left: IrExpr,
  leftType: IrType & { kind: "union" },
  arms: readonly IrType[],
  type: IrType,
  loc: SrcLoc,
  absent: () => IrExpr,
  present: (stable: IrExpr) => IrExpr,
): IrExpr {
  const stmts: IrStmt[] = [];
  let stable = left;
  if (!isSafeToRepeat(left)) {
    const local = lowerer.declareHiddenLocal("%nullish", leftType);
    stmts.push({ kind: "varDecl", localId: local.id, init: left, loc });
    stable = varRef(local.id, leftType, loc);
  }
  const unitTags = arms.flatMap((arm, tag) => (isUnitType(arm) ? [tag] : []));
  let test: IrExpr | null = null;
  for (const tag of unitTags) {
    const part: IrExpr = {
      kind: "unionIsTag",
      unionId: leftType.unionId,
      tag,
      negated: false,
      value: stable,
      type: BOOL,
      loc,
    };
    test =
      test === null
        ? part
        : { kind: "logical", op: "||", left: test, right: part, type: BOOL, loc };
  }
  if (test === null) throw new InternalCompilerError("nullish branch requires an absent arm");
  const result: IrExpr = {
    kind: "ternary",
    cond: test,
    then: absent(),
    else_: present(stable),
    type,
    loc,
  };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type, loc };
}

/** A CONDITION-position expression: the result is consumed as a bool
 * only, so `&&`/`||` descend recursively over ToBoolean'd operands —
 * JS-exact (`ToBoolean(a && b)` ≡ `ToBoolean(a) && ToBoolean(b)`), still
 * short-circuiting, and mixed operand kinds that have no VALUE
 * representation (`u && flag` — a union and a bool) test fine here. */
export function lowerCondition(lowerer: Lowerer, expr: ts.Expression): IrExpr {
  let e: ts.Expression = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  // `if (Object.setPrototypeOf)`: the feature test of transpiled Error
  // subclasses' prototype reset. Node always has it.
  if (
    ts.isPropertyAccessExpression(e) &&
    !e.questionDotToken &&
    e.name.text === "setPrototypeOf" &&
    lowerer.isStdlibGlobal(e.expression, "Object")
  )
    return { kind: "boolLit", value: true, type: BOOL, loc: locOf(e) };
  // `if (runtimeBuffer)` over an alias of the Buffer global (a
  // capability probe): Node always defines Buffer.
  if (lowerer.isStdlibGlobal(e, "Buffer"))
    return { kind: "boolLit", value: true, type: BOOL, loc: locOf(e) };
  if (ts.isPropertyAccessExpression(e)) {
    const presence = lowerPromiseThenPresence(lowerer, e, {
      kind: "boolLit",
      value: true,
      type: BOOL,
      loc: locOf(e),
    });
    if (presence !== null) return presence;
    if (isTimerMethodPresence(lowerer, e))
      return { kind: "boolLit", value: true, type: BOOL, loc: locOf(e) };
  }
  // Global detection (`typeof window < "u"`, `typeof self !==
  // "undefined" && …`): a condition whose typeof answers are static
  // folds, so the untaken arm never lowers (static-typeof.ts).
  const folded = staticCondition(lowerer, e);
  if (folded !== null) return { kind: "boolLit", value: folded, type: BOOL, loc: locOf(e) };
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const isAnd = op === ts.SyntaxKind.AmpersandAmpersandToken;
      const left = lowerer.lowerCondition(e.left);
      if (left.kind === "boolLit" && left.value !== isAnd) return left;
      // The right operand evaluates only when the left already answered
      // (true for &&, false for ||) — aliased-typeof narrows the left
      // PROVES under that polarity hold while it lowers (`type ===
      // 'string' && val.length > 0`, the ms entry shape).
      const runtimeOptionalLocal = isAnd ? runtimeOptionalLocalOf(lowerer, e.left) : null;
      const right = lowerer.narrowingAliases(aliasTypeofNarrows(lowerer, e.left, isAnd), () => {
        if (runtimeOptionalLocal === null) return lowerer.lowerCondition(e.right);
        lowerer.runtimeOptionalLocals.delete(lowerer.runtimeOptionalRootOf(runtimeOptionalLocal));
        try {
          return lowerer.lowerCondition(e.right);
        } finally {
          lowerer.runtimeOptionalLocals.add(lowerer.runtimeOptionalRootOf(runtimeOptionalLocal));
        }
      });
      if (left.kind === "boolLit") return right;
      return {
        kind: "logical",
        op: isAnd ? "&&" : "||",
        left,
        right,
        type: BOOL,
        loc: locOf(expr),
      };
    }
  }
  const value = lowerPresenceOperand(lowerer, expr);
  return (
    tryLowerIndexTruthiness(lowerer, value, expr, locOf(expr)) ?? lowerer.ensureBool(value, expr)
  );
}

/** `typeof (u as any).then` / `if ((u as Promise<T>).then)` over a
 * maybe-promise union `u` (the cast is erasure in JS): a promise arm has
 * the prototype's `then` function, and no data arm is thenable (the type
 * mapper's rule), so the union tag answers. Null for every other shape. */
function maybePromiseThenPresence(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  result: IrExpr,
): IrExpr | null {
  let receiver: ts.Expression = access.expression;
  let cast = false;
  for (;;) {
    if (ts.isParenthesizedExpression(receiver)) receiver = receiver.expression;
    else if (ts.isAsExpression(receiver) || ts.isTypeAssertion(receiver)) {
      receiver = receiver.expression;
      cast = true;
    } else break;
  }
  if (!cast) return null;
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(receiver));
  if (!mapped || !maybePromiseUnionOf(lowerer, mapped)) return null;
  const value = lowerer.lowerExpr(receiver);
  const mp = maybePromiseUnionOf(lowerer, value.type);
  if (!mp) return null;
  const loc = locOf(access);
  const absent: IrExpr =
    result.type.kind === "bool"
      ? { kind: "boolLit", value: false, type: BOOL, loc }
      : { kind: "strLit", value: "undefined", type: STRING, loc };
  return {
    kind: "ternary",
    cond: {
      kind: "unionIsTag",
      unionId: mp.def.id,
      tag: mp.promiseTag,
      negated: false,
      value,
      type: BOOL,
      loc,
    },
    then: result,
    else_: absent,
    type: result.type,
    loc,
  };
}

/** `if (t.unref)` over a Node timer handle: the guard libraries write for
 * runtimes whose timers lack the method (execa's kill timeout). Node's
 * Timeout and Immediate always have it. */
function isTimerMethodPresence(lowerer: Lowerer, access: ts.PropertyAccessExpression): boolean {
  if (access.questionDotToken || !ts.isIdentifier(access.expression)) return false;
  if (!["ref", "unref", "hasRef", "refresh"].includes(access.name.text)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(access.name);
  if (!symbol || !lowerer.isStdlibSymbol(symbol)) return false;
  const owner = lowerer.typeOf(access.expression).getSymbol();
  return owner !== undefined && ["Timeout", "Immediate"].includes(ts.symbolName(owner));
}

export function lowerPromiseThenPresence(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  result: IrExpr,
): IrExpr | null {
  if (access.name.text !== "then") return null;
  const maybePromise = maybePromiseThenPresence(lowerer, access, result);
  if (maybePromise !== null) return maybePromise;
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  const promiseType =
    mapped?.kind === "promise"
      ? mapped
      : mapped?.kind === "union"
        ? (() => {
            const arms = lowerer.unions.get(mapped.unionId)?.arms ?? [];
            const promises = arms.filter((arm): boolean => arm.kind === "promise");
            const promise = promises[0];
            return promises.length === 1 &&
              promise?.kind === "promise" &&
              arms.every((arm) => arm.kind === "promise" || isUnitType(arm))
              ? promise
              : null;
          })()
        : null;
  if (promiseType === null) return null;
  let receiver = lowerer.lowerExpr(access.expression);
  if (receiver.type.kind === "union" && access.questionDotToken) {
    const arms = lowerer.unions.get(receiver.type.unionId)?.arms ?? [];
    if (arms.every((arm) => arm.kind === "promise" || isUnitType(arm))) {
      return nullishBranches(
        lowerer,
        receiver,
        receiver.type,
        arms,
        result.type,
        locOf(access),
        () =>
          result.type.kind === "bool"
            ? { kind: "boolLit", value: false, type: BOOL, loc: result.loc }
            : { kind: "strLit", value: "undefined", type: STRING, loc: result.loc },
        () => result,
      );
    }
  }
  if (receiver.type.kind === "union") {
    const optional = lowerer.runtimeOptionalPropertyReceiver(
      access.expression,
      receiver,
      promiseType,
      access.name.text,
    );
    if (optional !== null) receiver = optional;
    else {
      const helper = lowerer.narrowedArmHelper(receiver.type.unionId, promiseType, receiver.loc);
      if (helper === null) return null;
      receiver = lowerer.checkedNarrowCall(helper, receiver, promiseType, receiver.loc);
    }
  }
  if (receiver.type.kind === "dyn") {
    // A specialized JS parameter can retain checked storage while JSDoc
    // describes a promise. Probe its actual value, preserving nullish
    // guards and own-property reads on ordinary thenable objects.
    const loc = locOf(access);
    const local = lowerer.declareHiddenLocal("%thenReceiver", DYN);
    const stable = varRef(local.id, DYN, loc);
    const member: IrExpr = {
      kind: "dynKeyGet",
      value: stable,
      key: { kind: "strLit", value: "then", type: STRING, loc },
      ...(access.questionDotToken ? { optional: true as const } : {}),
      type: DYN,
      loc,
    };
    const other: IrExpr =
      result.type.kind === "bool"
        ? { kind: "dynTest", test: "truthy", value: member, type: BOOL, loc }
        : { kind: "libCall", fn: "dyn.typeof", args: [member], type: STRING, loc };
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: local.id, init: receiver, loc }],
      result: {
        kind: "ternary",
        cond: { kind: "dynTest", test: "promise", value: stable, type: BOOL, loc },
        then: result,
        else_: other,
        type: result.type,
        loc,
      },
      type: result.type,
      loc,
    };
  }
  if (receiver.type.kind !== "promise") return null;
  if (isSafeToDiscard(receiver)) return result;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: receiver, loc: receiver.loc }],
    result,
    type: result.type,
    loc: result.loc,
  };
}

export function runtimeOptionalLocalOf(lowerer: Lowerer, node: ts.Expression): IrLocal | null {
  let expr = node;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  if (!ts.isIdentifier(expr)) return null;
  const local = lowerer.resolveLocal(expr);
  return local && lowerer.runtimeOptionalLocals.has(lowerer.runtimeOptionalRootOf(local))
    ? local
    : null;
}

/** JS ToBoolean: bool passes through; f64/string get a `toBool` wrapper
 * (falsy: 0, -0, NaN, ""); unions get the same wrapper answered by a
 * per-union interned helper (unit arms falsy; scalar/string arms by
 * value; ref arms always truthy). A `void`-typed operand reaches here
 * only where it is `undefined` at run time, so ToBoolean of it is false:
 * the operand evaluates once for its effects, as Node evaluates it. */
/** The statements that run `e` for its effects, for a unit-typed expression
 * whose answer a surrounding lowering keeps without evaluating it: a
 * sequence's own statements and, recursively, the effects of its result (a
 * nested `void` sequence is a sequence whose result is one). */
export function unitEffectStatements(e: IrExpr): IrStmt[] {
  if (e.kind === "seqExpr") return [...e.stmts, ...unitEffectStatements(e.result)];
  if (e.kind === "unitLit") return [];
  return [{ kind: "exprStmt", expr: e, loc: e.loc }];
}

export function ensureBool(lowerer: Lowerer, e: IrExpr, node: ts.Expression): IrExpr {
  if (e.type.kind === "bool") return e;
  if (e.type.kind === "f64" || e.type.kind === "string") {
    return { kind: "toBool", operand: e, type: BOOL, loc: e.loc };
  }
  if (e.type.kind === "bigint") {
    return { kind: "libCall", fn: "bigint.truthy", args: [e], type: BOOL, loc: e.loc };
  }
  if (e.type.kind === "dyn") {
    // ToBoolean over the checked-dynamic tree (`if (pkg)` on a JSON.parse result): every
    // dyn kind has a JS-exact answer — the truthy dynTest reads the kind
    // tag (plus the scalar payload for number/string).
    return { kind: "dynTest", test: "truthy", value: e, type: BOOL, loc: e.loc };
  }

  if (e.type.kind === "union") {
    lowerer.requireTruthyUnion(e.type.unionId, node);
    return { kind: "toBool", operand: e, type: BOOL, loc: e.loc };
  }
  if (REF_TRUTHY_KINDS.has(e.type.kind)) {
    // JS objects are ALWAYS truthy ([] and {} included) — the operand
    // still evaluates (side effects), the test is constant.
    return { kind: "toBool", operand: e, type: BOOL, loc: e.loc };
  }
  // Bare unit values (undefined/null literals, the capability-probe
  // reads that answer them): ToBoolean is constantly false. A sequence
  // still runs its effects (`Boolean(void f())` calls f), so only its
  // result folds.
  if (isUnitType(e.type)) {
    const folded: IrExpr = { kind: "boolLit", value: false, type: BOOL, loc: e.loc };
    const effects = unitEffectStatements(e);
    if (effects.length === 0) return folded;
    return { kind: "seqExpr", stmts: effects, result: folded, type: BOOL, loc: e.loc };
  }
  // A `void`-typed operand (ADMITTED `if (fn())` / `!fn()` in an unchecked
  // JavaScript source, tsc-codes.ts TS1345): the row admits only operands
  // that are `undefined` whenever they run (a call of a function whose body
  // returns no value), so Node's ToBoolean is false, and the operand still
  // runs once for its effects and any exception. Typed sources and every
  // other void-typed operand never reach this: TS1345 stops them at
  // preflight.
  if (e.type.kind === "void") {
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: e, loc: e.loc }],
      result: { kind: "boolLit", value: false, type: BOOL, loc: e.loc },
      type: BOOL,
      loc: e.loc,
    };
  }
  lowerer.badType(node, lowerer.typeOf(node));
}

export function requireTruthyUnion(lowerer: Lowerer, unionId: string, node: ts.Expression): void {
  const def = lowerer.unions.get(unionId);
  if (def && def.arms.every((a) => a.kind !== "dyn" && a.kind !== "caught")) return;
  lowerer.unsupported(
    "SC1090",
    node,
    `union-typed conditions with 'unknown' arms (${NARROW_FIRST})`,
  );
}

export function eqComparableUnion(lowerer: Lowerer, unionId: string): boolean {
  const def = lowerer.unions.get(unionId);
  return !!def && def.arms.every((a) => a.kind !== "dyn" && a.kind !== "caught");
}

/** Convert an undefined-armed numeric value at an arithmetic use. Ordinary
 * reads preserve their tagged value; JavaScript's ToNumber(undefined) is NaN,
 * so compounds and binary arithmetic use this checked one-time extraction. */
export function lowerOptionalNumber(
  lowerer: Lowerer,
  operand: IrExpr,
  loc: SrcLoc,
  narrowedNode?: ts.Expression,
): IrExpr {
  if (operand.type.kind !== "union" || lowerer.armTag(operand.type.unionId, UNDEFINED_T) < 0)
    return operand;
  const directNumber = lowerer.stripUndefinedArm(operand.type).kind === "f64";
  if (directNumber) {
    const scalarRead = tryLowerNumericIndexRead(lowerer, operand, loc);
    if (scalarRead) return scalarRead;
  }
  const checkerNumber =
    narrowedNode !== undefined && lowerer.mapTypeOf(lowerer.typeOf(narrowedNode))?.kind === "f64";
  if (!directNumber && (!checkerNumber || lowerer.armTag(operand.type.unionId, F64) < 0))
    return operand;
  const undefTag = lowerer.armTag(operand.type.unionId, UNDEFINED_T);
  const valueTag = lowerer.armTag(operand.type.unionId, F64);
  if (undefTag < 0 || valueTag < 0) return operand;
  const checked = directNumber ? null : lowerer.narrowedArmHelper(operand.type.unionId, F64, loc);
  if (!directNumber && !checked) return operand;
  let stable = operand;
  let prefix: IrStmt[] = [];
  if (!isSafeToRepeat(operand)) {
    const tmp = lowerer.declareHiddenLocal("%arith", operand.type);
    stable = varRef(tmp.id, operand.type, loc);
    prefix = [{ kind: "varDecl", localId: tmp.id, init: operand, loc }];
  }
  const value: IrExpr = {
    kind: "ternary",
    cond: {
      kind: "unionIsTag",
      unionId: operand.type.unionId,
      tag: undefTag,
      negated: false,
      value: stable,
      type: BOOL,
      loc,
    },
    then: { kind: "bin", op: "/", left: numLit(0, loc), right: numLit(0, loc), type: F64, loc },
    else_: checked
      ? { kind: "call", callee: checked, args: [stable], type: F64, loc }
      : {
          kind: "unionNarrow",
          unionId: operand.type.unionId,
          tag: valueTag,
          value: stable,
          type: F64,
          loc,
        },
    type: F64,
    loc,
  };
  return prefix.length === 0
    ? value
    : { kind: "seqExpr", stmts: prefix, result: value, type: F64, loc };
}

/** `lowerOptionalNumber`'s bigint twin: an `undefined`-armed BIGINT value at
 * a `++`/`--` use (`let sequence: bigint | undefined` read back after the
 * guard proved it present). JavaScript's ToNumeric(undefined) is NaN, which
 * a bigint slot has no representation for, so the payload is EXTRACTED with
 * the same checked helper a narrowed read uses: a value that is really
 * undefined there (only a lying assertion reaches it) throws the catchable
 * TypeError instead of yielding a number the checker says cannot appear.
 * Null when the operand is not an optional bigint the checker narrowed to
 * bigint — the caller keeps its refusal. */
export function lowerOptionalBigint(
  lowerer: Lowerer,
  operand: IrExpr,
  loc: SrcLoc,
  narrowedNode: ts.Expression,
): IrExpr | null {
  if (operand.type.kind !== "union") return null;
  const unionId = operand.type.unionId;
  const valueTag = lowerer.armTag(unionId, BIGINT_T);
  if (valueTag < 0 || lowerer.armTag(unionId, UNDEFINED_T) < 0) return null;
  if (lowerer.mapTypeOf(lowerer.typeOf(narrowedNode))?.kind !== "bigint") return null;
  const checked = lowerer.narrowedArmHelper(unionId, BIGINT_T, loc);
  if (checked) return { kind: "call", callee: checked, args: [operand], type: BIGINT_T, loc };
  return {
    kind: "unionNarrow",
    unionId,
    tag: valueTag,
    value: operand,
    type: BIGINT_T,
    loc,
  };
}

/** A numeric operand of an operator: the binary arithmetic and bitwise six
 * (and their ordering comparisons), unary `+`, `-` and `~`, and compound
 * assignment's read and right side. JavaScript applies ToNumber to a
 * `null`/`undefined` LITERAL — 0 and NaN — so the operand lowers to a
 * number literal, the form every other ToNumber fold already uses.
 *
 * Other numeric uses keep `lowerOptionalNumber`'s optional-union handling
 * alone, because their callers fold a unit literal themselves: a builtin's
 * ToNumber argument emits the same NaN, and an element key keeps its
 * property-key semantics (`a[null]` reads `a.null`, not `a[0]`). Only a
 * JavaScript source reaches this with a unit operand; TypeScript rejects the
 * position (TS18050) before any lowering runs.
 */
export function lowerOperatorNumber(
  lowerer: Lowerer,
  operand: IrExpr,
  loc: SrcLoc,
  narrowedNode?: ts.Expression,
): IrExpr {
  if (operand.kind === "unitLit") return numLit(operand.unit === "null" ? 0 : NaN, loc);
  return lowerOptionalNumber(lowerer, operand, loc, narrowedNode);
}

/** A number argument of a builtin that converts it with ToNumber (Math
 * functions, String.fromCharCode, the global isNaN/isFinite, DataView
 * offsets and values). ToNumber(undefined) is NaN, so a missing value — an
 * out-of-range read, a local or field holding one, or a hole — converts to
 * NaN instead of trusting the checker's number type. */
export function lowerToNumberArgument(lowerer: Lowerer, node: ts.Expression): IrExpr {
  const operand = numberOperand(lowerer, node);
  return operand.convert ? operand.convert(operand.value) : operand.value;
}

/** The ToNumber arguments of one call (the Math functions,
 * String.fromCharCode): Node evaluates every argument before it converts
 * any. When an argument's conversion can run program code (valueOf or
 * toString on a dynamic value) and a later argument follows, the arguments
 * evaluate into temporaries first and convert in order after. `lowerOther`
 * lowers an argument that takes no conversion (a spread's array), or returns
 * null for a ToNumber argument; with temporaries, such an array is copied
 * where it is evaluated, since JavaScript reads a spread's elements then,
 * before a later conversion's valueOf could change them. Returns the
 * temporaries' statements (empty when none are needed) and the converted
 * values. */
export function lowerToNumberArguments(
  lowerer: Lowerer,
  nodes: readonly ts.Expression[],
  lowerOther?: (node: ts.Expression) => IrExpr | null,
): { stmts: IrStmt[]; values: IrExpr[] } {
  const operands = nodes.map((node): NumberOperand => {
    const other = lowerOther?.(node);
    return other
      ? { value: other, convert: null, runsCode: false, spread: true }
      : numberOperand(lowerer, node);
  });
  const late = operands.slice(0, -1).some((operand) => operand.runsCode);
  if (!late) {
    const values = operands.map((o) => (o.convert ? o.convert(o.value) : o.value));
    return { stmts: [], values };
  }
  const stmts: IrStmt[] = [];
  const values = operands.map((operand) => {
    if (operand.value.kind === "numLit") return operand.value;
    const temp = lowerer.declareHiddenLocal("%numberArgument", operand.value.type);
    const loc = operand.value.loc;
    const init: IrExpr =
      operand.spread && operand.value.type.kind === "array"
        ? {
            kind: "arrIntrinsic",
            method: "slice",
            receiver: operand.value,
            args: [numLit(0, loc), numLit(Infinity, loc)],
            type: operand.value.type,
            loc,
          }
        : operand.value;
    stmts.push({ kind: "varDecl", localId: temp.id, init, loc });
    const read = varRef(temp.id, operand.value.type, loc);
    return operand.convert ? operand.convert(read) : read;
  });
  return { stmts, values };
}

/** An argument a ToNumber site lowers: its evaluated value and the
 * conversion that makes it a number (null when the value already is one).
 * `runsCode`: the conversion can call program code. `spread`: the value is
 * a spread's array (lowerToNumberArguments' `lowerOther`). */
interface NumberOperand {
  value: IrExpr;
  convert: ((value: IrExpr) => IrExpr) | null;
  runsCode: boolean;
  spread?: boolean;
}

function numberOperand(lowerer: Lowerer, node: ts.Expression): NumberOperand {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  const loc = locOf(inner);
  const number = (value: IrExpr): NumberOperand => ({ value, convert: null, runsCode: false });
  const dynToNumber = (value: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "dyn.toNumberCoerce",
    args: [value],
    type: F64,
    loc,
  });
  const isOptionalNumber = (value: IrExpr): boolean =>
    value.type.kind === "union" &&
    lowerer.armTag(value.type.unionId, UNDEFINED_T) >= 0 &&
    lowerer.stripUndefinedArm(value.type).kind === "f64";
  const optional = ts.isIdentifier(inner)
    ? runtimeOptionalStorageOperand(lowerer, inner)
    : ts.isElementAccessExpression(inner)
      ? lowerAbsenceProbe(lowerer, inner)
      : null;
  if (optional && isOptionalNumber(optional))
    return number(lowerOptionalNumber(lowerer, optional, loc, inner));
  // A conditional with number branches builds each branch as a number;
  // other branches box, and the value converts like any dynamic value.
  if (ts.isConditionalExpression(inner)) {
    const branch = (b: ts.Expression) => lowerer.mapTypeOf(lowerer.typeOf(b))?.kind;
    if (branch(inner.whenTrue) === "f64" && branch(inner.whenFalse) === "f64")
      return number(lowerer.lowerExprExpecting(node, F64));
    return { value: lowerer.lowerExprExpecting(node, DYN), convert: dynToNumber, runsCode: true };
  }
  const value = lowerer.lowerExpr(node);
  if (isOptionalNumber(value)) return number(lowerOptionalNumber(lowerer, value, loc, inner));
  // Other values convert with ToNumber: strings parse as numeric literals,
  // booleans and null are numbers, and checked-dynamic values call
  // valueOf/toString or throw Node's TypeError for a Symbol or BigInt.
  const num = (n: number): IrExpr => ({ kind: "numLit", value: n, type: F64, loc });
  const pure = (convert: (value: IrExpr) => IrExpr): NumberOperand => ({
    value,
    convert,
    runsCode: false,
  });
  switch (value.type.kind) {
    case "string":
      return pure((v) => ({ kind: "libCall", fn: "num.fromString", args: [v], type: F64, loc }));
    case "bool":
      return pure((v) => ({
        kind: "ternary",
        cond: v,
        then: num(1),
        else_: num(0),
        type: F64,
        loc,
      }));
    case "nullT":
      return pure((v) => defaultAfterUndefined(v, num(0)));
    case "undefinedT":
      return pure((v) => defaultAfterUndefined(v, num(NaN)));
    case "dyn":
      return { value, convert: dynToNumber, runsCode: true };
    case "union":
      if (lowerer.dynConvertible(value.type))
        return {
          value: lowerer.coerceToExpected(value, DYN),
          convert: dynToNumber,
          runsCode: true,
        };
      break;
  }
  return number(lowerer.coerceInto(node, value, F64));
}

/** The stored value of an identifier whose storage holds an undefined arm
 * that the checker's type at this use has dropped. An assignment from an
 * unchecked indexed read narrows the declared type even though the value
 * can be absent at runtime, so presence tests (`=== undefined`, `== null`,
 * truthiness, `??`, `typeof`) read the storage tag instead of trusting
 * that narrowing. A guard-proven use answers the same way at runtime. */
export function runtimeOptionalStorageOperand(
  lowerer: Lowerer,
  node: ts.Expression,
): IrExpr | null {
  let expr = node;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;
  // A CommonJS module member whose export the module may leave unassigned:
  // its slot holds the undefined arm even though the checker's type for the
  // import names none.
  if (
    ts.isPropertyAccessExpression(expr) &&
    expr.questionDotToken === undefined &&
    ts.isIdentifier(expr.name)
  ) {
    const storage = cjsRuntimeOptionalExportStorage(lowerer, expr);
    if (storage !== null) {
      const checked = lowerer.mapTypeOf(lowerer.typeOf(expr));
      if (
        checked === null ||
        (checked.kind === "union" && lowerer.armTag(checked.unionId, UNDEFINED_T) >= 0)
      )
        return null;
      return storage;
    }
  }
  if (!ts.isIdentifier(expr)) return null;
  // Only storage that can actually receive an absent value without the
  // checker seeing it qualifies; other declared-optional bindings keep the
  // checker's assignment and guard narrowing.
  const symbol = lowerer.resolveValueSymbol(expr);
  const local = lowerer.resolveLocal(expr);
  const global = local ? undefined : lowerer.globalOf(expr);
  const root = local ? lowerer.runtimeOptionalRootOf(local) : null;
  if (root && lowerer.runtimeOptionalStorageLocals.has(root)) {
    // These locals track guards: a branch that proved presence removes
    // the binding from the active set, and its reads stay narrowed. A
    // captured binding can be reassigned between calls, so a capture
    // never inherits a guard (the identifier read's own rule).
    const captured =
      local!.boxed === true ||
      (!!symbol && lowerer.ctx.captureBySymbol.get(symbol) === local) ||
      root !== local;
    if (!captured && !lowerer.runtimeOptionalLocals.has(root)) return null;
  } else if (
    !(symbol && lowerer.runtimeOptionalAssignedSymbols.has(symbol)) &&
    !(symbol && lowerer.runtimeOptionalBindingTypes.has(symbol)) &&
    !(global && lowerer.isRuntimeOptionalGlobal(global))
  )
    return null;
  const optional = lowerer.runtimeOptionalIdentifierValue(expr);
  if (optional === null) return null;
  const checked = lowerer.mapTypeOf(lowerer.typeOf(expr));
  if (
    checked === null ||
    (checked.kind === "union" && lowerer.armTag(checked.unionId, UNDEFINED_T) >= 0)
  )
    return null;
  return optional.value;
}

/** A presence-test operand: an absence-aware element or field read, an
 * identifier's runtime-optional storage, or the ordinary lowering. */
export function lowerPresenceOperand(lowerer: Lowerer, node: ts.Expression): IrExpr {
  // An unassigned deferred-init field observes its undefined slot too.
  return deferredSlotOr(
    lowerer,
    lowerAbsenceProbe(lowerer, node) ??
      runtimeOptionalStorageOperand(lowerer, node) ??
      lowerer.lowerExpr(node),
  );
}

/** A keyed read used only to observe absence (`if (map[k])`, or the left
 * side of `||`/`??`). JavaScript answers undefined for missing record keys
 * and array indices even when noUncheckedIndexedAccess is disabled. Keep
 * that value in an explicit union until the surrounding guard/default has
 * consumed it, including class-field and declared-only reads that otherwise
 * keep their typed storage. Assertions
 * around the read are erased here because this context handles the missing
 * arm instead of consuming it as the asserted type. */
export function lowerAbsenceProbe(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  let expr = node;
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isTypeAssertion(expr)
  ) {
    expr = expr.expression;
  }
  if (ts.isPropertyAccessExpression(expr)) {
    // Namespace members are bindings, not fields of a runtime namespace
    // object. Their ordinary read already preserves optional storage.
    if (!expr.questionDotToken && nsMemberIdentOf(lowerer, expr)) return null;
    // `ns.default` through a CommonJS namespace import is module.exports,
    // not a field of a runtime namespace object: its ordinary read (the
    // module's default-import value) already preserves optional storage.
    if (
      !expr.questionDotToken &&
      ts.isIdentifier(expr.name) &&
      expr.name.text === "default" &&
      cjsNamespaceImportDep(lowerer, expr.expression) !== null
    )
      return null;
    // The tail of an optional chain (`a?.b.c`) is absent when the chain
    // short-circuits: the chain's own lowering answers that undefined and
    // reads the field, with its absence, off a present receiver. A field
    // target here would read `.c` off the short-circuited `a?.b`.
    if (!expr.questionDotToken && hasOptionalChainGuard(expr.expression, lowerer)) return null;
    const target = lowerer.fieldTarget(expr);
    if (
      target?.container === "class" &&
      target.fieldType.kind === "union" &&
      lowerer.unions.get(target.fieldType.unionId)?.arms.some(isUnitType)
    ) {
      return lowerer.fieldGetExpr(target, locOf(expr), expr);
    }
    if (target?.container !== "recordOvf") return null;
    // A JS file-scope object-literal global is record-shaped to the
    // checker but stored in the checked-dynamic tree to preserve object
    // identity. Reuse the normal dyn-aware field read; constructing a
    // recordKeyGet here would give the validator a dyn receiver.
    if (target.obj.type.kind === "dyn") {
      return lowerer.fieldGetExpr(target, locOf(expr), expr);
    }
    if (
      target.fieldType.kind === "union" &&
      lowerer.armTag(target.fieldType.unionId, UNDEFINED_T) >= 0
    ) {
      return null;
    }
    const type = lowerer.withUndefinedArmOf(target.fieldType);
    if (!type) return null;
    return {
      kind: "recordKeyGet",
      obj: target.obj,
      shapeId: target.shapeId,
      key: { kind: "strLit", value: target.field, type: STRING, loc: locOf(expr) },
      overflowOnly: true,
      type,
      loc: locOf(expr),
    };
  }
  if (!ts.isElementAccessExpression(expr)) return null;

  const cachedModule = lowerRequireCacheElement(lowerer, expr);
  if (cachedModule) return cachedModule;

  const header = lowerer.lowerHttpHeadersElement(expr);
  if (header) return header;

  // A keyed read through a value HELD from process.env (`const env =
  // process.env; env[k] ?? fallback`) aliases the live table: the ordinary
  // lowering is getenv, whose `string | undefined` result already carries
  // the missing arm this probe reconstructs for record keys.
  if (heldEnvValueType(lowerer, expr.expression) !== null) return null;

  const receiverT = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (receiverT?.kind === "record") {
    const shape = lowerer.shapes.get(receiverT.shapeId);
    if (shape && !shape.tuple && shape.indexValue && shape.indexValue.kind !== "dyn") {
      return lowerer.lowerRecordKeyRead(expr, receiverT.shapeId, shape, true);
    }
    // A literal key the shape does not declare is absent from every value
    // (lowerRecordKeyRead answers undefined), whatever type the checker gave
    // the read. An optional chain keeps its own lowering, which reads a
    // nullish receiver as undefined instead of converting it.
    const literal = recordKeyLiteralText(expr.argumentExpression);
    if (
      !expr.questionDotToken &&
      !hasOptionalChainGuard(expr.expression) &&
      shape &&
      !shape.tuple &&
      !shape.indexValue &&
      literal !== null &&
      !OBJECT_PROTOTYPE_MEMBERS.has(literal) &&
      !shape.fields.some((field) => field.name === literal)
    ) {
      return lowerer.lowerRecordKeyRead(expr, receiverT.shapeId, shape, true);
    }
    return null;
  }
  // `m[2]` on a JavaScript `RegExpExecArray | null` that a previous
  // statement ruled non-null without narrowing it (jose's secs()).
  if (
    receiverT?.kind === "union" &&
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    !expr.questionDotToken &&
    !hasOptionalChainGuard(expr.expression)
  ) {
    const arms = lowerer.unions.get(receiverT.unionId)?.arms ?? [];
    const present = arms.filter((arm) => !isUnitType(arm));
    if (present.length !== 1 || present[0]!.kind !== "array") return null;
    const value = lowerer.lowerExpr(expr.expression);
    const index = lowerer.lowerExpr(expr.argumentExpression);
    if (index.type.kind !== "f64") return null;
    return lowerOptionalArrayIndexRead(lowerer, expr, value, index);
  }
  if (receiverT?.kind !== "array") return null;
  const arr = lowerer.lowerExpr(expr.expression);
  if (arr.type.kind !== "array") return null;
  const index = lowerer.lowerExpr(expr.argumentExpression);
  if (index.type.kind !== "f64") return null;
  return lowerSafeIndexRead(lowerer, arr, index, locOf(expr));
}

/** Can every value a dynamic key can reach (declared fields + the
 * overflow) surface as the read's result type? dyn results need
 * dyn-convertible fields (JSON-safe, with the undefined arm allowed at
 * the top — an optional field's undefined becomes the undefined dyn
 * value, exactly what the missing-key path produces); typed results need
 * each field to be the type itself or one of its arms, and the overflow
 * value to be the type or wrappable into it. */
export function recordKeyResultOk(lowerer: Lowerer, shape: IrRecordShape, type: IrType): boolean {
  const surfaces = (t: IrType): boolean =>
    typeEquals(t, type) ||
    (type.kind === "union" && lowerer.armTag(type.unionId, t) >= 0) ||
    exactUnionWidening(lowerer, t, type) ||
    (type.kind === "dyn" && lowerer.dynConvertible(t));
  if (!keyedRecordFields(shape).every((f) => surfaces(f.type))) return false;
  if (shape.indexValue) {
    if (type.kind === "dyn") return shape.indexValue.kind === "dyn";
    if (!surfaces(shape.indexValue)) return false;
  }
  return true;
}

export function exactUnionWidening(lowerer: Lowerer, from: IrType, to: IrType): boolean {
  if (from.kind !== "union" || to.kind !== "union") return false;
  const source = lowerer.unions.get(from.unionId);
  const target = lowerer.unions.get(to.unionId);
  return !!source && !!target && unionWideningTags(source.arms, target.arms) !== null;
}

/** `a[i] op= rhs` in statement position: a string array append becomes the
 * canonical `a[i] = a[i] + rhs` store (receiver and index saved first),
 * which the backend appends in place; other forms keep the value path. */
export function lowerElementCompoundStatement(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  op: CompoundOp,
): IrStmt {
  const lowered = lowerElementCompoundParts(lowerer, expr, op, true);
  if (lowered.stmts) return { kind: "block", body: lowered.stmts, loc: locOf(expr) };
  return { kind: "exprStmt", expr: lowered.expr!, loc: locOf(expr) };
}

/** The string a boxed property key names, when its type proves it names
 * one: a string, or an element of a `string[]` read without a bounds proof
 * (`keys[i]`, lowered as `string | undefined`). A keyed write or `in` probe
 * takes it as a string, without boxing it and coercing it back. A missing
 * element names the property "undefined", as ToPropertyKey spells it, and
 * the conversion has no effects, so it may run where the key is evaluated.
 * Null for every other key: it may hold a symbol, which is an identity and
 * not a name. */
export function stringPropertyKey(
  lowerer: Lowerer,
  boxedKey: IrExpr,
  node: ts.Expression,
): IrExpr | null {
  if (boxedKey.kind !== "dynFrom") return null;
  const key = boxedKey.value;
  if (key.type.kind === "string") return key;
  return lowerer.runtimeOptionalWidening(key.type, STRING) !== null
    ? lowerer.ensureString(key, node)
    : null;
}

/** The reference of a checked member write, evaluated ahead of the value
 * it will take: the receiver and the key are held in temporaries (key
 * coercion waits for PutValue), and `store` writes a checked-dynamic value
 * through them. Shared by the member assignment and by a destructuring
 * assignment's member targets, so both make the same write. */
export function dynMemberReference(
  lowerer: Lowerer,
  target: ts.ElementAccessExpression | ts.PropertyAccessExpression,
  recv: IrExpr,
  loc: SrcLoc,
): { stmts: IrStmt[]; store: (stored: IrExpr) => IrStmt } {
  const receiver = lowerer.declareHiddenLocal("%setReceiver", DYN);
  const boxedKey = ts.isElementAccessExpression(target)
    ? lowerer.lowerExprExpecting(target.argumentExpression, DYN)
    : lowerer.coerceToExpected({ kind: "strLit", value: target.name.text, type: STRING, loc }, DYN);
  // A key that is a string before boxing is its own property key: the
  // write takes it as a string, without boxing it and coercing it back.
  const namedKey = ts.isElementAccessExpression(target)
    ? stringPropertyKey(lowerer, boxedKey, target.argumentExpression)
    : null;
  const stringKey = namedKey !== null;
  const keyValue = namedKey ?? boxedKey;
  // A key that names a string by conversion marks its write (the libCall's
  // namedKey); a key typed `string` makes the write it always made.
  const converted = stringKey && boxedKey.kind === "dynFrom" && namedKey !== boxedKey.value;
  const key = lowerer.declareHiddenLocal("%setKey", stringKey ? STRING : DYN);
  return {
    stmts: [
      { kind: "varDecl", localId: receiver.id, init: recv, loc },
      { kind: "varDecl", localId: key.id, init: keyValue, loc },
    ],
    store: (stored) => ({
      kind: "exprStmt",
      expr: {
        kind: "libCall",
        fn: stringKey ? "dyn.keySet" : "dyn.keySetComputed",
        args: [
          varRef(receiver.id, DYN, loc),
          varRef(key.id, stringKey ? STRING : DYN, loc),
          stored,
        ],
        type: VOID,
        loc,
        ...(converted ? { namedKey: true as const } : {}),
      },
      loc,
    }),
  };
}

/** Checked member assignment evaluates the reference before its RHS and
 * yields the original assigned value, including in a chained assignment. */
export function lowerDynMemberAssignment(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  recv: IrExpr,
): IrExpr {
  const loc = locOf(expr);
  const target = expr.left as ts.ElementAccessExpression | ts.PropertyAccessExpression;
  const reference = dynMemberReference(lowerer, target, recv, loc);
  // In UNCHECKED JavaScript the stored value is whatever the program
  // computed, and a checked-dynamic member slot holds it unconverted: build
  // it AT that destination. Lowering it without one takes the checker's
  // static type and converts on the way in (`q.callbacks = [updateLane]`
  // with a reused var holding a callback throws "expected number at $, got
  // function" — react-dom's processUpdateQueue), where Node stores it.
  // TypeScript and checked JavaScript keep their destination conversion:
  // the checker's type there is the program's contract, not a hint.
  const uncheckedJs =
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    !lowerer.checkedJsFile(ts.getSourceFileOfNode(expr));
  const raw = uncheckedJs
    ? lowerer.lowerExprExpecting(expr.right, DYN)
    : lowerer.lowerExpr(expr.right);
  const value: IrExpr =
    raw.type.kind === "void"
      ? {
          kind: "seqExpr",
          stmts: [{ kind: "exprStmt", expr: raw, loc }],
          result: dynUndefinedExpr(loc),
          type: DYN,
          loc,
        }
      : isUnitType(raw.type)
        ? lowerer.coerceInto(expr.right, raw, DYN)
        : raw;
  const assigned = lowerer.declareHiddenLocal("%setValue", value.type);
  const result = varRef(assigned.id, value.type, loc);
  const stored = lowerer.coerceInto(expr.right, result, DYN);
  // Evaluate the reference before the RHS, but defer key coercion until
  // PutValue. Yield the RHS without rereading a setter-backed property.
  return {
    kind: "seqExpr",
    stmts: [
      ...reference.stmts,
      { kind: "varDecl", localId: assigned.id, init: value, loc },
      reference.store(stored),
    ],
    result,
    type: result.type,
    loc,
  };
}

/** `typeof` of a Node 24 Web-platform constructor global or one of its
 * static methods: "function", decided by name. The read has no effects.
 * Static methods answer by name because after a `typeof
 * globalThis.AbortSignal === "function" &&` guard the checker narrows a
 * fallback-typed receiver to never, hiding the member's declaration. */
export function constructorGlobalTypeof(lowerer: Lowerer, tested: ts.Expression): string | null {
  while (ts.isParenthesizedExpression(tested)) tested = tested.expression;
  const globalName = stdlibGlobalNameOf(lowerer, tested);
  if (globalName !== null && NODE_CONSTRUCTOR_GLOBALS.has(globalName)) return "function";
  if (!ts.isPropertyAccessExpression(tested) || tested.questionDotToken) return null;
  const owner = stdlibGlobalNameOf(lowerer, tested.expression);
  return owner !== null &&
    Object.hasOwn(NODE_CONSTRUCTOR_STATICS, owner) &&
    NODE_CONSTRUCTOR_STATICS[owner]!.includes(tested.name.text)
    ? "function"
    : null;
}

/** Static methods of Node 24's Web-platform constructor globals. */
const NODE_CONSTRUCTOR_STATICS: Readonly<Record<string, readonly string[]>> = {
  AbortSignal: ["abort", "any", "timeout"],
  Response: ["error", "json", "redirect"],
  URL: ["canParse", "createObjectURL", "parse", "revokeObjectURL"],
};

/** Node 24's Web-platform constructor globals: `typeof` answers
 * "function" for each. */
const NODE_CONSTRUCTOR_GLOBALS: ReadonlySet<string> = new Set([
  "AbortController",
  "AbortSignal",
  "Blob",
  "BroadcastChannel",
  "CloseEvent",
  "CompressionStream",
  "CustomEvent",
  "DecompressionStream",
  "DOMException",
  "Event",
  "EventTarget",
  "File",
  "FormData",
  "Headers",
  "MessageChannel",
  "MessageEvent",
  "MessagePort",
  "ReadableStream",
  "Request",
  "Response",
  "TextDecoder",
  "TextEncoder",
  "TransformStream",
  "URL",
  "URLSearchParams",
  "WebSocket",
  "WritableStream",
]);

/** An operand of `+` with a string: ToString of ToPrimitive with the
 * default hint, which tries a class instance's valueOf before toString. */
export function concatOperand(lowerer: Lowerer, e: IrExpr, node: ts.Node): IrExpr {
  // `+` converts an object with ToPrimitive's default hint, which tries
  // valueOf before toString: a linked copy or a record with a kept source
  // adds as its source does (record-links.ts).
  if (
    e.type.kind === "record" &&
    recordMayKeepSource(lowerer, e.type) &&
    lowerer.shapes
      .get(e.type.shapeId)
      ?.fields.every((f) => f.name !== "toString" && f.name !== "valueOf") === true &&
    nullProtoRecordShape(lowerer, e.type) === null
  )
    return recordStringCall(lowerer, e, "primitive", e.loc, "toString");
  return (
    classToStringConversion(lowerer, e, "default", node) ??
    classUnionToString(lowerer, e, "default", node) ??
    lowerer.ensureString(e, node, "default")
  );
}

/** `new String(x)` (stdlib provenance, ≤1 argument) in a ToString
 * position: the wrapper's only distinguishers are typeof and identity —
 * neither is observable where the value immediately stringifies — so the
 * span lowers as the argument's own ToString (`new String()` is "").
 * Every other position keeps the wrapper-object constructor fence. */
export function stringWrapperToString(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  let e = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (!ts.isNewExpression(e) || !ts.isIdentifier(e.expression)) return null;
  const symbol = lowerer.resolveValueSymbol(e.expression);
  if (symbol === null || ts.symbolName(symbol) !== "String" || !lowerer.isStdlibSymbol(symbol))
    return null;
  const args = e.arguments?.nodes ?? [];
  if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
  if (args.length === 0) return { kind: "strLit", value: "", type: STRING, loc: locOf(e) };
  const undefinedArg = lowerStaticallyUndefinedArgument(lowerer, args[0]!);
  if (undefinedArg)
    return defaultAfterUndefined(undefinedArg, {
      kind: "strLit",
      value: "undefined",
      type: STRING,
      loc: locOf(e),
    });
  return (
    lowerer.caughtToString(args[0]!) ??
    coerceStringSearchValue(lowerer, lowerer.lowerExpr(args[0]!), args[0]!, locOf(e))
  );
}

export function lowerTemplate(lowerer: Lowerer, expr: ts.TemplateExpression): IrExpr {
  const loc = locOf(expr);
  const pieces: IrExpr[] = [];
  if (expr.head.text !== "") {
    pieces.push({ kind: "strLit", value: expr.head.text, type: STRING, loc });
  }
  for (const span of expr.templateSpans.nodes) {
    pieces.push(
      stringWrapperToString(lowerer, span.expression) ??
        lowerer.caughtToString(span.expression) ??
        lowerer.ensureString(lowerer.lowerExpr(span.expression), span.expression),
    );
    if (span.literal.text !== "") {
      pieces.push({
        kind: "strLit",
        value: span.literal.text,
        type: STRING,
        loc: locOf(span.literal),
      });
    }
  }
  if (pieces.length === 0) return { kind: "strLit", value: "", type: STRING, loc };
  return pieces.reduce((acc, p) => ({ kind: "strConcat", left: acc, right: p, type: STRING, loc }));
}

const BIGINT_COMPOUND = {
  "+": "bigint.add",
  "-": "bigint.sub",
  "*": "bigint.mul",
  "/": "bigint.div",
  "%": "bigint.mod",
  "**": "bigint.pow",
  "&": "bigint.and",
  "|": "bigint.or",
  "^": "bigint.xor",
  "<<": "bigint.shl",
  ">>": "bigint.shr",
} as const;

/** `old op= rhs` over two bigints: the binary operator's libCall. Null
 * for other operand types (and `>>>`, which BigInt does not have). */
export function bigintCompoundValue(
  op: CompoundOp,
  left: IrExpr,
  right: IrExpr,
  loc: SrcLoc,
): IrExpr | null {
  if (left.type.kind !== "bigint" || right.type.kind !== "bigint" || op === ">>>") return null;
  return { kind: "libCall", fn: BIGINT_COMPOUND[op], args: [left, right], type: BIGINT_T, loc };
}

/** The runtime operator of a compound assignment over two checked-dynamic
 * operands (Node's ToPrimitive/ToNumeric order lives in the runtime). */
export function dynCompoundValue(op: CompoundOp, left: IrExpr, right: IrExpr, loc: SrcLoc): IrExpr {
  const numeric = ["-", "*", "/", "%", "**"].includes(op);
  return {
    kind: "libCall",
    fn: op === "+" ? "dyn.add" : numeric ? "dyn.arithmetic" : "dyn.bitwise",
    args: op === "+" ? [left, right] : [left, right, strLit(op, loc)],
    type: DYN,
    loc,
  };
}

/** An operand type in an SC1043 message: checked-dynamic values (`any`,
 * `unknown`) are "untyped", everything else its quoted type. */
function operandText(lowerer: Lowerer, t: IrType): string {
  return t.kind === "dyn" ? "untyped" : `'${lowerer.fmt(t)}'`;
}

/** SC1043 for a compound assignment whose operand types have no lowering,
 * naming the operator and both types rather than the comparison wording. */
export function compoundUnsupported(
  lowerer: Lowerer,
  node: ts.Node,
  op: CompoundOp,
  target: IrType,
  value: IrType,
): never {
  lowerer.unsupported(
    "SC1043",
    node,
    `compound '${op}=' assignments of ${operandText(lowerer, value)} values to ${operandText(lowerer, target)} targets`,
  );
}

/** SC1043 for an arithmetic, unary or update operator whose operand types
 * have no lowering (comparisons keep the registry wording). */
export function operatorUnsupported(
  lowerer: Lowerer,
  node: ts.Node,
  op: string,
  operands: readonly IrType[],
): never {
  const [first, second] = operands;
  lowerer.unsupported(
    "SC1043",
    node,
    second === undefined
      ? `'${op}' operations on ${operandText(lowerer, first!)} values`
      : `'${op}' operations on ${operandText(lowerer, first!)} and ${operandText(lowerer, second)} values`,
  );
}

/** The %Error-rooted object type inside a checker type, or null: the
 * direct mapping when it IS one, else the first mappable %Error-rooted
 * constituent of an intersection (`Error & Record<"code", unknown>` —
 * what `err instanceof Error && "code" in err` narrows a catch binding
 * to; the refinement parts are type-level decoration, the VALUE is the
 * error object). */
export function errorRootedObjectOf(lowerer: Lowerer, t: ts.Type): IrType | null {
  const rooted = (m: IrType | null): m is IrType & { kind: "object" } => {
    if (m?.kind !== "object") return false;
    let info = lowerer.classes.get(m.className) ?? null;
    while (info && info.base) info = info.base;
    return info?.def.name === "%Error";
  };
  const direct = lowerer.mapTypeOf(t);
  if (rooted(direct)) return direct;
  if (t.isIntersectionType()) {
    for (const part of ts.constituentTypes(t)) {
      const m = lowerer.mapTypeOf(part);
      if (rooted(m)) return m;
    }
  }
  return null;
}

/** `typeof e === "lit"` / `typeof e !== "lit"` where e is a catch
 * binding. "string", "number", "boolean" and "object" are the runtime kind
 * test over the snapshot's tag; "undefined", "function", "bigint" and
 * "symbol" are asked of the checked-dynamic value the binding holds. Null
 * when neither side is a typeof over a catch binding compared with a
 * string literal (not this pattern). */
export function lowerCaughtTypeofTest(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
  loc: SrcLoc,
): IrExpr | null {
  const negated = expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken;
  for (const [a, b] of operandPairs(expr)) {
    if (!ts.isTypeOfExpression(a)) continue;
    const local = lowerer.caughtLocalOf(a.expression);
    if (!local) continue;
    // A comparison with a computed string compares the ordinary `typeof`
    // value, as it does for every other operand.
    if (!ts.isStringLiteral(b)) continue;
    const ref: IrExpr = { kind: "varRef", localId: local.id, type: CAUGHT, loc };
    if (b.text === "string" || b.text === "number" || b.text === "boolean" || b.text === "object") {
      return {
        kind: "caughtTest",
        value: ref,
        test: b.text,
        ...(negated ? { negated: true } : {}),
        type: BOOL,
        loc,
      };
    }
    // The kinds the snapshot's tag does not tell apart are asked of the
    // value the binding holds, exactly as for an `unknown` value
    // (lowerDynTypeofTest).
    if (
      b.text === "undefined" ||
      b.text === "function" ||
      b.text === "bigint" ||
      b.text === "symbol"
    ) {
      return {
        kind: "dynTest",
        test: b.text,
        ...(negated ? { negated: true as const } : {}),
        value: { kind: "caughtToDyn", value: ref, type: DYN, loc },
        type: BOOL,
        loc,
      };
    }
    lowerer.unsupported(
      "SC1090",
      b,
      `'typeof' catch-binding tests against "${b.text}" ('typeof' answers "string", "number", "boolean", "object", "undefined", "function", "bigint" or "symbol")`,
    );
  }
  return null;
}

/** Whether values of `type` are JavaScript functions kept in a `%call`
 * slot: a function with members (a hybrid record), or an instance of a
 * class whose merged interface carries a call signature. The slot is how
 * the value is called (hybridCallUnwrap); to `typeof` it is a function. */
export function hasCallSlot(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "object")
    return lowerer.classes.get(type.className)?.fields.get("%call")?.kind === "func";
  if (type.kind === "record")
    return (
      lowerer.shapes
        .get(type.shapeId)
        ?.fields.some((f) => f.name === "%call" && f.type.kind === "func") === true
    );
  return false;
}

/** typeofAnswer for a lowerer's types: a value with a `%call` slot is a
 * function, whatever its representation. */
export function typeofAnswerOf(lowerer: Lowerer): (arm: IrType) => string | null {
  return (arm) => (hasCallSlot(lowerer, arm) ? "function" : typeofAnswer(arm));
}

export function typeofAnswer(arm: IrType): string | null {
  switch (arm.kind) {
    case "f64":
      return "number";
    case "string":
      return "string";
    case "bool":
      return "boolean";
    case "undefinedT":
      return "undefined";
    case "func":
      return "function";
    case "symbol":
      return "symbol";
    case "bigint":
      return "bigint";
    case "nullT":
    case "array":
    case "map":
    case "set":
    case "generator":
    case "regex":
    case "date":
    case "bytes":
    case "url":
    case "searchParams":
    case "stats":
    case "bigintStats":
    case "fileHandle":
    case "dir":
    case "spawnRes":
    case "child":
    case "netServer":
    case "netSocket":
    case "httpReq":
    case "httpRes":
    case "httpClientReq":
    case "secureCtx":
    case "fsWatcher":
    case "statWatcher":
    case "cryptoHash":
    case "cryptoHmac":
    case "childStream":
    case "childWriter":
    case "procStream":
    case "object":
    case "record":
    case "promise":
      return "object";
    default:
      return null;
  }
}

/** ALIASED-TYPEOF narrowing (npm-static JS): the narrows a condition
 * PROVES about typeof-aliased operands when it evaluates to `polarity` —
 * ms's `var type = typeof val; if (type === 'string' && val.length > 0)`
 * shape, which tsc narrows only for CONST aliases. The walk follows the
 * checker's own condition structure: parens, `!`, `&&` under true, `||`
 * under false, and ===/!== leaves against string literals. A leaf
 * qualifies when the alias is a never-reassigned var/let/const local
 * initialized `typeof <param>`, the operand is a never-written
 * identifier PARAMETER of a function containing the test (so `typeof
 * val` is a post-entry constant and the alias can never be stale — the
 * condition itself still lowers as the plain string comparison), the
 * operand's type maps to a union whose arms all have static typeof
 * answers, and EXACTLY ONE arm answers the literal. The result feeds
 * lowerer.narrowingAliases: branch-scoped typeOf overrides, bridged by
 * maybeNarrow's ordinary unionNarrow. */
export function aliasTypeofNarrows(
  lowerer: Lowerer,
  cond: ts.Expression,
  polarity: boolean,
): { sym: ts.Symbol; tsArm: ts.Type }[] {
  const out: { sym: ts.Symbol; tsArm: ts.Type }[] = [];
  const walk = (e0: ts.Expression, pol: boolean): void => {
    const e = withoutParentheses(e0);
    if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
      walk(e.operand, !pol);
      return;
    }
    if (!ts.isBinaryExpression(e)) return;
    const k = e.operatorToken.kind;
    if (k === ts.SyntaxKind.AmpersandAmpersandToken && pol) {
      walk(e.left, true);
      walk(e.right, true);
      return;
    }
    if (k === ts.SyntaxKind.BarBarToken && !pol) {
      walk(e.left, false);
      walk(e.right, false);
      return;
    }
    const positive =
      (k === ts.SyntaxKind.EqualsEqualsEqualsToken && pol) ||
      (k === ts.SyntaxKind.ExclamationEqualsEqualsToken && !pol);
    if (!positive) return;
    const leaf = aliasTypeofArmOf(lowerer, e, withoutParentheses);
    if (leaf) out.push(leaf);
  };
  if (implicitMonoFile(ts.getSourceFileOfNode(cond))) walk(cond, polarity);
  return out;
}

/** Visit both operand orders while keeping the sequence an array of pairs. */
export function operandPairs(expr: ts.BinaryExpression): [ts.Expression, ts.Expression][] {
  return [
    [expr.left, expr.right],
    [expr.right, expr.left],
  ];
}

/** One ===/!== leaf of aliasTypeofNarrows — the qualification battery. */
function aliasTypeofArmOf(
  lowerer: Lowerer,
  e: ts.BinaryExpression,
  strip: (x: ts.Expression) => ts.Expression,
): { sym: ts.Symbol; tsArm: ts.Type } | null {
  for (const [a0, b] of operandPairs(e)) {
    if (!ts.isStringLiteral(b)) continue;
    const a = strip(a0);
    if (!ts.isIdentifier(a)) continue;
    const aliasSym = lowerer.resolveValueSymbol(a);
    const aliasDecl = aliasSym ? aliasSym.valueDeclaration : undefined;
    if (
      !aliasSym ||
      !aliasDecl ||
      !ts.isVariableDeclaration(aliasDecl) ||
      aliasDecl.initializer === undefined
    )
      continue;
    const init = strip(aliasDecl.initializer);
    if (!ts.isTypeOfExpression(init)) continue;
    const opnd = strip(init.expression);
    if (!ts.isIdentifier(opnd)) continue;
    if (!bindingNeverReassigned(lowerer.bindingScope(), aliasSym, aliasDecl)) continue;
    const valSym = lowerer.resolveValueSymbol(opnd);
    const valDecl = valSym ? valSym.valueDeclaration : undefined;
    if (!valSym || !valDecl) continue;
    // v1: identifier PARAMETERS only — initialized at function entry,
    // before any alias can capture their typeof.
    if (!ts.isParameter(valDecl) || !ts.isIdentifier(valDecl.name)) continue;
    if (!bindingNeverReassigned(lowerer.bindingScope(), valSym, valDecl)) continue;
    const fn = valDecl.parent;
    if (fn === undefined || !(e.pos >= fn.pos && e.end <= fn.end)) continue;
    const valT = lowerer.typeOf(opnd); // override-aware: implicit bindings compose
    const mapped = lowerer.mapTypeOf(valT);
    if (mapped?.kind !== "union") continue;
    const def = lowerer.unions.get(mapped.unionId);
    const answers = def?.arms.map(typeofAnswerOf(lowerer));
    if (!def || !answers || !answers.every((s): s is string => s !== null)) continue;
    const tags = answers.flatMap((s, i) => (s === b.text ? [i] : []));
    if (tags.length !== 1) continue;
    const arm = def.arms[tags[0]!]!;
    // The checker-side arm: the union part whose (widened) mapping IS
    // the proven IR arm — what typeOf answers inside the branch.
    const parts = valT.isUnionType() ? ts.constituentTypes(valT) : [valT];
    const tsArm = parts.find((p) => {
      const m = lowerer.mapTypeOf(lowerer.checker.getBaseTypeOfLiteralType(p));
      return m !== null && typeEquals(m, arm);
    });
    if (!tsArm) continue;
    return { sym: valSym, tsArm: lowerer.checker.getBaseTypeOfLiteralType(tsArm) };
  }
  return null;
}

/** The names Node's ES-module loader copies off a CommonJS module that a
 * bundler rewrite spells as accessors (npmStaticLexerVisibleNames), with
 * their getters in that order; empty for every other module. */
function lexerVisibleAccessors(dep: ts.SourceFile): ts.GetAccessorDeclaration[] {
  const names = npmStaticLexerVisibleNames(dep.fileName);
  if (names.length === 0) return [];
  let table: ts.ObjectLiteralExpression | null = null;
  for (const stmt of dep.statements.nodes) {
    const cjs = cjsExportAssignmentOf(stmt);
    if (cjs?.kind === "table" && cjsExportDiscardReason(stmt) === null) {
      table = cjsExportTargetLiteral(cjs.expr.right, dep);
    }
  }
  if (table === null) return [];
  const getters = new Map<string, ts.GetAccessorDeclaration>();
  for (const p of table.properties.nodes) {
    if (ts.isGetAccessorDeclaration(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
      getters.set(p.name.text, p);
  }
  return names.flatMap((n) => {
    const g = getters.get(n);
    return g === undefined ? [] : [g];
  });
}

/** The module global holding the value an accessor export had when an
 * ES-module importer first linked its CommonJS module. */
export function cjsAccessorSnapshotOf(
  lowerer: Lowerer,
  getter: ts.GetAccessorDeclaration,
): { id: string; type: IrType } | null {
  const hit = lowerer.cjsAccessorSnapshots.get(getter);
  if (hit !== undefined) return hit;
  if (!lexerVisibleAccessors(ts.getSourceFileOfNode(getter)).includes(getter)) return null;
  const call = cjsAccessorCall(lowerer, getter, locOf(getter));
  return call === null ? null : cjsLinkSnapshot(lowerer, getter, call.type);
}

function cjsLinkSnapshot(
  lowerer: Lowerer,
  decl: ts.Node,
  type: IrType,
): { id: string; type: IrType } {
  const hit = lowerer.cjsAccessorSnapshots.get(decl);
  if (hit !== undefined) return hit;
  const at = locOf(decl);
  const snapshot = {
    id: keyedHelperName(lowerer, "%g.cjsSnapshot", `${at.file}:${at.start}:${at.end}`),
    type,
  };
  lowerer.globalsList.push({ id: snapshot.id, name: "%cjsSnapshot", type, mutable: true });
  lowerer.cjsAccessorSnapshots.set(decl, snapshot);
  return snapshot;
}

/** The export global and link-time snapshot of a CommonJS data export
 * that can change after its module initialized. ES-module import bindings
 * keep the value Node copied at link; stable exports alias the global. */
function cjsLinkedDataExport(
  lowerer: Lowerer,
  symbol: ts.Symbol,
): { global: IrGlobal; snapshot: { id: string; type: IrType } } | null {
  const decl = symbol.declarations[0];
  const global = lowerer.globalsBySymbol.get(symbol);
  if (
    decl === undefined ||
    global === undefined ||
    !isCjsJsFile(ts.getSourceFileOfNode(decl), lowerer.program) ||
    symbol.declarations.some(ts.isGetAccessorDeclaration) ||
    !cjsExportChangesAfterInit(lowerer, symbol)
  )
    return null;
  return { global, snapshot: cjsLinkSnapshot(lowerer, decl, global.type) };
}

/** The snapshot an ES-module import binding of a changing CommonJS data
 * export reads, or null when the binding aliases live storage. */
export function cjsImportedDataSnapshotOf(
  lowerer: Lowerer,
  ident: ts.Identifier,
): { id: string; type: IrType } | null {
  const raw = lowerer.checker.getSymbolAtLocation(ident);
  const binding = raw?.declarations[0];
  if (
    raw === undefined ||
    binding === undefined ||
    !(ts.isImportSpecifier(binding) || ts.isExportSpecifier(binding)) ||
    isCjsJsFile(ts.getSourceFileOfNode(binding), lowerer.program)
  )
    return null;
  return (
    cjsLinkedDataExport(
      lowerer,
      lowerer.aliasStorageSymbolOf(raw) ?? lowerer.checker.getAliasedSymbol(raw),
    )?.snapshot ?? null
  );
}

/** Per CommonJS module, the export names ES-module importers bind by name
 * (`import { n }`, `export { n } from`); null for `export *`, which binds
 * them all. Only those bindings read link-time copies. */
function esmBoundNamesOf(lowerer: Lowerer, dep: ts.SourceFile): ReadonlySet<string> | null {
  if (lowerer.cjsEsmBoundNames === null) {
    const bound = new Map<ts.SourceFile, Set<string> | null>();
    for (const sf of lowerer.fileTag.keys()) {
      if (sf.isDeclarationFile || isCjsJsFile(sf, lowerer.program)) continue;
      for (const { stmt, dep: target } of orderedImportsOf(lowerer.program, sf)) {
        if (target === null || !isCjsJsFile(target, lowerer.program)) continue;
        const clause = ts.isImportDeclaration(stmt)
          ? stmt.importClause?.namedBindings
          : ts.isExportDeclaration(stmt)
            ? stmt.exportClause
            : undefined;
        if (clause === undefined && ts.isImportDeclaration(stmt)) continue;
        if (clause === undefined || !(ts.isNamedImports(clause) || ts.isNamedExports(clause))) {
          bound.set(target, null);
          continue;
        }
        let names = bound.get(target);
        if (names === null) continue;
        if (names === undefined) bound.set(target, (names = new Set()));
        for (const e of clause.elements.nodes) names.add((e.propertyName ?? e.name).text);
      }
    }
    lowerer.cjsEsmBoundNames = bound;
  }
  const names = lowerer.cjsEsmBoundNames.get(dep);
  return names === undefined ? new Set() : names;
}

/** Node's ES-module loader reads every lexer-visible export of a CommonJS
 * module once, when an importer first links it, and the import bindings
 * keep those values. For the accessors a bundler rewrite introduced, the
 * importer's link point runs each getter once, in the lexer's order, and
 * stores the values its bindings read. Empty when the module has none. */
export function cjsAccessorSnapshotStores(
  lowerer: Lowerer,
  dep: ts.SourceFile,
  link: ts.Statement,
): IrStmt[] {
  const loc = locOf(link);
  const getters = lexerVisibleAccessors(dep);
  // A `module.exports = require("./lib")` wrapper links lib's exports.
  const moduleSym = lowerer.checker.getSymbolAtLocation(cjsNamespaceTargetOf(lowerer, dep) ?? dep);
  const bound = esmBoundNamesOf(lowerer, dep);
  let shared: string | null = null;
  const data: { global: IrGlobal; snapshot: { id: string; type: IrType } }[] = [];
  const exportedSymbols =
    moduleSym === undefined ? [] : lowerer.checker.getExportsOfModule(moduleSym);
  for (const exported of exportedSymbols) {
    if (bound !== null && !bound.has(ts.symbolName(exported))) continue;
    const symbol =
      exported.flags & ts.SymbolFlags.Alias
        ? (lowerer.aliasStorageSymbolOf(exported) ?? lowerer.checker.getAliasedSymbol(exported))
        : exported;
    const linked = cjsLinkedDataExport(lowerer, symbol);
    if (linked === null) continue;
    const first = lowerer.cjsLinkedDataModules.get(symbol);
    if (first === undefined) lowerer.cjsLinkedDataModules.set(symbol, dep);
    else if (first !== dep) shared ??= ts.symbolName(exported);
    data.push(linked);
  }
  // Node copies the export separately at each module's link; the bindings
  // here share one copy per export.
  if (shared !== null) {
    const before = lowerer.diags.length;
    try {
      lowerer.unsupported(
        "SC1090",
        link,
        `importing '${shared}', a CommonJS export that changes after it loads, through two different modules`,
      );
    } catch (error) {
      const fence = lowerer.deferToRuntimeFence(before, link, { kind: "statement" });
      if (fence === null) throw error;
      return [fence];
    }
  }
  if (getters.length === 0 && data.length === 0) return [];
  let readyId = lowerer.cjsSnapshotReady.get(dep);
  if (readyId === undefined) {
    readyId = keyedHelperName(lowerer, "%g.cjsSnapshotReady", dep.fileName);
    lowerer.globalsList.push({ id: readyId, name: "%cjsSnapshotReady", type: BOOL, mutable: true });
    lowerer.cjsSnapshotReady.set(dep, readyId);
  }
  const stores: IrStmt[] = [
    {
      kind: "assign",
      localId: readyId,
      value: { kind: "boolLit", value: true, type: BOOL, loc },
      loc,
    },
  ];
  for (const getter of getters) {
    const snapshot = cjsAccessorSnapshotOf(lowerer, getter);
    const call = cjsAccessorCall(lowerer, getter, loc);
    if (snapshot === null || call === null) return [];
    stores.push({ kind: "assign", localId: snapshot.id, value: call, loc });
  }
  for (const { global, snapshot } of data) {
    stores.push({
      kind: "assign",
      localId: snapshot.id,
      value: varRef(global.id, global.type, loc),
      loc,
    });
  }
  return [
    {
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: { kind: "varRef", localId: readyId, type: BOOL, loc },
        type: BOOL,
        loc,
      },
      then: stores,
      else_: null,
      loc,
    },
  ];
}

/** The interned lifted-getter call both accessor-read paths share. */
export function cjsAccessorValue(
  lowerer: Lowerer,
  accessor: ts.GetAccessorDeclaration | ts.SetAccessorDeclaration,
  loc: SrcLoc,
): IrExpr | null {
  let fn = lowerer.cjsAccessorFns.get(accessor);
  if (!fn) {
    const closure = lowerer.lowerLambda(accessor);
    if (closure.kind !== "closure" || closure.type.kind !== "func") return null; // defensive
    fn = { fnName: closure.fnName, type: closure.type };
    lowerer.cjsAccessorFns.set(accessor, fn);
  }
  // Lifted functions carry the closure ABI (an env parameter, even
  // capture-free) — the read calls through a zero-capture closure value,
  // the interned identity every lifted lambda uses.
  return {
    kind: "closure",
    fnName: fn.fnName,
    captures: [],
    type: fn.type,
    loc,
  };
}

export function cjsAccessorCall(
  lowerer: Lowerer,
  getter: ts.GetAccessorDeclaration,
  loc: SrcLoc,
): IrExpr | null {
  const closureVal = cjsAccessorValue(lowerer, getter, loc);
  if (closureVal === null || closureVal.type.kind !== "func") return null;
  return { kind: "callValue", callee: closureVal, args: [], type: closureVal.type.ret, loc };
}

/** A read of a catch binding — the caught analog of maybeNarrow. Where
 * tsc's control-flow narrowing has proven a test the exception snapshot
 * answers natively (`instanceof` over a class, `typeof` over a primitive),
 * the read bridges with a `caughtNarrow` extraction whose kind backends
 * verify at run time, exactly like unionNarrow, and a typed throw never
 * boxes. Every OTHER read converts the snapshot to the checked-dynamic
 * value it holds (caughtToDyn keeps the thrown object's identity) and is
 * from there an ordinary `unknown` value. */
export function caughtRead(
  lowerer: Lowerer,
  node: ts.Identifier,
  local: IrLocal,
  loc: SrcLoc,
): IrExpr {
  const ref: IrExpr = { kind: "varRef", localId: local.id, type: CAUGHT, loc };
  const narrowed = lowerer.mapTypeOf(lowerer.typeOf(node));
  if (
    narrowed &&
    (narrowed.kind === "f64" || narrowed.kind === "bool" || narrowed.kind === "string")
  ) {
    return { kind: "caughtNarrow", value: ref, type: narrowed, loc };
  }
  if (narrowed?.kind === "object") {
    const info = lowerer.classes.get(narrowed.className);
    if (info) {
      const value: IrExpr = { kind: "caughtNarrow", value: ref, type: narrowed, loc };
      if (lowerer.inHierarchy(info)) return value;
      return {
        kind: "ternary",
        cond: {
          kind: "caughtTest",
          value: ref,
          test: "instanceof",
          className: info.def.name,
          type: BOOL,
          loc,
        },
        then: value,
        else_: lowerer.coerceInto(
          node,
          { kind: "caughtToDyn", value: ref, type: DYN, loc },
          narrowed,
        ),
        type: narrowed,
        loc,
      };
    }
  }
  // Unnarrowed reads cross into unknown. The caught-value dispatch pass
  // retains known native class payloads through live identity capsules;
  // other payload kinds use the runtime's ordinary conversion.
  // `catch (e: any)` (or useUnknownInCatchVariables off) reads the same way.
  if (
    narrowed?.kind === "dyn" ||
    (narrowed === null && (lowerer.typeOf(node).flags & ts.TypeFlags.Any) !== 0)
  ) {
    return { kind: "caughtToDyn", value: ref, type: DYN, loc };
  }

  // A binding a user type predicate (or an assertion) narrowed to a
  // structural type (`isErrorLike(e)` → `{ message: string; … }`, an
  // intersection like `TypeError & { code: unknown }`): the thrown value is
  // still whatever was thrown, so it crosses as a checked-dynamic value and
  // each member read validates its own result, as JavaScript reads it.
  const checked = lowerer.typeOf(node);
  if (
    narrowed?.kind === "record" ||
    narrowed?.kind === "union" ||
    (narrowed === null && (checked.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0)
  ) {
    return { kind: "caughtToDyn", value: ref, type: DYN, loc };
  }
  // Every other narrowing (`Array.isArray(e)`, `e === undefined`, `e
  // instanceof Map`, a class whose declaration was refused, `never` past an
  // exhaustive test): the binding is a value of TypeScript's declared type
  // for it, `unknown` or `any`, so it reads as that value and the narrowing
  // bridges exactly as it does for any other unknown value (maybeNarrow: a
  // validated extraction where one exists, the checked-dynamic value
  // otherwise, whose uses each validate what they read). A use the narrowed
  // type cannot lower is refused where it is written, for its own reason.
  return lowerer.maybeNarrow({ kind: "caughtToDyn", value: ref, type: DYN, loc }, node);
}

/** `String(e)` / `${e}` where e is a catch binding: JS's String() over
 * the exception snapshot (scr_caught_to_string) — the one un-narrowed
 * read with a sound rendering for every payload kind. Intercepts BEFORE
 * lowerExpr like the other caught lowerings (caughtRead would fence).
 * Null when the expression isn't a catch binding. */
export function caughtToString(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  const local = lowerer.caughtLocalOf(node);
  if (!local) return null;
  const loc = locOf(node);
  return {
    kind: "toString",
    operand: { kind: "varRef", localId: local.id, type: CAUGHT, loc },
    type: STRING,
    loc,
  };
}

/** The catch-binding local an expression names, or null. The dedicated
 * lowerings (instanceof, typeof tests, rethrow) intercept on this BEFORE
 * lowering the operand — a raw lowerExpr of the identifier would hit
 * caughtRead's fence. */
export function caughtLocalOf(lowerer: Lowerer, node: ts.Expression): IrLocal | null {
  if (!ts.isIdentifier(node)) return null;
  const local = lowerer.resolveLocal(node);
  return local?.type.kind === "caught" ? local : null;
}

/** A regex literal `/ab+c/gi` → regexLit (fresh state per evaluation,
 * shared bytecode per (pattern, flags) pair). The TS parser has already syntax-checked the literal;
 * what remains here is the flag-alphabet fence (d is a
 * declared-valid TS flag outside this slice). Named capture groups
 * `(?<name>...)` and `\k<name>` backreferences compile — libregexp
 * executes them natively, replace templates resolve `$<name>` at
 * runtime, and `.groups` reads desugar at their access sites
 * (matchResultNamedGroupsOf). The engine validates the pattern itself
 * lazily at first use (SEMANTICS.md documents the divergence from
 * Node's parse-time SyntaxError). */
export function lowerRegexLiteral(lowerer: Lowerer, expr: ts.RegularExpressionLiteral): IrExpr {
  const text = expr.text;
  const lastSlash = text.lastIndexOf("/");
  const pattern = text.slice(1, lastSlash);
  const written = text.slice(lastSlash + 1);
  for (const f of written) {
    if (!"gimsuvy".includes(f)) {
      lowerer.unsupported(
        "SC1120",
        expr,
        f === "d" ? "the regex 'd' flag (match indices)" : `the regex '${f}' flag`,
      );
    }
  }
  // `flags`, `toString()` and inspection list the flags in getter order,
  // whatever order the literal spells them in.
  const flags = [..."gimsuvy"].filter((f) => written.includes(f)).join("");
  return { kind: "regexLit", pattern, flags, type: REGEX, loc: locOf(expr) };
}

/** The pattern's named capture groups, in source order: each `(?<name>`
 * with its 1-based capture index (numbered and named groups share the
 * numbering — the index IS the match slice's element position). Null
 * when the scan can't answer confidently (an unterminated construct, a
 * `\u`-escaped group name) — callers fence rather than guess. Duplicate
 * names (ES2025 — valid across alternatives) appear once per
 * declaration; consumers pick the participating occurrence. The scan
 * only needs to track escapes, character classes, and `(` kinds; tsc
 * has already syntax-checked the literal, so a malformed pattern here
 * answers null and the engine's lazy compile reports it. */
export function namedCaptureGroupsOfPattern(
  pattern: string,
): { name: string; index: number }[] | null {
  const groups: { name: string; index: number }[] = [];
  let captureIndex = 0;
  let inClass = false;
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i]!;
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      i++;
      continue;
    }
    if (c === "[") {
      inClass = true;
      i++;
      continue;
    }
    if (c !== "(") {
      i++;
      continue;
    }
    if (pattern[i + 1] !== "?") {
      captureIndex++;
      i++;
      continue;
    }
    // (?<name> captures; (?<= and (?<! are lookbehinds; every other
    // (?… form — (?:, (?=, (?!, modifier groups (?i: — is non-capturing.
    if (pattern[i + 2] === "<" && pattern[i + 3] !== "=" && pattern[i + 3] !== "!") {
      const gt = pattern.indexOf(">", i + 3);
      if (gt < 0) return null;
      const name = pattern.slice(i + 3, gt);
      if (name.includes("\\")) return null; // \u-escaped names: bytecode spells them decoded
      captureIndex++;
      groups.push({ name, index: captureIndex });
      i = gt + 1;
      continue;
    }
    i += 2;
  }
  return groups;
}

/** The folded length past which a pattern is left to run time: the fold only
 * pays for itself on the small patterns a program actually spells, and a
 * huge folded string makes the compiler do the engine's work for nothing. */
const MAX_FOLDED_STRING_LENGTH = 1 << 16;

/** The most nodes one fold may visit. Repeated const references multiply the
 * same subexpression, so a short source could otherwise ask for exponential
 * work; past the budget the pattern is left to run time like any other. */
const MAX_FOLD_VISITS = 1 << 14;

/** Per-lowering memo of folded const initializers: the same binding is
 * re-expanded at every reference, and a doubling chain would otherwise
 * refold its whole prefix each time. Successful folds only — a null can be a
 * budget answer from one call site, while the string itself is intrinsic.
 * It lives on the Lowerer so that typing a map by the class does not make
 * the class a dynamic value in the compiler's own build. */
function staticStringMemoOf(lowerer: Lowerer): Map<ts.Node, string> {
  return lowerer.staticStringMemos;
}

interface FoldBudget {
  visits: number;
}

/** The string an expression evaluates to, when the compiler can fold it: a
 * string literal, a template (cooked, or raw under `String.raw`), a `+`
 * concatenation, or a const binding of one of those. Null otherwise. The
 * fold follows const initializers one hop at a time, with a depth bound so a
 * cycle of consts answers null instead of recursing, a memo so a shared
 * binding unfolds once, and a length cap so a pattern too large to be worth
 * folding falls back to the runtime RegExp. */
export function staticStringOf(
  lowerer: Lowerer,
  e: ts.Expression,
  depth = 0,
  budget: FoldBudget = { visits: 0 },
): string | null {
  if (depth > 12) return null;
  if (++budget.visits > MAX_FOLD_VISITS) return null;
  let expr = e;
  for (;;) {
    if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) {
      expr = expr.expression;
      continue;
    }
    break;
  }
  const next = (child: ts.Expression): string | null =>
    staticStringOf(lowerer, child, depth + 1, budget);
  const capped = (value: string): string | null =>
    value.length > MAX_FOLDED_STRING_LENGTH ? null : value;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr))
    return capped(expr.text);
  if (ts.isTemplateExpression(expr)) {
    let out = expr.head.text;
    for (const span of expr.templateSpans.nodes) {
      const value = next(span.expression);
      if (value === null) return null;
      out += value + span.literal.text;
      if (out.length > MAX_FOLDED_STRING_LENGTH) return null;
    }
    return out;
  }
  if (ts.isTaggedTemplateExpression(expr)) {
    const tag = expr.tag;
    if (
      ts.isPropertyAccessExpression(tag) &&
      ts.isIdentifier(tag.expression) &&
      tag.expression.text === "String" &&
      lowerer.isStdlibGlobal(tag.expression, "String") &&
      tag.name.text === "raw"
    ) {
      const template = expr.template;
      if (ts.isNoSubstitutionTemplateLiteral(template)) return capped(templateRawTextOf(template));
      if (ts.isTemplateExpression(template)) {
        let out = templateRawTextOf(template.head);
        for (const span of template.templateSpans.nodes) {
          const value = next(span.expression);
          if (value === null) return null;
          out += value + templateRawTextOf(span.literal);
          if (out.length > MAX_FOLDED_STRING_LENGTH) return null;
        }
        return out;
      }
    }
    return null;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = next(expr.left);
    if (left === null) return null;
    const right = next(expr.right);
    if (right === null) return null;
    return capped(left + right);
  }
  if (ts.isIdentifier(expr)) {
    const init = constInitializerOf(lowerer, expr);
    if (init === null) return null;
    const memo = staticStringMemoOf(lowerer);
    const cached = memo.get(init);
    if (cached !== undefined) return cached;
    const folded = next(init);
    if (folded !== null) memo.set(init, folded);
    return folded;
  }
  return null;
}

/** The statically-known regex PATTERN behind an expression: a regex
 * literal, a const local initialized with one (the crypto.js
 * `const regexp = /(?<m>\d+)/` shape), or `new RegExp("...")` over a
 * string literal (the cooked text IS the pattern). Null when the regex
 * only exists at runtime — .groups consumers fence there. */
export function staticRegexPatternOf(lowerer: Lowerer, e: ts.Expression): string | null {
  let expr = e;
  for (;;) {
    if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) {
      expr = expr.expression;
      continue;
    }
    break;
  }
  if (ts.isRegularExpressionLiteral(expr)) {
    const text = expr.text;
    return text.slice(1, text.lastIndexOf("/"));
  }
  if (
    (ts.isNewExpression(expr) || ts.isCallExpression(expr)) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "RegExp" &&
    lowerer.isStdlibGlobal(expr.expression, "RegExp") &&
    expr.arguments !== undefined &&
    expr.arguments.nodes.length >= 1
  ) {
    return staticStringOf(lowerer, expr.arguments.nodes[0]!);
  }
  if (ts.isIdentifier(expr)) {
    const init = constInitializerOf(lowerer, expr);
    if (init !== null) return staticRegexPatternOf(lowerer, init);
  }
  return null;
}

/** The initializer behind a CONST identifier binding (a plain
 * VariableDeclaration under a const list) — the one-hop provenance step
 * the regex traces walk. Null for let/var (reassignable), params,
 * destructured bindings, and unresolvable names. */
export function constInitializerOf(lowerer: Lowerer, ident: ts.Identifier): ts.Expression | null {
  const sym = lowerer.resolveValueSymbol(ident);
  const decl = sym ? sym.valueDeclaration : undefined;
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined)
    return null;
  if (!ts.isVariableDeclarationList(decl.parent) || (decl.parent.flags & ts.NodeFlags.Const) === 0)
    return null;
  return decl.initializer;
}

/** Array methods whose result holds rows of the receiver. */
const MATCH_ROW_SUBSET_METHODS = new Set(["filter", "slice", "toReversed", "toSorted"]);

const MATCH_ROW_CALLBACK_METHODS = new Set([
  "map",
  "forEach",
  "filter",
  "find",
  "findLast",
  "findIndex",
  "findLastIndex",
  "some",
  "every",
  "flatMap",
]);

/** The regex behind `param` when it is the first parameter of an inline
 * callback whose rows come from a matchAll drain. */
export function matchAllCallbackRegexOf(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
): ts.Expression | null {
  const fn = param.parent;
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters.nodes[0] !== param)
    return null;
  // A reassigned parameter can hold a row of another regex.
  if (ts.isIdentifier(param.name)) {
    const sym = lowerer.checker.getSymbolAtLocation(param.name);
    if (sym === undefined || !bindingNeverReassigned(lowerer.bindingScope(), sym, param))
      return null;
  }
  let site: ts.Node = fn;
  while (ts.isParenthesizedExpression(site.parent)) site = site.parent;
  const call = site.parent;
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return null;
  const method = call.expression.name.text;
  if (
    MATCH_ROW_CALLBACK_METHODS.has(method) &&
    call.arguments.nodes[0] === site &&
    lowerer.isStdlibMember(call.expression)
  )
    return matchAllRegexOf(lowerer, call.expression.expression);
  if (
    method === "from" &&
    call.arguments.nodes[1] === site &&
    lowerer.isStdlibGlobal(call.expression.expression, "Array") &&
    call.arguments.nodes[0] !== undefined
  )
    return matchAllRegexOf(lowerer, call.arguments.nodes[0]);
  return null;
}

/** The named groups of the rows `param` receives when it is the first
 * parameter of an inline matchAll callback (matchAllCallbackRegexOf). */
export function matchCallbackParamGroupsOf(
  lowerer: Lowerer,
  param: ts.ParameterDeclaration,
): { name: string; index: number }[] | null {
  const reExpr = matchAllCallbackRegexOf(lowerer, param);
  const pattern = reExpr === null ? null : staticRegexPatternOf(lowerer, reExpr);
  return pattern === null ? null : namedCaptureGroupsOfPattern(pattern);
}

/** The regex argument of a (possibly const-stored) `s.matchAll(re)`. */
export function matchAllRegexOf(lowerer: Lowerer, e: ts.Expression): ts.Expression | null {
  let expr = e;
  for (;;) {
    if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) {
      expr = expr.expression;
      continue;
    }
    break;
  }
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    expr.expression.name.text === "matchAll" &&
    expr.arguments.nodes.length === 1 &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression.expression))?.kind === "string" &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.arguments.nodes[0]!))?.kind === "regex"
  ) {
    return expr.arguments.nodes[0]!;
  }
  // The eager-spread spelling: `[...s.matchAll(re)]`.
  if (ts.isArrayLiteralExpression(expr) && expr.elements.nodes.length === 1) {
    const only = expr.elements.nodes[0]!;
    if (ts.isSpreadElement(only)) return matchAllRegexOf(lowerer, only.expression);
  }
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    MATCH_ROW_SUBSET_METHODS.has(expr.expression.name.text) &&
    lowerer.isStdlibMember(expr.expression)
  ) {
    return matchAllRegexOf(lowerer, expr.expression.expression);
  }
  if (ts.isIdentifier(expr)) {
    const init = constInitializerOf(lowerer, expr);
    if (init !== null) return matchAllRegexOf(lowerer, init);
  }
  return null;
}

/** A number-keyed read in JavaScript on an array that may be undefined or
 * null outside an optional chain (`m[1]` on a `RegExpExecArray | null`
 * that an earlier statement ruled non-null without narrowing it): the
 * array arm is an ordinary JavaScript element read, so a hole, a present
 * undefined (a regex group that did not participate) or an invalid index
 * answers undefined, as lowerSafeIndexRead does for a plain array. The
 * unit arms keep the keyed read's answer. The receiver and key evaluate
 * once, in source order. Null when the union is not exactly one array arm
 * beside unit arms; optional-chain tails and TypeScript keep the keyed
 * read. */
export function lowerOptionalArrayIndexRead(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
  value: IrExpr,
  key: IrExpr,
): IrExpr | null {
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) ||
    expr.questionDotToken ||
    hasOptionalChainGuard(expr.expression)
  )
    return null;
  if (value.type.kind !== "union") return null;
  const unionId = value.type.unionId;
  const arms = lowerer.unions.get(unionId)?.arms;
  if (!arms) return null;
  const present = arms.filter((arm) => !isUnitType(arm));
  const arm = present[0];
  if (present.length !== 1 || arm?.kind !== "array" || arm.elem.kind === "void") return null;
  const tag = arms.indexOf(arm);
  const loc = locOf(expr);
  const stmts: IrStmt[] = [];
  const stable = (e: IrExpr, name: string): IrExpr => {
    if (e.kind === "varRef" || e.kind === "numLit") return e;
    const local = lowerer.declareHiddenLocal(name, e.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: e, loc });
    return varRef(local.id, e.type, loc);
  };
  if (lowerUnionKeyedRead(lowerer, expr, unionId, value, key, null) === null) return null;
  const recv = stable(value, "%indexReceiver");
  const index = stable(key, "%indexKey");
  const keyed = lowerUnionKeyedRead(lowerer, expr, unionId, recv, index, null)!;
  const narrowed: IrExpr = { kind: "unionNarrow", unionId, tag, value: recv, type: arm, loc };
  const read = lowerSafeIndexRead(lowerer, narrowed, index, loc);
  if (read === null) return null;
  const result: IrExpr = {
    kind: "ternary",
    cond: { kind: "unionIsTag", unionId, tag, value: recv, negated: false, type: BOOL, loc },
    then: lowerer.coerceToExpected(read, keyed.type),
    else_: keyed,
    type: keyed.type,
    loc,
  };
  return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: keyed.type, loc };
}

/** A structural assertion can leave the value in its original class
 * representation, including an unchecked array read's undefined arm. Only
 * a single nominal payload has an unambiguous property layout. Validate
 * that payload before dispatching a field or accessor; an absent receiver
 * must never reach the backend as an object pointer. */
export function hasClassPayload(lowerer: Lowerer, type: IrType): boolean {
  return (
    type.kind === "object" ||
    (type.kind === "union" &&
      (lowerer.unions.get(type.unionId)?.arms.some((arm) => arm.kind === "object") ?? false))
  );
}

/** Whether `node` is the receiver of a member whose assignment or update
 * writes it (the member TypeError's "setting" wording). */
function memberAccessIsWrite(node: ts.Node): boolean {
  let access: ts.Node = node;
  while (access.parent !== undefined && ts.isParenthesizedExpression(access.parent))
    access = access.parent;
  const parent = access.parent;
  if (parent === undefined) return false;
  if (ts.isPostfixUnaryExpression(parent) && parent.operand === access) return true;
  if (ts.isPrefixUnaryExpression(parent) && parent.operand === access) return true;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === access &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  );
}

export function representedClassFieldTarget(
  lowerer: Lowerer,
  receiverNode: ts.Expression,
  fieldName: string,
  value: IrExpr,
): FieldTarget | null {
  const arms =
    value.type.kind === "union"
      ? lowerer.unions.get(value.type.unionId)?.arms.filter((arm) => !isUnitType(arm))
      : [value.type];
  if (!arms?.length || !arms.every((arm) => arm.kind === "object")) return null;
  const objectArms = arms as (IrType & { kind: "object" })[];
  const objectType = objectArms.length === 1 ? objectArms[0]! : null;
  if (objectType) {
    // A receiver that also carries a unit arm (`C | undefined`) reads and
    // writes through a present-value check: the unit arm is Node's member
    // TypeError ("Cannot read properties of undefined"), not a value the
    // accessor call may dispatch on.
    const unionType = value.type.kind === "union" ? value.type : null;
    const def = unionType === null ? undefined : lowerer.unions.get(unionType.unionId);
    if (unionType !== null && def !== undefined && def.arms.some((arm) => isUnitType(arm))) {
      // A unit arm is Node's member TypeError: the access throws before any
      // accessor runs, so the arm dispatch the target would build never sees
      // it (and a narrow without the check would abort on the unit value).
      const present = lowerer.runtimeOptionalPropertyReceiver(
        receiverNode,
        value,
        objectType,
        fieldName,
        memberAccessIsWrite(receiverNode) ? "set" : "read",
      );
      if (present) return classFieldTarget(lowerer, receiverNode, objectType, fieldName, present);
      const objectTag = def.arms.findIndex((arm) => typeEquals(arm, objectType));
      if (objectTag >= 0) {
        const loc = value.loc;
        const stable = lowerer.declareHiddenLocal("%memberRecv", unionType);
        const ref = (): IrExpr => varRef(stable.id, unionType, loc);
        let result: IrExpr = {
          kind: "unionNarrow",
          unionId: unionType.unionId,
          tag: objectTag,
          value: ref(),
          type: objectType,
          loc,
        };
        const action = memberAccessIsWrite(receiverNode) ? "set" : "read";
        for (let i = def.arms.length - 1; i >= 0; i--) {
          const arm = def.arms[i]!;
          if (!isUnitType(arm)) continue;
          const unit = arm.kind === "nullT" ? "null" : "undefined";
          result = {
            kind: "ternary",
            cond: {
              kind: "unionIsTag",
              unionId: unionType.unionId,
              tag: i,
              negated: false,
              value: ref(),
              type: BOOL,
              loc,
            },
            then: nodeThrowExpr(
              1,
              "",
              `Cannot ${action} properties of ${unit} (${action === "read" ? "reading" : "setting"} '${fieldName}')`,
              objectType,
              loc,
            ),
            else_: result,
            type: objectType,
            loc,
          };
        }
        const checked: IrExpr = {
          kind: "seqExpr",
          stmts: [{ kind: "varDecl", localId: stable.id, init: value, loc }],
          result,
          type: objectType,
          loc,
        };
        return classFieldTarget(lowerer, receiverNode, objectType, fieldName, checked);
      }
    }
    return classFieldTarget(lowerer, receiverNode, objectType, fieldName, value);
  }
  if (value.type.kind === "union") {
    const member = unionClassMemberTarget(lowerer, fieldName, value);
    if (member) return member;
  }
  // Several class arms: every arm's instance holds its nearest common
  // base's layout, so a field that base declares is one slot in all of
  // them. Write through the value upcast to the base (classFieldTarget's
  // union receiver narrows to it). The chain is walked from the FIRST
  // arm's base: the nearest base every arm shares.
  const first = lowerer.classes.get(objectArms[0]!.className);
  for (let base = first?.base ?? null; base !== null; base = base.base) {
    if (
      base.fields.has(fieldName) &&
      objectArms.every((arm) => lowerer.isSubclassOf(arm.className, base!.def.name))
    )
      return classFieldTarget(
        lowerer,
        receiverNode,
        { kind: "object", className: base.def.name },
        fieldName,
        value,
      );
  }
  return null;
}

/** A member every non-unit class arm of a union declares as a data field or
 * a get/set accessor, all with one type: the write dispatches on the
 * union's tag and the arm's own slot or setter takes the value, and a read
 * answers that arm's slot or getter. Null when an arm lacks the member as a
 * writable slot or accessor, or the arms disagree on its type. */
function unionClassMemberTarget(
  lowerer: Lowerer,
  fieldName: string,
  value: IrExpr,
): FieldTarget | null {
  if (value.type.kind !== "union") return null;
  const unionId = value.type.unionId;
  const def = lowerer.unions.get(unionId);
  if (!def || def.arms.length < 2) return null;
  const arms: { tag: number; type: IrType & { kind: "object" } }[] = [];
  let common: IrType | null = null;
  let anyAccessor = false;
  for (let tag = 0; tag < def.arms.length; tag++) {
    const arm = def.arms[tag]!;
    if (arm.kind !== "object") return null;
    const info = lowerer.classes.get(arm.className) ?? lowerer.flushDeferredClass(arm.className);
    if (!info) return null;
    const slot = info.fields.get(fieldName);
    const setter = slot === undefined ? lowerer.findMethodOn(info, `set:${fieldName}`) : undefined;
    const fieldType = slot ?? setter?.sig.params[0]?.type;
    if (fieldType === undefined || fieldType.kind === "void" || isUnitType(fieldType)) return null;
    if (setter) anyAccessor = true;
    if (common !== null && !typeEquals(common, fieldType)) return null;
    common = fieldType;
    arms.push({ tag, type: arm });
  }
  // Field-only unions keep their common-base slot lowering (identical IR);
  // a union that answers through an accessor needs the per-arm dispatch.
  if (common === null || !anyAccessor) return null;
  return {
    container: "unionMember",
    obj: value,
    unionId,
    field: fieldName,
    fieldType: common,
    arms,
  };
}

/** A STATICALLY-RESOLVABLE unique-symbol key: an identifier whose value
 * resolves (imports included) to a module-level `const k = Symbol(...)`
 * with no description or a literal one. tsc types such a const `unique
 * symbol` — a compile-time identity — so a `this[k]` member is an
 * ordinary hidden field of the static layout, named in Node's inspect
 * spelling (`Symbol(limit)`). Everything else is null and keeps the
 * symbol fences: `symbol`-typed parameters and locals (identity known
 * only at runtime), `Symbol.for(...)` consts (two distinct consts can
 * alias ONE runtime symbol through the global registry — tsc still
 * types them as distinct unique symbols, so static slots would split
 * what JS shares), and computed descriptions (the field name below
 * must BE Node's, for inspect). */
export function uniqueSymbolKeyOf(
  lowerer: Lowerer,
  key: ts.Expression,
): { sym: ts.Symbol; fieldName: string } | null {
  if (!ts.isIdentifier(key)) return null;
  const t = lowerer.typeOf(key);
  // tsgo WIDENS a unique-symbol const's type to plain `symbol` through a
  // CJS require alias (5.9.3 kept `unique symbol` — the finding-5
  // family), so plain symbol passes this early filter too: every
  // correctness-bearing check is the DECLARATION-shape battery below
  // (module-level const initialized by a literal-description Symbol()),
  // which a runtime-identity symbol value can never satisfy.
  if (!(t.flags & (ts.TypeFlags.UniqueESSymbol | ts.TypeFlags.ESSymbol))) return null;
  const sym = lowerer.resolveValueSymbol(key);
  const decl = sym ? sym.valueDeclaration : undefined;
  if (!sym || !decl || !ts.isVariableDeclaration(decl)) return null;
  if (!(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) return null;
  // Module level only: a unique-symbol const inside a FUNCTION is a
  // fresh runtime identity per call — one static slot would conflate
  // what JS keeps distinct.
  if (!ts.isVariableStatement(decl.parent?.parent) || !ts.isSourceFile(decl.parent?.parent?.parent))
    return null;
  const init = decl.initializer;
  if (!init || !ts.isCallExpression(init) || init.questionDotToken) return null;
  if (!ts.isIdentifier(init.expression) || init.expression.text !== "Symbol") return null;
  if (!lowerer.isStdlibSymbol(lowerer.checker.getSymbolAtLocation(init.expression))) return null;
  const arg =
    init.arguments.nodes.length === 0
      ? null
      : init.arguments.nodes.length === 1
        ? init.arguments.nodes[0]!
        : undefined;
  if (arg === undefined) return null;
  if (arg !== null && !ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg))
    return null;
  // Symbol() and Symbol('') both print `Symbol()` — Node's toString.
  return { sym, fieldName: `Symbol(${arg?.text ?? ""})` };
}

/** The declared symbol-keyed field (class name / layout field / type)
 * `expr` resolves to, WITHOUT lowering the receiver — the routing test
 * for the wiring sites (statement dispatch must not emit anything when
 * it declines). Null off class receivers, for non-static keys, and for
 * keys no class on the chain declares. */
export function symbolFieldInfo(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
): { className: string; field: string; fieldType: IrType } | null {
  if (lowerer.chainBlocked(expr)) return null;
  const receiverIr = lowerer.mapTypeOf(lowerer.typeOf(expr.expression));
  if (receiverIr?.kind !== "object") return null;
  const info =
    lowerer.classes.get(receiverIr.className) ?? lowerer.flushDeferredClass(receiverIr.className);
  if (!info) return null;
  const key = classSymbolKeyOf(lowerer, expr.argumentExpression);
  if (!key) return null;
  const field = info.symbolFields?.get(key.identity);
  if (field === undefined) return null;
  const fieldType = info.fields.get(field);
  if (!fieldType) return null;
  return { className: receiverIr.className, field, fieldType };
}

/** `obj[k]` as an assignable field target — the symbol-keyed twin of
 * fieldTarget's class branch (the receiver lowers here, exactly once). */
export function symbolFieldTarget(
  lowerer: Lowerer,
  expr: ts.ElementAccessExpression,
): FieldTarget | null {
  const info = symbolFieldInfo(lowerer, expr);
  if (!info) return null;
  const obj = lowerer.lowerExpr(expr.expression);
  return {
    container: "class",
    obj,
    className: info.className,
    field: info.field,
    fieldType: info.fieldType,
  };
}

/** `return Promise.reject(reason)` in an async function: the checker's
 * context is the awaited return type (or its union with PromiseLike), not
 * a promise, but the async function adopts the returned promise, so the
 * promise of its own result type is the honest type. Null elsewhere. */
function asyncReturnPromise(lowerer: Lowerer, call: ts.CallExpression): IrType | null {
  if (lowerer.ctx.isAsync !== true || lowerer.ctx.generator) return null;
  let node: ts.Node = call;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  const returned =
    (ts.isReturnStatement(parent) && parent.expression === node) ||
    (ts.isArrowFunction(parent) && parent.body === node);
  if (!returned) return null;
  const ret = lowerer.ctx.returnType;
  if (ret.kind === "void" || ret.kind === "promise") return null;
  return { kind: "promise", inner: ret };
}

/** `Promise.reject(reason)` on THE Promise global: a pre-rejected
 * promise. The reason is pinned to the Error hierarchy (the executor
 * reject parameter's contract — rejection payloads share the
 * thrown-Error representation, so catch-side instanceof and the
 * uncaught printer keep working) and moves into the rejection slot
 * exactly as an executor's reject() would store it; the result enters
 * the unhandled ledger until something observes it, JS-exact. The
 * checker types the call Promise<never>, so the CONTEXT names the
 * result type (a declared return type, an annotated initializer, an
 * argument slot); without one no representable type exists and the
 * fence says so. Null for other members and non-Promise receivers. */
export function lowerPromiseRejectCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken) return null;
  if (lowerer.stdlibGlobalMember(access, "Promise") !== "reject") return null;
  const loc = locOf(call);
  if (call.arguments.nodes.length !== 1) {
    lowerer.noLowering(
      "Promise.reject with this argument count",
      call,
      "one Error reason is the supported form: Promise.reject(new Error(...))",
    );
  }
  const ctxT = lowerer.checker.getContextualType(call);
  const contextual = ctxT ? lowerer.mapTypeOf(ctxT) : null;
  // A maybe-promise context (`return Promise.reject(e)` from a function
  // returning `T | Promise<T>`) names its one promise arm.
  const maybePromise = contextual ? maybePromiseUnionOf(lowerer, contextual) : null;
  const type = maybePromise
    ? maybePromise.promise
    : (asyncReturnPromise(lowerer, call) ?? contextual);
  const reasonNode = call.arguments.nodes[0]!;
  // A CHECKED-DYNAMIC reason (`Promise.reject(value)` where value rode
  // an untyped binding — the tracingChannel suite's shape): the checked-dynamic tree
  // value IS the rejection payload (the thrown-dyn representation, so
  // identity survives to catch/unhandledRejection observers), and the
  // result is promise<dyn> when no context names a concrete one.
  const reason = lowerer.lowerExpr(reasonNode);
  if (
    reason.type.kind === "dyn" ||
    (lowerer.dynConvertible(reason.type) && reason.type.kind !== "object")
  ) {
    // The result only ever REJECTS, so the inner type is unobservable:
    // adopt the context's promise type when one names it, else the
    // checker's own Promise<never> reading (promise<void> — exactly the
    // Error-reason form below).
    const resultT: IrType = type?.kind === "promise" ? type : { kind: "promise", inner: VOID };
    return {
      kind: "intrinsic",
      name: "promise.reject",
      args: [lowerer.coerceInto(reasonNode, reason, DYN)],
      type: resultT,
      loc,
    };
  }
  // An Error reason with NO context-named promise type (a bare
  // top-level `Promise.reject(new Error())` — the unhandled-rejection
  // suite's shape): the result only ever rejects, so the checker's own
  // Promise<never> reading (promise<void>) is the honest type.
  const resultType: IrType = type?.kind === "promise" ? type : { kind: "promise", inner: VOID };
  if (type?.kind !== "promise" && !errorRootedObjectOf(lowerer, lowerer.typeOf(reasonNode))) {
    lowerer.noLowering(
      "Promise.reject outside a position that names a concrete promise type",
      call,
      "the checker types the call Promise<never> — a declared return type or an " +
        "annotation (const p: Promise<T> = Promise.reject(...)) names the result",
    );
  }
  if (!errorRootedObjectOf(lowerer, lowerer.typeOf(reasonNode))) {
    lowerer.unsupported(
      "SC1090",
      reasonNode,
      `Promise.reject reasons of type '${lowerer.checker.typeToString(lowerer.typeOf(reasonNode))}' ` +
        "(rejection payloads share the thrown-Error representation: pass an Error instance)",
    );
  }
  if (reason.type.kind !== "object") lowerer.badType(reasonNode, lowerer.typeOf(reasonNode));
  return { kind: "intrinsic", name: "promise.reject", args: [reason], type: resultType, loc };
}

/** `Promise.all([...])` where the literal's every entry is the SAME
 * promise type: the checker's tuple overload types the literal
 * [Promise<T>, Promise<T>] — a tuple RECORD, which the array path
 * rejects — but a homogeneous tuple of promises IS a Promise<T>[] in
 * every observable way, so the entries build the array directly and
 * the runtime's countdown combinator runs (the certs read-both-files
 * shape). Result Promise<T[]>; void inners whose values nothing reads
 * are a Promise<void>, exactly like the array path. Null otherwise:
 * heterogeneous literals, non-literal arguments and void entries whose
 * values are read keep the static path and its fences. */
export function lowerPromiseAllTupleCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken) return null;
  if (lowerer.stdlibGlobalMember(access, "Promise") !== "all") return null;
  const argNode = call.arguments.nodes.length === 1 ? call.arguments.nodes[0]! : null;
  if (
    !argNode ||
    !ts.isArrayLiteralExpression(argNode) ||
    argNode.elements.nodes.some(ts.isSpreadElement) ||
    argNode.elements.nodes.length === 0
  ) {
    return null;
  }
  // The claim test runs on checker types only (no side effects): every
  // element the same representable promise type.
  const mapped = argNode.elements.nodes.map((el) => lowerer.mapTypeOf(lowerer.typeOf(el)));
  const first = mapped[0];
  if (first?.kind !== "promise") return null;
  if (!mapped.every((m) => m?.kind === "promise" && typeEquals(m.inner, first.inner))) {
    return null;
  }
  const loc = locOf(call);
  const inner = first.inner;
  // Promise<void> entries whose values are read are an array, or the
  // checker's tuple, of undefined values: the static path makes it.
  if (
    inner.kind === "void" &&
    !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    !promiseAllValueUnread(call)
  )
    return null;
  const entryT: IrType = { kind: "promise", inner };
  const elems = argNode.elements.nodes.map((el) => lowerer.lowerExprExpecting(el, entryT));
  const entries: IrExpr = { kind: "arrayLit", elems, type: arrayOf(entryT), loc };
  const type: IrType =
    inner.kind === "void"
      ? { kind: "promise", inner: VOID }
      : { kind: "promise", inner: arrayOf(inner) };
  return { kind: "intrinsic", name: "promise.all", args: [entries], type, loc };
}

/** `obj.f op= e` (and `obj.f++` with rhs null ≡ 1) — the element spelling
 * `obj[k] op= e` included when k is a declared symbol-keyed field.
 * Save the receiver and old value before the RHS, then write through
 * that same receiver even if the RHS replaces its original binding. */
export function lowerFieldCompound(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  op: CompoundOp,
  rhsNode: ts.Expression | null,
  loc: SrcLoc,
): IrStmt {
  return {
    kind: "exprStmt",
    expr: lowerFieldCompoundValue(lowerer, access, op, rhsNode, loc),
    loc,
  };
}

/** Whether `expr` is written as the callback of an array iteration method
 * (`xs.map(expr)`, `xs.filter(expr)`: the first argument, on a receiver the
 * checker types as an array or a tuple) or as Array.from's map function.
 * Such a method calls its callback with each element and never hands it
 * back, so which function value it received is unobservable. */
export function isArrayIterationCallback(lowerer: Lowerer, expr: ts.Expression): boolean {
  let node: ts.Node = expr;
  while (node.parent !== undefined && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const call = node.parent;
  if (
    call === undefined ||
    !ts.isCallExpression(call) ||
    !ts.isPropertyAccessExpression(call.expression)
  )
    return false;
  const callee = call.expression;
  if (call.arguments.nodes[0] === node && ARRAY_CALLBACK_METHODS.has(callee.name.text)) {
    const receiver = lowerer.typeOf(callee.expression);
    return lowerer.checker.isArrayType(receiver) || lowerer.checker.isTupleType(receiver);
  }
  return (
    call.arguments.nodes[1] === node &&
    callee.name.text === "from" &&
    stdlibGlobalNameOf(lowerer, callee.expression) === "Array"
  );
}

/** The type of the conversion closure `expr` lowers to when it names a
 * primitive constructor in an array iteration callback position
 * (primitiveConversionCallback), or null for any other expression: the
 * callback there is not the constructor value, so analyses of the callback
 * ask for this type and not for the mapped type of `typeof String`. */
export function conversionCallbackTypeOf(lowerer: Lowerer, expr: ts.Expression): IrType | null {
  const node = withoutParentheses(expr);
  if (!ts.isIdentifier(node) || !isArrayIterationCallback(lowerer, node)) return null;
  const name = stdlibGlobalNameOf(lowerer, node);
  if (name !== "String" && name !== "Number" && name !== "Boolean" && name !== "BigInt")
    return null;
  const ret =
    name === "String" ? STRING : name === "Number" ? F64 : name === "BigInt" ? BIGINT_T : BOOL;
  const dynamicInput = isJsSourceFile(ts.getSourceFileOfNode(node)) || name === "BigInt";
  return funcOf([dynamicInput ? DYN : STRING], ret);
}

/** `String`, `Number`, `Boolean` or `BigInt` written as the callback of an
 * array iteration method or of Array.from (`xs.map(Number)`): the method
 * calls it with each element and cannot observe which function it
 * received, so the argument is the constructor's CONVERSION, as a direct
 * call `Number(x)` is, and not the constructor value: a closure over the
 * string-input conversion in typed sources (String is the identity, Number
 * the ECMA StringToNumber, Boolean emptiness), which the array lowerings
 * inline into their loops, and over the any-argument conversion where the
 * elements are untyped. */
export function primitiveConversionCallback(
  lowerer: Lowerer,
  name: "String" | "Number" | "Boolean" | "BigInt",
  loc: SrcLoc,
  dynamicInput: boolean,
): IrExpr {
  const ret =
    name === "String" ? STRING : name === "Number" ? F64 : name === "BigInt" ? BIGINT_T : BOOL;
  const input = dynamicInput || name === "BigInt" ? DYN : STRING;
  const fnT = funcOf([input], ret);
  const key = `${name}:${dynamicInput ? "dyn" : "string"}`;
  let fnName = lowerer.primitiveCtorFns.get(key);
  if (!fnName) {
    fnName = `%builtin.${name}${dynamicInput ? ".dyn" : ""}`;
    lowerer.primitiveCtorFns.set(key, fnName);
    const v: IrExpr = { kind: "varRef", localId: "v.0", type: input, loc };
    const value: IrExpr = dynamicInput
      ? name === "BigInt"
        ? { kind: "libCall", fn: "dyn.bigintConstructor", args: [v], type: BIGINT_T, loc }
        : name === "String"
          ? { kind: "libCall", fn: "dyn.stringConstructor", args: [v], type: STRING, loc }
          : name === "Number"
            ? { kind: "libCall", fn: "dyn.numberConstructor", args: [v], type: F64, loc }
            : { kind: "dynTest", test: "truthy", value: v, type: BOOL, loc }
      : name === "BigInt"
        ? { kind: "libCall", fn: "dyn.bigintConstructor", args: [v], type: BIGINT_T, loc }
        : name === "String"
          ? v
          : name === "Number"
            ? { kind: "libCall", fn: "num.fromString", args: [v], type: F64, loc }
            : {
                kind: "strEq",
                negated: true,
                left: v,
                right: { kind: "strLit", value: "", type: STRING, loc },
                type: BOOL,
                loc,
              };
    const fn: IrFunction = {
      name: fnName,
      params: [{ localId: "v.0", name: "value", type: input }],
      returnType: ret,
      locals: [{ id: "v.0", name: "value", type: input, mutable: false }],
      body: [{ kind: "return", value, loc }],
      loc,
    };
    lowerer.liftedFns.push(fn);
    // Printed through a typed slot, the typed value takes the constructor's
    // name (function-names.ts). The form over untyped input is the global
    // object's member in JavaScript, which has its name where it is read.
    if (!dynamicInput) lowerer.heldFunctionNames.set(fnName, name);
  }
  return { kind: "closure", fnName, captures: [], type: fnT, loc };
}

/** A primitive constructor written as a value expression: the function
 * itself (primitiveCtorClosure) while the program types its constructors by
 * their own function types, and that function as an untyped value in the
 * pass that holds them untyped (Lowerer.untypedConstructors), where a
 * constructor's type is the checked-dynamic value. */
export function primitiveCtorValue(
  lowerer: Lowerer,
  name: "String" | "Number" | "Boolean" | "BigInt",
  loc: SrcLoc,
): IrExpr {
  const fn = primitiveCtorClosure(lowerer, name, loc);
  // The program holds a constructor as a value from here on. The untyped
  // tier's own uses of the function (a `constructor` answer, a wrapper's
  // prototype) call primitiveCtorClosure and do not say so: nothing typed
  // holds the function there.
  lowerer.constructorFunctionTypes = true;
  return lowerer.untypedConstructors ? namedConstructorBox(lowerer.coerceToExpected(fn, DYN)) : fn;
}

/** A primitive constructor read as a VALUE (`String`, `Number`, `Boolean`,
 * `BigInt`): the zero-capture closure over the program's one function for
 * that constructor, in TypeScript and JavaScript sources alike, so every
 * reference is the same function (`type === Boolean`, across modules,
 * through untyped slots and collections). The function reads the arguments
 * its caller actually passed and runs what the builtin runs for them:
 * String() (a symbol's description form included), ToNumber, ToBoolean and
 * BigInt's conversion, with object hooks, and the constants String() and
 * Number() answer without an argument. Direct calls (`String(x)`) never
 * reach it: the call lowering converts statically; nor does a callback of
 * an array iteration method (primitiveConversionCallback). */
export function primitiveCtorClosure(
  lowerer: Lowerer,
  name: "String" | "Number" | "Boolean" | "BigInt",
  loc: SrcLoc,
): IrExpr {
  const ret =
    name === "String" ? STRING : name === "Number" ? F64 : name === "BigInt" ? BIGINT_T : BOOL;
  const key = `${name}:value`;
  let fnName = lowerer.primitiveCtorFns.get(key);
  if (!fnName) {
    fnName = `${CONSTRUCTOR_FUNCTION_PREFIX}${name}`;
    lowerer.primitiveCtorFns.set(key, fnName);
    // `value` is the declared parameter and `args` the hidden array of
    // the arguments the caller actually passed (argumentsAll).
    const first = varRef("value", DYN, loc);
    const args = varRef("args", DYN, loc);
    const converted: IrExpr =
      name === "BigInt"
        ? { kind: "libCall", fn: "dyn.bigintConstructor", args: [first], type: BIGINT_T, loc }
        : name === "String"
          ? { kind: "libCall", fn: "dyn.stringConstructor", args: [first], type: STRING, loc }
          : name === "Number"
            ? { kind: "libCall", fn: "dyn.numberConstructor", args: [first], type: F64, loc }
            : { kind: "dynTest", test: "truthy", value: first, type: BOOL, loc };
    // String() is "" and Number() is 0, where an undefined argument gives
    // "undefined" and NaN. Boolean and BigInt answer an absent argument as
    // they answer undefined.
    const value: IrExpr =
      name === "String" || name === "Number"
        ? {
            kind: "ternary",
            cond: {
              kind: "bin",
              op: ">=",
              left: { kind: "libCall", fn: "dyn.arrLen", args: [args], type: F64, loc },
              right: numLit(1, loc),
              type: BOOL,
              loc,
            },
            then: converted,
            else_: name === "String" ? strLit("", loc) : numLit(0, loc),
            type: ret,
            loc,
          }
        : converted;
    const fn: IrFunction = {
      name: fnName,
      displayName: name,
      params: [
        { localId: "value", name: "value", type: DYN },
        { localId: "args", name: "args", type: DYN },
      ],
      returnType: ret,
      locals: [
        { id: "value", name: "value", type: DYN, mutable: false },
        { id: "args", name: "args", type: DYN, mutable: false },
      ],
      body: [{ kind: "return", value, loc }],
      loc,
    };
    lowerer.liftedFns.push(fn);
  }
  return { kind: "closure", fnName, captures: [], type: primitiveConstructorType(ret), loc };
}
