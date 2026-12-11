import * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";
import { varRef } from "../../../ir/build.js";
import { F64, isUnitType, type IrExpr, type SrcLoc } from "../../../ir/ir.js";
import { positionNumber } from "../optional-arguments.js";
import { keyedHelperName } from "../stable-names.js";

/** ToNumber of a union of strings, numbers, booleans, null and undefined, as
 * `Number(value)` converts it: present numbers unbox in place, undefined is
 * NaN, null is 0 and a string parses. Returns null for other unions. This is
 * the implementation owner of the `%number.scalar` helper, shared by the
 * primitive coercions and the call-argument sinks so neither imports call
 * dispatch. */
export function lowerScalarUnionNumber(
  lowerer: Lowerer,
  arg: IrExpr,
  node: ts.Expression,
  loc: SrcLoc,
): IrExpr | null {
  if (
    arg.type.kind !== "union" ||
    !lowerer.unions
      .get(arg.type.unionId)
      ?.arms.every(
        (arm) =>
          arm.kind === "f64" || arm.kind === "string" || arm.kind === "bool" || isUnitType(arm),
      )
  )
    return null;
  const key = `number.scalar:${arg.type.unionId}`;
  let helper = lowerer.valueHelpers.get(key);
  if (!helper) {
    helper = keyedHelperName(lowerer, "%number.scalar", key);
    lowerer.valueHelpers.set(key, helper);
    const value = varRef("value.0", arg.type, loc);
    const nan: IrExpr = {
      kind: "bin",
      op: "/",
      left: { kind: "numLit", value: 0, type: F64, loc },
      right: { kind: "numLit", value: 0, type: F64, loc },
      type: F64,
      loc,
    };
    lowerer.liftedFns.push({
      name: helper,
      params: [{ localId: "value.0", name: "value", type: arg.type }],
      returnType: F64,
      locals: [{ id: "value.0", name: "value", type: arg.type, mutable: false }],
      body: [
        {
          kind: "return",
          value: positionNumber(lowerer, value, nan, node, "Number argument"),
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "call", callee: helper, args: [arg], type: F64, loc };
}
