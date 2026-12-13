import * as ts from "../../ts7/adapter.js";
import { type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { dynUndefinedExpr, varRef } from "../../../ir/build.js";
import { DYN, type IrExpr, type IrStmt, type IrType, VOID } from "../../../ir/ir.js";

const DYN_ARRAY: IrType = { kind: "array", elem: DYN };

export function isCallTrackerClass(lowerer: Lowerer, node: ts.Expression): boolean {
  const builtin = ts.isIdentifier(node)
    ? lowerer.builtinImportOf(node)
    : ts.isPropertyAccessExpression(node) && !node.questionDotToken
      ? lowerer.builtinMemberOf(node)
      : null;
  return (
    builtin !== null &&
    (builtin.module === "assert" || builtin.module === "assert/strict") &&
    builtin.member === "CallTracker"
  );
}

function isCallTrackerValue(lowerer: Lowerer, node: ts.Expression): boolean {
  const type = lowerer.typeOf(node);
  const symbol = type.getAliasSymbol() ?? type.getSymbol();
  if (symbol === undefined || ts.symbolName(symbol) !== "CallTracker") return false;
  return lowerer.isStdlibSymbol(symbol);
}

export function lowerCallTrackerNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  if (!isCallTrackerClass(lowerer, expr.expression)) return null;
  const args = expr.arguments?.nodes ?? [];
  if (args.some(ts.isSpreadElement)) return null;
  const loc = locOf(expr);
  const stmts: IrStmt[] = args.map((argument: ts.Expression) => ({
    kind: "exprStmt",
    expr: lowerer.lowerExpr(argument),
    loc: locOf(argument),
  }));
  stmts.push({
    kind: "exprStmt",
    expr: { kind: "libCall", fn: "assert.callTrackerDeprecation", args: [], type: VOID, loc },
    loc,
  });
  const tracker: IrExpr = {
    kind: "libCall",
    fn: "assert.callTrackerNew",
    args: [],
    type: DYN,
    loc,
  };
  return { kind: "seqExpr", stmts, result: tracker, type: DYN, loc };
}

export function lowerCallTrackerMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  if (!ts.isPropertyAccessExpression(call.expression)) return null;
  const access = call.expression;
  if (!ts.isIdentifier(access.name) || access.questionDotToken) return null;
  if (!lowerer.isStdlibMember(access) || !isCallTrackerValue(lowerer, access.expression))
    return null;
  const name = access.name.text;
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement)) return null;
  const loc = locOf(call);
  const declared = lowerer.mapTypeOf(lowerer.typeOf(call)) ?? DYN;
  const lowerMethod = (used: number, fn: string, type: IrType): IrExpr => {
    const stmts: IrStmt[] = [];
    const trackerSlot = lowerer.declareHiddenLocal("%callTracker", DYN);
    stmts.push({
      kind: "varDecl",
      localId: trackerSlot.id,
      init: lowerer.lowerExprExpecting(access.expression, DYN),
      loc,
    });
    const slots: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const value = lowerer.lowerExprExpecting(args[index]!, DYN);
      if (index >= used) {
        stmts.push({ kind: "exprStmt", expr: value, loc });
        continue;
      }
      const slot = lowerer.declareHiddenLocal("%callTrackerArg", DYN).id;
      stmts.push({ kind: "varDecl", localId: slot, init: value, loc });
      slots.push(slot);
    }
    const callArgs: IrExpr[] = [varRef(trackerSlot.id, DYN, loc)];
    for (let index = 0; index < used; index++) {
      callArgs.push(index < slots.length ? varRef(slots[index]!, DYN, loc) : dynUndefinedExpr(loc));
    }
    if (fn === "assert.callTrackerCalls") {
      callArgs.push({ kind: "arrayLit", elems: [], type: DYN_ARRAY, loc });
    }
    return {
      kind: "seqExpr",
      stmts,
      result: { kind: "libCall", fn, args: callArgs, type, loc },
      type,
      loc,
    };
  };
  switch (name) {
    case "calls":
      return lowerer.coerceInto(call, lowerMethod(2, "assert.callTrackerCalls", DYN), declared);
    case "getCalls":
      return lowerer.coerceInto(call, lowerMethod(1, "assert.callTrackerGetCalls", DYN), declared);
    case "report":
      return lowerer.coerceInto(call, lowerMethod(0, "assert.callTrackerReport", DYN), declared);
    case "reset":
      return lowerMethod(1, "assert.callTrackerReset", VOID);
    case "verify":
      return lowerMethod(0, "assert.callTrackerVerify", VOID);
    default:
      return null;
  }
}
