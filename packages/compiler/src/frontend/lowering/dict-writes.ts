/* Tier 1C: a statically named write to a dictionary/index-signature-typed
 * value that lowers to the checked-dynamic representation.
 *
 * The write itself does not need to run in the caller's function. Emit one
 * shared boundary helper per (name, strictness) — `%dict.set:<name>` — whose
 * body performs the dynamic key write, and call it from the site. The call
 * is a tier boundary (the helper does not carry the `%dyn.` prefix), so the
 * enclosing function stays static; the helper's own `dyn.keySet` goes through
 * the same class/Proxy/setter/frozen-object lowering as before, so the
 * runtime semantics are unchanged. */
import * as ts from "../ts7/adapter.js";
import {
  DYN,
  STRING,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import type { Lowerer } from "./lowerer.js";
import type { IrLibFn } from "../../ir/builtin-signatures.js";
import { isSloppyAt } from "./frozen-records.js";
import { isJsSourceFile } from "../program.js";
import { streamTypedRefEligible } from "../../ir/analysis.js";

const DYN_PARAMS: IrType = DYN;

/** Whether the site is a known-name write the static tier may take:
 * a dictionary/index-signature-typed receiver (not `any`, `unknown`, a
 * primitive, or an empty object), a concretely typed right-hand side, and a
 * checked source file. Under `--strict` an `any`-valued index signature
 * stays on the dynamic tier (SC6107). */
export function knownDictionaryWrite(
  lowerer: Lowerer,
  receiver: ts.Expression,
  rhs: ts.Expression,
): boolean {
  const file = ts.getSourceFileOfNode(receiver);
  if (isJsSourceFile(file) && !lowerer.checkedJsFile(file)) return false;
  const type = lowerer.typeOf(receiver);
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return false;
  if ((type.flags & ts.TypeFlags.Object) === 0) return false;
  const indexes = lowerer.checker
    .getIndexInfosOfType(type)
    .filter((index) => (index.keyType.flags & ts.TypeFlags.StringLike) !== 0);
  if (indexes.length === 0) return false;
  const anyValued = indexes.some((index) => (index.type.flags & ts.TypeFlags.Any) !== 0);
  if (lowerer.strict && anyValued) return false;
  const rhsType = lowerer.typeOf(rhs);
  if ((rhsType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return false;
  return true;
}

/** The receiver and right-hand side of a plain (`=`) assignment whose
 * target is `blame`, or null for any other shape. */
export function dictionaryWriteSite(
  blame: ts.Node,
): { receiver: ts.Expression; rhs: ts.Expression } | null {
  const parent = blame.parent;
  if (
    parent === undefined ||
    !ts.isBinaryExpression(parent) ||
    parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    parent.left !== blame
  )
    return null;
  const receiver = ts.isPropertyAccessExpression(blame)
    ? blame.expression
    : ts.isElementAccessExpression(blame)
      ? blame.expression
      : null;
  return receiver === null ? null : { receiver, rhs: parent.right };
}

/** The shared helper for `(name, strictness)`, creating it on first use. */
function dictionaryWriteHelper(
  lowerer: Lowerer,
  name: string,
  sloppy: boolean,
  loc: SrcLoc,
): IrFunction {
  const helperName = `%dict.set${sloppy ? ".sloppy" : ""}:${name}`;
  const existing = lowerer.liftedFnNamed(helperName);
  if (existing !== undefined) return existing;
  const recv = { localId: "p.0", name: "recv", type: DYN_PARAMS };
  const value = { localId: "p.1", name: "value", type: DYN_PARAMS };
  const set: IrExpr = {
    kind: "libCall",
    fn: "dyn.keySet" as IrLibFn,
    args: [
      { kind: "varRef", localId: recv.localId, type: DYN, loc },
      { kind: "strLit", value: name, type: STRING, loc },
      { kind: "varRef", localId: value.localId, type: DYN, loc },
    ],
    type: VOID,
    loc,
  };
  const fn: IrFunction = {
    name: helperName,
    params: [recv, value],
    returnType: VOID,
    locals: [
      { id: recv.localId, name: recv.name, type: DYN, mutable: false },
      { id: value.localId, name: value.name, type: DYN, mutable: false },
    ],
    body: [{ kind: "exprStmt", expr: set, loc } satisfies IrStmt],
    loc,
  };
  lowerer.liftedFns.push(fn);
  lowerer.shareHelper(fn);
  return fn;
}

/** The generated helper's name: `%dict.set:<name>` (`%dict.set.sloppy:<name>`
 * for an untyped write in a sloppy-mode file). */
const DICT_WRITE_HELPER_NAME = /^%*(?:m\d+\.)?%*dict\.set(?:\.sloppy)?:/;

/** Whether `fn` is one of the dictionary-write boundary helpers above: its
 * generated name and its body, one call over its two dynamic parameters (the
 * `dyn.keySet` libCall, or the dispatch helper it lowers to by the time a
 * later pass reads it). The passes that skip generated functions test this
 * instead of the name alone, because a user class named `dict` names its own
 * methods `%dict.<method>` too. */
export function isDictionaryWriteHelper(fn: IrFunction): boolean {
  if (!DICT_WRITE_HELPER_NAME.test(fn.name) || fn.body.length !== 1) return false;
  if (fn.params.length !== 2) return false;
  const recv = fn.params[0]!;
  const value = fn.params[1]!;
  if (recv.type.kind !== "dyn" || value.type.kind !== "dyn") return false;
  const stmt = fn.body[0]!;
  if (stmt.kind !== "exprStmt") return false;
  const expr = stmt.expr;
  if (expr.kind !== "call" && expr.kind !== "libCall") return false;
  const first = expr.args[0];
  const second = expr.args[1];
  return (
    expr.args.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    first.kind === "varRef" &&
    second.kind === "varRef" &&
    first.localId === recv.localId &&
    second.localId === value.localId
  );
}

/** The value the boundary helper stores. A checked value keeps its identity
 * across the conversion: the dictionary's member type is a checked type, so an
 * exact checked cast of the member has to answer the same record or array that
 * was assigned. Records and arrays therefore box by reference (dynFrom's
 * liveRef) instead of entering the checked-dynamic tree as a deep copy, whose
 * typed reads would answer copies and drop mutation through the member. */
function dictionaryWriteValue(lowerer: Lowerer, value: IrExpr): IrExpr {
  if (value.type.kind === "dyn") return value;
  const boxed = lowerer.coerceToExpected(value, DYN);
  if (
    boxed.kind === "dynFrom" &&
    boxed.liveRef !== true &&
    (boxed.value.type.kind === "record" || boxed.value.type.kind === "array") &&
    streamTypedRefEligible(boxed.value.type)
  )
    boxed.liveRef = true;
  return boxed;
}

/** The boundary call for a known-name dictionary write. The right-hand side
 * lowers at its checked type, not at `dyn`: the member's stored value keeps
 * the value the checked program built (see lowerKnownDictionaryWriteValue). */
export function lowerKnownDictionaryWrite(
  lowerer: Lowerer,
  receiver: ts.Expression,
  recv: IrExpr,
  name: string,
  rhs: ts.Expression,
  loc: SrcLoc,
): IrExpr {
  return lowerKnownDictionaryWriteValue(lowerer, receiver, recv, name, lowerer.lowerExpr(rhs), loc);
}

/** The same boundary call for an already-lowered value (a field target's
 * RHS has been evaluated by the caller). */
export function lowerKnownDictionaryWriteValue(
  lowerer: Lowerer,
  receiver: ts.Expression,
  recv: IrExpr,
  name: string,
  value: IrExpr,
  loc: SrcLoc,
): IrExpr {
  const helper = dictionaryWriteHelper(lowerer, name, isSloppyAt(lowerer, loc), loc);
  return {
    kind: "call",
    callee: helper.name,
    args: [lowerer.coerceInto(receiver, recv, DYN), dictionaryWriteValue(lowerer, value)],
    type: VOID,
    loc,
  };
}
