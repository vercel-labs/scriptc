/* Member reads and `in` on an instance whose prototype Object.setPrototypeOf
 * may have replaced (Lowerer.reprototypedClasses, class-method-mutations.ts).
 *
 * Such an instance looks its methods and accessors up through the prototype
 * it was given. The declared read answers for every instance that kept its
 * class's prototype; once the runtime reports that some instance's prototype
 * changed (one global test), the read asks this instance, and a replaced one
 * takes the checked-dynamic read, which walks the prototype it has. The
 * guard reads the receiver more than once: a name or `this` is read again,
 * and any other receiver (`holder.a`, `arr[0]!`, `getA()`) is evaluated once
 * into a hidden local that the test and both arms read, so its side effects
 * run once per read. The probe that classifies the receiver's representation
 * is the lowering the hidden local is initialized with, so a receiver lowers
 * once per guard. */
import { varRef } from "../../ir/build.js";
import { BOOL, DYN, type IrExpr, type IrStmt, type SrcLoc } from "../../ir/ir.js";
import * as ts from "../ts7/adapter.js";
import { withoutParentheses } from "../outer-expressions.js";
import { mayReplacePrototype } from "./class-method-mutations.js";
import type { Lowerer } from "./lowerer.js";

/** The nodes whose declared read is being lowered inside the guard. */
const guarded = new Set<ts.Node>();

/** The receiver `node` without its parentheses, when its value is an
 * instance of a class a setPrototypeOf call may reprototype, together with
 * the value that classification lowered; null otherwise. A caller that binds
 * the receiver uses `value` rather than lowering the node again. */
export function reprototypedReceiver(
  lowerer: Lowerer,
  node: ts.Expression,
): { receiver: ts.Expression; value: IrExpr } | null {
  const receiver = withoutParentheses(node);
  const type = lowerer.mapTypeOf(lowerer.typeOf(receiver));
  if (type?.kind !== "object") return null;
  const info = lowerer.classes.get(type.className);
  if (!info || !mayReplacePrototype(lowerer, info)) return null;
  const value = lowerer.lowerExpr(receiver);
  return value.type.kind === "object" ? { receiver, value } : null;
}

/** `declared` behind the test that the receiver's prototype is its
 * class's; `dynamic` reads the boxed receiver otherwise. Null when the
 * site takes no guard (it is already being lowered inside one, or its
 * receiver is not a guarded one). */
export function reprototypedGuard(
  lowerer: Lowerer,
  site: ts.Node,
  receiverNode: ts.Expression,
  loc: SrcLoc,
  dynamic: (boxed: IrExpr) => IrExpr,
  declared: () => IrExpr,
): IrExpr | null {
  if (guarded.has(site)) return null;
  const probed = reprototypedReceiver(lowerer, receiverNode);
  if (probed === null) return null;
  const receiver = probed.receiver;
  // A name or `this` is read again where the guard needs it; any other
  // receiver is bound from the value classification lowered, and while the
  // guard lowers, lowering the receiver's node reads that bound local
  // (spreadOnceBindings).
  const once =
    ts.isIdentifier(receiver) || receiver.kind === ts.SyntaxKind.ThisKeyword
      ? null
      : bindOnce(lowerer, probed.value, loc);
  const nodes = once === null ? [] : [...new Set([receiverNode, receiver])];
  const previous = nodes.map((node) => lowerer.spreadOnceBindings.get(node));
  if (once !== null) for (const node of nodes) lowerer.spreadOnceBindings.set(node, once.value);
  guarded.add(site);
  let guard: IrExpr | null;
  try {
    guard = buildGuard(lowerer, receiver, loc, dynamic, declared);
  } finally {
    guarded.delete(site);
    nodes.forEach((node, index) => {
      const before = previous[index];
      if (before === undefined) lowerer.spreadOnceBindings.delete(node);
      else lowerer.spreadOnceBindings.set(node, before);
    });
  }
  if (guard === null || once === null) return guard;
  return {
    kind: "seqExpr",
    stmts: [once.stmt],
    result: guard,
    type: guard.type,
    loc,
  };
}

/** `init` bound to a hidden local: the declaration that stores it, and a
 * read of that local. */
function bindOnce(lowerer: Lowerer, init: IrExpr, loc: SrcLoc): { stmt: IrStmt; value: IrExpr } {
  const local = lowerer.declareHiddenLocal("%reprototypedReceiver", init.type);
  return {
    stmt: { kind: "varDecl", localId: local.id, init, loc },
    value: varRef(local.id, init.type, loc),
  };
}

/** The ternary that takes `dynamic` on a replaced prototype and `declared`
 * otherwise; null when the declared read is void. */
function buildGuard(
  lowerer: Lowerer,
  receiver: ts.Expression,
  loc: SrcLoc,
  dynamic: (boxed: IrExpr) => IrExpr,
  declared: () => IrExpr,
): IrExpr | null {
  const answer = declared();
  if (answer.type.kind === "void") return null;
  const boxed = (): IrExpr => lowerer.coerceToExpected(lowerer.lowerExpr(receiver), DYN);
  return {
    kind: "ternary",
    cond: {
      kind: "logical",
      op: "&&",
      left: { kind: "libCall", fn: "dyn.prototypesReplaced", args: [], type: BOOL, loc },
      right: { kind: "libCall", fn: "dyn.prototypeReplaced", args: [boxed()], type: BOOL, loc },
      type: BOOL,
      loc,
    },
    then: lowerer.coerceToExpected(dynamic(boxed()), answer.type),
    else_: answer,
    type: answer.type,
    loc,
  };
}
