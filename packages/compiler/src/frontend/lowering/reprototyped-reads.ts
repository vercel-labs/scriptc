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
 * run once per read. */
import { varRef } from "../../ir/build.js";
import { BOOL, DYN, type IrExpr, type SrcLoc } from "../../ir/ir.js";
import * as ts from "../ts7/adapter.js";
import { withoutParentheses } from "../outer-expressions.js";
import { mayReplacePrototype } from "./class-method-mutations.js";
import type { Lowerer } from "./lowerer.js";

/** The nodes whose declared read is being lowered inside the guard. */
const guarded = new Set<ts.Node>();

/** The receiver `node` without its parentheses, when its value is an
 * instance of a class a setPrototypeOf call may reprototype; null
 * otherwise. */
export function reprototypedReceiver(lowerer: Lowerer, node: ts.Expression): ts.Expression | null {
  const receiver = withoutParentheses(node);
  const type = lowerer.mapTypeOf(lowerer.typeOf(receiver));
  if (type?.kind !== "object") return null;
  const info = lowerer.classes.get(type.className);
  if (!info || !mayReplacePrototype(lowerer, info)) return null;
  return lowerer.lowerExpr(receiver).type.kind === "object" ? receiver : null;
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
  const receiver = reprototypedReceiver(lowerer, receiverNode);
  if (receiver === null) return null;
  // A name or `this` is read again where the guard needs it; any other
  // receiver is evaluated once into a hidden local, and while the guard
  // lowers, lowering the receiver's node reads that local
  // (spreadOnceBindings).
  const once =
    ts.isIdentifier(receiver) || receiver.kind === ts.SyntaxKind.ThisKeyword
      ? null
      : bindOnce(lowerer, receiver, loc);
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
    stmts: [{ kind: "varDecl", localId: once.localId, init: once.init, loc }],
    result: guard,
    type: guard.type,
    loc,
  };
}

/** The receiver lowered once, the hidden local it is stored in, and a read
 * of that local. */
function bindOnce(
  lowerer: Lowerer,
  receiver: ts.Expression,
  loc: SrcLoc,
): { init: IrExpr; localId: string; value: IrExpr } {
  const init = lowerer.lowerExpr(receiver);
  const local = lowerer.declareHiddenLocal("%reprototypedReceiver", init.type);
  return { init, localId: local.id, value: varRef(local.id, init.type, loc) };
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
