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

function lowerCalls(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  const loc = locOf(call);
  const access = call.expression as ts.PropertyAccessExpression;
  const args = call.arguments.nodes;
  const stmts: IrStmt[] = [];
  const hold = (node: ts.Expression | undefined): string => {
    const id = lowerer.declareHiddenLocal("%callTrackerArg", DYN).id;
    stmts.push({
      kind: "varDecl",
      localId: id,
      init: node === undefined ? dynUndefinedExpr(loc) : lowerer.lowerExprExpecting(node, DYN),
      loc,
    });
    return id;
  };
  const trackerSlot = lowerer.declareHiddenLocal("%callTracker", DYN);
  stmts.push({
    kind: "varDecl",
    localId: trackerSlot.id,
    init: lowerer.lowerExprExpecting(access.expression, DYN),
    loc,
  });
  const fnSlot = hold(args[0]);
  const exactSlot = hold(args[1]);
  const restSlot = lowerer.declareHiddenLocal("%callTrackerRest", DYN_ARRAY);
  stmts.push({
    kind: "varDecl",
    localId: restSlot.id,
    init: {
      kind: "arrayLit",
      elems: args.slice(2).map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
      type: DYN_ARRAY,
      loc,
    },
    loc,
  });
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "libCall",
      fn: "assert.callTrackerCalls",
      args: [
        varRef(trackerSlot.id, DYN, loc),
        varRef(fnSlot, DYN, loc),
        varRef(exactSlot, DYN, loc),
        varRef(restSlot.id, DYN_ARRAY, loc),
      ],
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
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
  const tracker = (): IrExpr => lowerer.lowerExprExpecting(access.expression, DYN);
  const arg = (index: number): IrExpr =>
    args[index] ? lowerer.lowerExprExpecting(args[index]!, DYN) : dynUndefinedExpr(loc);
  const raw = (fn: string, values: IrExpr[], type: IrType): IrExpr =>
    ({ kind: "libCall", fn, args: values, type, loc }) as IrExpr;
  switch (name) {
    case "calls":
      return lowerer.coerceInto(call, lowerCalls(lowerer, call), declared);
    case "getCalls":
      return lowerer.coerceInto(
        call,
        raw("assert.callTrackerGetCalls", [tracker(), arg(0)], DYN),
        declared,
      );
    case "report":
      return lowerer.coerceInto(call, raw("assert.callTrackerReport", [tracker()], DYN), declared);
    case "reset":
      return raw("assert.callTrackerReset", [tracker(), arg(0)], VOID);
    case "verify":
      return raw("assert.callTrackerVerify", [tracker()], VOID);
    default:
      return null;
  }
}
