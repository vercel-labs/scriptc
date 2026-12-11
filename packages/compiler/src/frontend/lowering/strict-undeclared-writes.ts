/* Strict-mode reads and writes of a name nothing declares, through the
 * global object. Node resolves such a reference through the global
 * environment: a name the program published on the global object
 * (`globalThis.x = 1`) is resolvable, so reads answer it and writes update
 * it, while an absent name throws the ReferenceError (a read and a write
 * alike; a compound or logical write reads first). The runtime side is the
 * existing checked-dynamic global model (global.bindingHas,
 * global.bindingValue, global.undefRead, and dyn.keySet on the global
 * object), so no entry point is added for it. */
import * as ts from "../ts7/adapter.js";
import { BOOL, DYN, STRING, VOID, type IrExpr, type IrStmt, type SrcLoc } from "../../ir/ir.js";
import { isJsSourceFile, isJsWriteTarget7, isStrictCode } from "../program.js";
import type { Lowerer } from "./lowerer.js";
import { lowerSloppyGlobalReceiver } from "./lower-global-value.js";

/** The pieces of a strict read-modify-write through the global object for a
 * name nothing declares: the guard Node's GetValue performs (an absent name
 * throws the ReferenceError before the right side evaluates), the
 * checked-dynamic read of the published property, and the property write.
 * Null unless the target is a strict-mode JavaScript write to an undeclared
 * name. */
export function strictUndeclaredGlobalTarget(
  lowerer: Lowerer,
  name: ts.Identifier,
  loc: SrcLoc,
): { guard: IrStmt; read: IrExpr; write: (value: IrExpr) => IrStmt } | null {
  if (!isJsSourceFile(ts.getSourceFileOfNode(name)) || !isJsWriteTarget7(name)) return null;
  if (!isStrictCode(name) || lowerer.resolveValueSymbol(name) !== null) return null;
  const key = (): IrExpr => ({ kind: "strLit", value: name.text, type: STRING, loc });
  const has: IrExpr = { kind: "libCall", fn: "global.bindingHas", args: [key()], type: BOOL, loc };
  const absent: IrExpr = {
    kind: "libCall",
    fn: "global.undefRead",
    args: [key()],
    type: VOID,
    loc,
  };
  const guard: IrStmt = {
    kind: "if",
    cond: has,
    then: [],
    else_: [{ kind: "exprStmt", expr: absent, loc }],
    loc,
  };
  const read: IrExpr = {
    kind: "libCall",
    fn: "global.bindingValue",
    args: [key()],
    type: DYN,
    loc,
  };
  const write = (value: IrExpr): IrStmt => ({
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "dyn.keySet",
      args: [lowerSloppyGlobalReceiver(lowerer, name, loc), key(), value],
      type: VOID,
      loc,
    },
    loc,
  });
  return { guard, read, write };
}
