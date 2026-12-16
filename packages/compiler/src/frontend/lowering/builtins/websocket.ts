import * as ts from "../../ts7/adapter.js";
import { type Lowerer, own } from "../lowerer.js";
import { locOf } from "../../program.js";
import { BOOL, DYN, F64, type IrExpr } from "../../../ir/ir.js";
import { dynUndefinedExpr, varRef } from "../../../ir/build.js";

/* The global WebSocket client. Node 24's global is WHATWG's WebSocket over
 * a native connect: the constructor validates its URL and subprotocols, the
 * handshake upgrades an HTTP/1.1 connection, and the connection carries
 * RFC 6455 frames. The value is a checked-dynamic handle (the runtime's
 * scr_websocket.c) whose members the dynamic tier answers, so the lowering
 * covers construction, the readyState constants and instanceof; the handle's
 * EventTarget side (`addEventListener`, the `onopen`/`onmessage`/`onerror`/
 * `onclose` attributes, `send`, `close`, `readyState`, `url`, `protocol`,
 * `extensions`, `bufferedAmount`, `binaryType`) dispatches at run time. */

/** Whether `node` names the standard library's WebSocket global. */
export function isWebSocketGlobal(lowerer: Lowerer, node: ts.Expression): boolean {
  return lowerer.isStdlibGlobal(node, "WebSocket");
}

/** Node's WebSocket readyState constants, which are static properties of
 * the constructor (`WebSocket.OPEN` etc.). */
const READY_STATES: Record<string, number | undefined> = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
};

/** Property READS on THE `WebSocket` global: the readyState constants bake
 * as number literals, after the receiver's own evaluation when the read
 * names the global through an awaited literal import. Every other member
 * read keeps its own lowering or its fence. Null for non-WebSocket
 * receivers. */
export function lowerWebSocketStaticProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  const member = lowerer.stdlibGlobalMember(expr, "WebSocket");
  if (member === null) return null;
  // The table is a plain object literal, so a bare index would also find
  // Object.prototype members ("toString", "valueOf", "hasOwnProperty",
  // "constructor") and bake an inherited function as a number.
  const value = own(READY_STATES, member);
  if (value === undefined) return null;
  const loc = locOf(expr);
  const constant: IrExpr = { kind: "numLit", value, type: F64, loc };
  const load = lowerer.httpMemberReceiverLoad(expr.expression, loc);
  return load === null
    ? constant
    : { kind: "seqExpr", stmts: [load], result: constant, type: F64, loc };
}

/** `value instanceof WebSocket`, or null when the right side is something
 * else. Both operands evaluate left to right; the left value reaches the
 * runtime as a checked-dynamic value, and only a WebSocket handle answers
 * true — the prototype walk Node's interface instances take. A right side
 * that names the global through an awaited literal import runs its await
 * after the left operand, where the source evaluates it. */
export function lowerWebSocketInstanceOf(
  lowerer: Lowerer,
  expr: ts.BinaryExpression,
): IrExpr | null {
  if (!isWebSocketGlobal(lowerer, expr.right)) return null;
  const loc = locOf(expr);
  const load = lowerer.httpMemberReceiverLoad(expr.right, loc);
  const left = lowerer.lowerExprExpecting(expr.left, DYN);
  if (load === null) return { kind: "libCall", fn: "websocket.is", args: [left], type: BOOL, loc };
  const held = lowerer.declareHiddenLocal("%webSocketTested", DYN);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: held.id, init: left, loc }, load],
    result: {
      kind: "libCall",
      fn: "websocket.is",
      args: [varRef(held.id, DYN, loc)],
      type: BOOL,
      loc,
    },
    type: BOOL,
    loc,
  };
}

/** `new WebSocket(url[, protocols])`: the two arguments the constructor reads
 * evaluate in source order and reach the runtime as checked-dynamic values,
 * which coerce and validate them as Node does (a bad URL, scheme, fragment or
 * subprotocol value throws a catchable SyntaxError DOMException; the
 * handshake itself is asynchronous and reports through the object's events).
 * Surplus arguments exist only for their effects, so they are lowered as
 * discarded expression statements and evaluated after the two the
 * constructor reads, in source order; a value that cannot become a
 * checked-dynamic value still runs for its effect. A callee that names the
 * global through an awaited literal import runs its await before them. */
export function lowerWebSocketNew(lowerer: Lowerer, expr: ts.NewExpression): IrExpr | null {
  if (!isWebSocketGlobal(lowerer, expr.expression)) return null;
  const nodes = expr.arguments?.nodes ?? [];
  if (nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(
      "WebSocket constructor with spread arguments",
      expr,
      "use new WebSocket(url[, protocols])",
    );
  }
  const loc = locOf(expr);
  const load = lowerer.httpMemberReceiverLoad(expr.expression, loc);
  const used = nodes.slice(0, 2).map((arg) => lowerer.lowerExprExpecting(arg, DYN));
  while (used.length < 2) used.push(dynUndefinedExpr(loc));
  // Only url and protocols reach the runtime, so the rest are lowered as
  // discarded expression statements (as a standalone statement would be): a
  // surplus value that cannot become a checked-dynamic value must still run,
  // and a conditional whose arms are void calls still selects its branch.
  const surplus = nodes.slice(2);
  if (surplus.length === 0) {
    const call: IrExpr = { kind: "libCall", fn: "websocket.new", args: used, type: DYN, loc };
    return load === null ? call : { kind: "seqExpr", stmts: [load], result: call, type: DYN, loc };
  }
  const url = lowerer.declareHiddenLocal("%webSocketUrl", DYN);
  const protocols = lowerer.declareHiddenLocal("%webSocketProtocols", DYN);
  return {
    kind: "seqExpr",
    stmts: [
      ...(load === null ? [] : [load]),
      { kind: "varDecl", localId: url.id, init: used[0]!, loc },
      { kind: "varDecl", localId: protocols.id, init: used[1]!, loc },
      ...surplus.map((arg) => lowerer.lowerExprStatement(arg)),
    ],
    result: {
      kind: "libCall",
      fn: "websocket.new",
      args: [varRef(url.id, DYN, loc), varRef(protocols.id, DYN, loc)],
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}
