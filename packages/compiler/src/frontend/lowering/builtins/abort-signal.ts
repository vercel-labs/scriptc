import * as ts from "../../ts7/adapter.js";
import { type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { builtinCalleeName, refuseWrittenBuiltin } from "../lower-calls.js";
import { lowerDynMemberStore } from "../lower-exprs.js";
import {
  BOOL,
  DYN,
  STRING,
  UNDEFINED_T,
  VOID,
  isUnitType,
  type IrExpr,
  type IrStmt,
} from "../../../ir/ir.js";
import { numLit } from "../../../ir/build.js";

/* AbortSignal as a value. Node's global is a constructor whose `new` throws
 * the ERR_ILLEGAL_CONSTRUCTOR TypeError, and the signals the runtime hands
 * out are native checked-dynamic handles (scr_abort.c). `value instanceof
 * AbortSignal` is therefore the handle's tag test: a signal answers true and
 * every other value — undefined, a controller, a plain object — answers
 * false, which is what Node's prototype chain answers for the interface's
 * real instances. */

/** Whether `node` names the standard library's AbortSignal global. */
export function isAbortSignalGlobal(lowerer: Lowerer, node: ts.Expression): boolean {
  return lowerer.isStdlibGlobal(node, "AbortSignal");
}

/** `value instanceof AbortSignal`, or null when the right side is something
 * else. Both operands evaluate left to right; the left value reaches the
 * runtime as a checked-dynamic value, which is how every non-signal answers
 * false. */
export function lowerAbortSignalInstanceOf(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrExpr | null {
  if (!isAbortSignalGlobal(lowerer, expr.right)) return null;
  const loc = locOf(expr);
  return {
    kind: "libCall",
    fn: "abort.signalIs",
    args: [lowerer.lowerExprExpecting(expr.left, DYN)],
    type: BOOL,
    loc,
  };
}

/** `new AbortSignal()`: Node's constructor is not callable with `new` (its
 * internal constructor throws ERR_ILLEGAL_CONSTRUCTOR), so the expression
 * evaluates its arguments — a call's arguments run before the constructor
 * throws — and then throws Node's TypeError. Null for other constructors. */
export function lowerAbortSignalNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  if (!isAbortSignalGlobal(lowerer, expr.expression)) return null;
  const named = builtinCalleeName(lowerer, expr);
  if (named === null) return null;
  const symbol = lowerer.resolveValueSymbol(named);
  if (!symbol || !lowerer.isStdlibSymbol(symbol)) return null;
  refuseWrittenBuiltin(lowerer, expr, named);
  const args = expr.arguments?.nodes ?? [];
  if (args.some((argument) => ts.isSpreadElement(argument))) return null;
  const loc = locOf(expr);
  const stmts: IrStmt[] = args.map((argument) => ({
    kind: "exprStmt",
    expr: lowerer.lowerExpr(argument),
    loc: locOf(argument),
  }));
  const thrown: IrExpr = {
    kind: "libCall",
    fn: "error.nodeThrow",
    args: [
      numLit(1, loc),
      { kind: "strLit", value: "ERR_ILLEGAL_CONSTRUCTOR", type: STRING, loc },
      { kind: "strLit", value: "Illegal constructor", type: STRING, loc },
    ],
    type: DYN,
    loc,
  };
  if (stmts.length === 0) return thrown;
  return { kind: "seqExpr", stmts, result: thrown, type: DYN, loc };
}

/** The stdlib handle a typed receiver names, ignoring a null/undefined
 * union arm (`signal?: AbortSignal`). Mixed handle types answer null. */
export type AbortHandle = "AbortSignal" | "AbortController";

/** Whether the receiver is the stdlib EventTarget interface itself (a
 * plain `new EventTarget()` or a value typed EventTarget). */
export function isStdlibEventTargetReceiver(lowerer: Lowerer, node: ts.Expression): boolean {
  const type = lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(node));
  const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
  let found = false;
  for (const part of parts) {
    if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) continue;
    const symbol = part.getSymbol() ?? part.getAliasSymbol();
    if (symbol === undefined || ts.symbolName(symbol) !== "EventTarget") return false;
    if (
      !symbol.declarations.some(
        (d) =>
          (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
          lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
      )
    )
      return false;
    found = true;
  }
  return found;
}

export function abortHandleOf(lowerer: Lowerer, node: ts.Expression): AbortHandle | null {
  const type = lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(node));
  const parts = type.isUnionType() ? ts.constituentTypes(type) : [type];
  let answer: AbortHandle | null = null;
  for (const part of parts) {
    if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) continue;
    const symbol = part.getSymbol() ?? part.getAliasSymbol();
    if (symbol === undefined) return null;
    const name = ts.symbolName(symbol);
    if (name !== "AbortSignal" && name !== "AbortController") return null;
    if (
      !symbol.declarations.some(
        (d) =>
          (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
          lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
      )
    )
      return null;
    if (answer !== null && answer !== name) return null;
    answer = name;
  }
  return answer;
}

/** The typed data members of an AbortSignal and AbortController. The
 * runtime keeps the handles checked-dynamic (identity, reason and listener
 * state), but these fixed members lower to typed native calls, so a typed
 * receiver does not enter the dynamic tier. `reason` stays a dyn value
 * because lib.dom types it `any`. */
export function lowerAbortHandleProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken && !lowerer.chainHandled.has(expr)) return null;
  const handle = abortHandleOf(lowerer, expr.expression);
  if (handle === null) return null;
  const name = expr.name.text;
  const loc = locOf(expr);
  const receiver = lowerer.lowerExpr(expr.expression);
  if (receiver.type.kind !== "dyn") return null;
  if (handle === "AbortController") {
    if (name !== "signal") return null;
    return { kind: "libCall", fn: "abort.controllerSignal", args: [receiver], type: DYN, loc };
  }
  if (name === "aborted") {
    return { kind: "libCall", fn: "abort.signalAborted", args: [receiver], type: BOOL, loc };
  }
  if (name === "reason") {
    return { kind: "libCall", fn: "abort.signalReason", args: [receiver], type: DYN, loc };
  }
  if (name === "onabort") {
    return { kind: "libCall", fn: "abort.signalOnAbort", args: [receiver], type: DYN, loc };
  }
  return null;
}

/** `signal?.aborted`: the optional read takes the checked-dynamic chain
 * path (the handle is a dyn value), which would compile the member read
 * dynamically. A typed AbortSignal learns the member's static type, so the
 * guard is a tag test around the typed native read: a nullish receiver
 * answers undefined, anything else the runtime's bool. */
export function lowerOptionalAbortProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (abortHandleOf(lowerer, expr.expression) !== "AbortSignal") return null;
  if (expr.name.text !== "aborted") return null;
  const receiver = lowerer.lowerExpr(expr.expression);
  if (receiver.type.kind !== "dyn") return null;
  const loc = locOf(expr);
  const declared = lowerer.checker.getBaseTypeOfLiteralType(lowerer.typeOf(expr.expression));
  const mayBeNullish =
    declared.isUnionType() &&
    ts
      .constituentTypes(declared)
      .some(
        (part) =>
          (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0,
      );
  const direct: IrExpr = {
    kind: "libCall",
    fn: "abort.signalAborted",
    args: [receiver],
    type: BOOL,
    loc,
  };
  // `s?.aborted` where `s` cannot be nullish is `s.aborted`.
  if (!mayBeNullish) return direct;
  const resultType = lowerer.withUndefinedArmOf(BOOL);
  if (resultType === null) return null;
  const local = lowerer.declareHiddenLocal("%abortOptional", receiver.type);
  const ref: IrExpr = { kind: "varRef", localId: local.id, type: receiver.type, loc };
  const read: IrExpr = {
    kind: "libCall",
    fn: "abort.signalAborted",
    args: [ref],
    type: BOOL,
    loc,
  };
  const absent: IrExpr = {
    kind: "unitLit",
    unit: "undefined",
    type: UNDEFINED_T,
    loc,
  };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: local.id, init: receiver, loc }],
    result: {
      kind: "ternary",
      cond: { kind: "dynTest", test: "nullish", value: ref, type: BOOL, loc },
      then: lowerer.coerceInto(expr, absent, resultType),
      else_: lowerer.coerceInto(expr, read, resultType),
      type: resultType,
      loc,
    },
    type: resultType,
    loc,
  };
}

/** `signal.onabort = value` on a typed receiver: the runtime installs the
 * handler wrapper, and the expression yields the assigned value, as a
 * JavaScript assignment does. */
export function lowerAbortHandlePropertyWrite(
  lowerer: Lowerer,
  target: ts.PropertyAccessExpression,
  value: ts.Expression,
): IrExpr | null {
  if (target.questionDotToken) return null;
  if (abortHandleOf(lowerer, target.expression) !== "AbortSignal") return null;
  if (target.name.text !== "onabort") return null;
  const loc = locOf(target);
  const receiver = lowerer.lowerExpr(target.expression);
  if (receiver.type.kind !== "dyn") return null;
  const assigned = lowerer.lowerExpr(value);
  // A unit RHS (`signal.onabort = null`) has no standalone IR value. In
  // statement position the setter takes the checked-dynamic unit; in
  // expression position the generic checked store yields it, so a proxy
  // receiver reaches its set trap and a nullish receiver keeps Node's own
  // TypeError. The receiver and RHS lowered above are reused for that
  // store, so the write lowers each exactly once.
  const unit = isUnitType(assigned.type) || assigned.type.kind === "void";
  if (unit && !ts.isExpressionStatement(target.parent?.parent))
    return lowerDynMemberStore(lowerer, target, value, loc, receiver, () => assigned);
  const receiverLocal = lowerer.declareHiddenLocal("%abortReceiver", receiver.type);
  const receiverRef: IrExpr = {
    kind: "varRef",
    localId: receiverLocal.id,
    type: receiver.type,
    loc,
  };
  const assignedValue = unit ? lowerer.coerceToExpected(assigned, DYN) : assigned;
  const local = lowerer.declareHiddenLocal("%abortAssigned", assignedValue.type);
  const ref: IrExpr = { kind: "varRef", localId: local.id, type: assignedValue.type, loc };
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: receiverLocal.id, init: receiver, loc },
      { kind: "varDecl", localId: local.id, init: assignedValue, loc },
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "abort.signalOnAbortSet",
          args: [receiverRef, lowerer.coerceToExpected(ref, DYN)],
          type: VOID,
          loc,
        },
        loc,
      },
    ],
    result: ref,
    type: assignedValue.type,
    loc,
  };
}
