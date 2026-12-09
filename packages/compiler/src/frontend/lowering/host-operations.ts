/* hostOperation (@scriptc/experimental, P3): a promise settled by the
 * embedding host. The call lowers to a libCall the emitter turns into the
 * runtime's slot-indexed operation start; the profile's declared operation
 * list and the literal-name check run in library/prepare.ts (SC4027), which
 * has the profile. Here we only reject shapes the lowering cannot carry. */
import { STRING, UNDEFINED_T, type IrExpr, type IrType } from "../../ir/ir.js";
import { experimentalImportOf } from "../experimental-import.js";
import { locOf } from "../program.js";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";

const BYTES: IrType = { kind: "bytes", elem: "u8" };
const PROMISE_BYTES: IrType = { kind: "promise", inner: BYTES };

export function lowerHostOperationCall(lowerer: Lowerer, expr: ts.CallExpression): IrExpr | null {
  const callee = expr.expression;
  if (!ts.isIdentifier(callee)) return null;
  const member = experimentalImportOf(lowerer.program, callee);
  if (member === "setHostOperationHandler") {
    lowerer.hostLoopRefusal(
      "setHostOperationHandler is a Node.js test-harness hook; compiled scriptc code must use hostOperation(name, payload?)",
      expr,
    );
  }
  if (member !== "hostOperation") return null;
  const loc = locOf(expr);
  if (expr.questionDotToken !== undefined)
    lowerer.noLowering(
      "an optional hostOperation call",
      expr,
      "call hostOperation(name, payload?) directly",
    );
  const args = expr.arguments.nodes;
  if (args.some((argument) => ts.isSpreadElement(argument)))
    lowerer.noLowering("hostOperation with a spread argument", expr);
  if (args.length < 1 || args.length > 2)
    lowerer.noLowering(
      `hostOperation with ${args.length} arguments`,
      expr,
      "call hostOperation(name, payload?)",
    );
  const name = args[0]!;
  // A non-literal name is lowered as an expression; library/prepare emits
  // SC4027 for it (the emitter only sees literal names).
  const nameIr = ts.isStringLiteral(name)
    ? { kind: "strLit" as const, value: name.text, type: STRING, loc }
    : lowerer.coerceInto(name, lowerer.lowerExpr(name), STRING);
  const payload: IrExpr =
    args.length === 2
      ? lowerer.coerceInto(args[1]!, lowerer.lowerExpr(args[1]!), BYTES)
      : { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc };
  return {
    kind: "libCall",
    fn: "hostOperation",
    args: [nameIr, payload],
    type: PROMISE_BYTES,
    loc,
  };
}
