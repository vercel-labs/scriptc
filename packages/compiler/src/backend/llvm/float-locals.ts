import type { IrExpr, IrFunction, IrStmt } from "../../ir/ir.js";
import { everyExprChild, everyStmtChild } from "../../ir/traverse.js";

/** Number locals whose every write is a single-precision value, so a
 * `float` slot can be their only storage: a write's double is already a
 * float (`Math.fround(...)`, or a literal `Math.fround` leaves unchanged),
 * so narrowing it to the slot is exact, and a read widens the float back
 * to the same double, signed zero, infinities, NaN and subnormals included.
 *
 * The point is the loop-carried value. A double slot leaves a double phi
 * in the loop, and LLVM narrows `Math.fround(s + Math.fround(a[i] * b[i]))`
 * to a float add only for operands it sees as widened floats, which a phi
 * that starts at a constant never is: every iteration then widens,
 * adds in double and narrows again on the dependency chain. With a float
 * slot the phi is a float and the chain is one float add per element, the
 * same rounding as before.
 *
 * Only a local written inside a loop, with at least one `Math.fround`
 * write, qualifies, so code without that shape compiles as before. For-of,
 * catch and counted-loop bindings, parameters, `++`/`--`, captured, boxed
 * and TDZ locals keep their double storage, as do async functions and
 * generators, whose locals live in coroutine frames. `excluded` names
 * further locals the caller reads through other storage. `values` are the
 * written values the proof covers; the emitter stores no other. */
export function findFloatLocals(
  fn: IrFunction,
  excluded: ReadonlySet<string>,
): { locals: Set<string>; values: ReadonlySet<IrExpr> } {
  const locals = new Set<string>();
  const values = new Set<IrExpr>();
  if (fn.async || fn.generator) return { locals, values };
  const candidates = new Set<string>();
  for (const local of fn.locals) {
    if (local.type.kind !== "f64" || local.boxed || local.tdz) continue;
    if (excluded.has(local.id)) continue;
    candidates.add(local.id);
  }
  for (const capture of [...(fn.captures ?? []), ...(fn.classCaptures ?? [])])
    candidates.delete(capture.localId);
  for (const param of fn.params) candidates.delete(param.localId);
  if (candidates.size === 0) return { locals, values };
  const disqualified = new Set<string>();
  const rounded = new Set<string>();
  const inLoop = new Set<string>();
  const written = new Map<string, IrExpr[]>();
  let loopDepth = 0;
  const write = (id: string, value: IrExpr | null): void => {
    if (!candidates.has(id)) return;
    if (value === null || !floatValue(value)) {
      disqualified.add(id);
      return;
    }
    if (value.kind === "libCall") rounded.add(id);
    if (loopDepth > 0) inLoop.add(id);
    let list = written.get(id);
    if (list === undefined) written.set(id, (list = []));
    list.push(value);
  };
  const expr = (node: IrExpr): boolean => {
    if (node.kind === "assignExpr") write(node.localId, node.value);
    else if (node.kind === "incDec") disqualified.add(node.localId);
    else if (node.kind === "closure" || node.kind === "classRef")
      for (const id of node.captures ?? []) disqualified.add(id);
    return everyExprChild(node, expr, stmt);
  };
  const stmt = (node: IrStmt): boolean => {
    if (node.kind === "varDecl") write(node.localId, node.init);
    else if (node.kind === "assign") write(node.localId, node.value);
    else if (node.kind === "forOf") disqualified.add(node.localId);
    else if (node.kind === "tryCatch" && node.catchLocalId) disqualified.add(node.catchLocalId);
    // A counted loop's binding takes an integer induction slot.
    if (node.kind === "for" && node.init?.kind === "varDecl") disqualified.add(node.init.localId);
    const loop =
      node.kind === "for" ||
      node.kind === "forOf" ||
      node.kind === "while" ||
      node.kind === "doWhile";
    if (loop) loopDepth++;
    const result = everyStmtChild(node, expr, stmt);
    if (loop) loopDepth--;
    return result;
  };
  fn.body.every(stmt);
  for (const [id, list] of written) {
    if (disqualified.has(id) || !rounded.has(id) || !inLoop.has(id)) continue;
    locals.add(id);
    for (const value of list) values.add(value);
  }
  return { locals, values };
}

/** Whether every value of `expr` is a double that a float holds exactly. */
function floatValue(expr: IrExpr): boolean {
  if (expr.kind === "libCall") return expr.fn === "math.fround";
  return expr.kind === "numLit" && Object.is(Math.fround(expr.value), expr.value);
}
