import { cjsPartialCaptureVar } from "../cjs-exports-object.js";
import { isNavigatorGlobal } from "../builtins/navigator.js";
import { isTerminalStreamMethodRead } from "../builtins/process.js";
import { memberCallHolder, withMemberCallReceiver } from "../member-call-receivers.js";
import { shadowedHandleMember } from "../handle-properties.js";
import { SNAPSHOT_GLOBALS, stdlibGlobalNameOf } from "../surfaces.js";
import { reflectOverNamespaceExpr } from "../builtin-namespace-probe.js";
import { completeFuncValueArgs } from "../call-arguments.js";
import { overloadValueResult } from "../lower-calls.js";
import { dynUndefinedExpr } from "../../../ir/build.js";
import * as ts from "../../ts7/adapter.js";
import { DYN, STRING, UNDEFINED_T, VOID, isUnitType, typeEquals } from "../../../ir/ir.js";
import type { IrExpr, IrStmt, SrcLoc } from "../../../ir/ir.js";
import { isJsSourceFile, isNodeEsmFile, locOf } from "../../program.js";
import type { Lowerer } from "../lowerer.js";
import { tryLowerExpression } from "./try-lower-expression.js";
import { constituentTypes } from "../../ts7/checker.js";

/** One optional-chain STEP: `a?.b`, `a?.m(...)`, `a?.[i]` (the token on
 * the member access) and `f?.()` (the token on the call). The receiver
 * lowers once; when it is a unit-armed union, the
 * member/call lowers exactly as its non-optional spelling would — the
 * receiver node reads back as the chain's bound narrowed value
 * (chainRecv) and types as its non-nullish type — and the whole thing
 * becomes an optChain node: tag test, undefined on the unit path (JS:
 * null receivers still yield undefined), the body lazily otherwise,
 * argument side effects included. A receiver the checker types
 * never-nullish makes `?.` behave exactly like `.` — the guard folds
 * away and the plain lowering is the value (trust-the-checker, like
 * ??'s fold). Multi-step TAILS (`a?.b.c`, `x?.trim().toLowerCase()`)
 * short-circuit whole: the guarded member step is the chain's dot and
 * every later step lowers inside the guard, checker-narrowed non-nullish
 * (see chainTailDot). Multiple present variants keep their tag until the
 * guarded body retags them to the non-nullish receiver type. */
/** The unhandled `?.`-carrying MEMBER step in this node's receiver
 * spine, when the node is the TAIL of an optional chain whose token sits
 * deeper — `x?.trim().toLowerCase()` reads nothing past the guard when x
 * is nullish, so the whole tail must lower inside it. Walks
 * property/element accesses and call steps only (parens and `!` break
 * the chain per the grammar: `(a?.b).c` throws on undefined in JS, while
 * an unparenthesized `a?.b!.c` stays one chain, as TypeScript emits it);
 * the node's OWN token — and a call's immediate callee token — are the
 * plain entries' cases, not tails, and handled markers make the chain
 * lowering's re-dispatch walk past its own step. `f?.()` steps stay out
 * (a call carrying the token has no member step to re-enter — the
 * split-it fence keeps them). */
function chainTailDot(
  lowerer: Lowerer,
  expr: ts.Expression,
): ts.PropertyAccessExpression | ts.ElementAccessExpression | null {
  let cur: ts.Expression = expr;
  for (;;) {
    // An active chain's bound receiver read is a LEAF — its own token
    // was consumed by the chain that bound it.
    if (lowerer.chainRecvByNode.has(cur)) return null;
    if (ts.isNonNullExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (ts.isCallExpression(cur)) {
      // `f?.()` steps route through their own entry (or are being
      // handled); a deeper token under one is that chain's business.
      if (cur.questionDotToken) return null;
      cur = cur.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
      if (cur.questionDotToken) {
        // The node's own token and a call's immediate callee token are
        // the plain entries' cases; a handled one is mid-re-dispatch
        // (its receiver read, further down, ends the walk). The walk
        // NEVER continues past an unhandled deeper token: that guard is
        // where this tail's chain enters — anything below it belongs to
        // the receiver's own (nested) chain.
        if (cur === expr || lowerer.chainHandled.has(cur)) {
          cur = cur.expression;
          continue;
        }
        if (ts.isCallExpression(expr) && expr.expression === cur) return null;
        return cur;
      }
      cur = cur.expression;
      continue;
    }
    return null;
  }
}

/** The call whose `?.` guard a CALL TAIL short-circuits with: `f?.()(arg)`,
 * `a.m?.()(arg)`, `f?.()[i](arg)`. A call chained directly on an optional
 * call reads nothing when that call's callee is nullish — JS answers
 * undefined for the whole chain instead of throwing on the call of undefined
 * — so the outer call lowers INSIDE the guard, on the guarded call's result,
 * exactly like a member tail's later steps. `chainTailInner` names the last
 * call before the first `?.` token; this is that call when it carries the
 * live guard itself or in its own callee spine (`f?.()`, `a.m?.()`) and the
 * node above it is a non-optional call. Null for the steps the plain entries
 * own: a token on `expr` itself (`f?.()`, `a?.m()`), a token on `expr`'s
 * immediate callee member (`a?.b(arg)` — the same plain entry), and a guard
 * already being lowered (the chain's own re-dispatch and its bound receiver
 * reads). */
function chainTailCall(lowerer: Lowerer, expr: ts.Expression): ts.CallExpression | null {
  if (!ts.isCallExpression(expr) || expr.questionDotToken) return null;
  if (lowerer.chainRecvByNode.has(expr) || lowerer.chainHandled.has(expr)) return null;
  const inner = chainTailInner(expr);
  if (inner === null || inner === expr) return null;
  if (lowerer.chainRecvByNode.has(inner) || lowerer.chainHandled.has(inner)) return null;
  return hasOptionalChainGuard(inner, lowerer) ? inner : null;
}

/** True when `expr` is `require.main.filename` (either dot optional) on
 * the AMBIENT CommonJS require — the entry-module identity read. The
 * value is the ENTRY file's path, a compile-time constant like
 * __filename; ESM files stay out (Node never defines require there —
 * the ambient symbol would not resolve anyway). Shared by the property
 * lowering (the fold) and lowerStringMethodCall's receiver gate (the
 * checker types the chain `string | undefined`, but the folded receiver
 * IS a string). */
export function isRequireMainFilename(lowerer: Lowerer, expr: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expr) || expr.name.text !== "filename") return false;
  const main = expr.expression;
  if (!ts.isPropertyAccessExpression(main) || main.name.text !== "main") return false;
  if (!lowerer.isStdlibGlobal(main.expression, "require")) return false;
  return !isNodeEsmFile(ts.getSourceFileOfNode(expr), lowerer.program);
}

export function isOptionalChainTail(lowerer: Lowerer, expr: ts.Expression): boolean {
  const tail = chainTailDot(lowerer, expr);
  // A CALL tail (`f?.()(arg)`): the guard sits behind an optional call, so
  // no member step carries it — the call step does (chainTailCall). The
  // whole chain short-circuits with that guard, so the outer call is a tail
  // exactly as `x?.trim().toLowerCase()`'s later steps are.
  if (!tail) return chainTailCall(lowerer, expr) !== null;
  const recvTs = lowerer.typeOf(tail.expression);
  // An `any` receiver short-circuits the whole tail too: `a?.b.c` reads
  // `.c` normally once `a` is present.
  if (recvTs.flags & ts.TypeFlags.Any) return true;
  const recvT = lowerer.mapTypeOf(recvTs);
  if (recvT?.kind === "dyn") return true;
  if (recvT?.kind === "union") {
    const def = lowerer.unions.get(recvT.unionId);
    if (def?.arms.some(isUnitType)) return true;
  }
  // The checker calls the receiver present, but an unchecked read (`a[0]`
  // past the end, a missing index-signature key) can still lower to an
  // undefined-armed value, and `a[0]?.b.c` must then short-circuit `.c`
  // too. The chain lowering inspects the lowered receiver: a present value
  // re-dispatches the plain lowering, so only genuinely optional receivers
  // change shape. A conditional or logical expression that carries such a
  // read in an arm carries the absent arm through, so it qualifies too
  // (`(flag ? capture : capture)?.inner.label`).
  return chainReceiverMayBeAbsent(lowerer, tail.expression);
}

/** Whether the lowered value of `node` can hold a hidden undefined the
 * checker type does not admit: the runtime-optional origins the lowerer
 * already names, and the lazy logical/conditional operators that carry an
 * operand's absent arm through to their result. */
function chainReceiverMayBeAbsent(lowerer: Lowerer, node: ts.Expression): boolean {
  let e: ts.Expression = node;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  if (lowerer.isRuntimeOptionalOrigin(e)) return true;
  if (
    ts.isConditionalExpression(e) &&
    (chainReceiverMayBeAbsent(lowerer, e.whenTrue) ||
      chainReceiverMayBeAbsent(lowerer, e.whenFalse))
  )
    return true;
  if (
    ts.isBinaryExpression(e) &&
    (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      e.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) &&
    (chainReceiverMayBeAbsent(lowerer, e.left) || chainReceiverMayBeAbsent(lowerer, e.right))
  )
    return true;
  return false;
}

/** True when an EARLIER step of this access chain carries `?.` — JS
 * short-circuits the whole tail (`a?.b.c` reads nothing when a is
 * nullish), so a dyn tail read must answer undefined instead of
 * throwing. Walks the receiver spine only; the argument of the access
 * itself is not part of the guard. Parentheses end the chain
 * (`(a?.b).c` reads `.c` from undefined); `!` does not. */
export function hasOptionalChainGuard(expr: ts.Expression, lowerer?: Lowerer): boolean {
  let cur: ts.Expression = expr;
  for (;;) {
    if (ts.isNonNullExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (
      ts.isPropertyAccessExpression(cur) ||
      ts.isElementAccessExpression(cur) ||
      ts.isCallExpression(cur)
    ) {
      // Inside an optional chain's guarded body (dynamic reads pass the
      // lowerer), the enclosing optChain already short-circuits on the
      // consumed token, so the steps above it read normally: `a?.b.c`
      // throws when `a.b` is undefined.
      if (cur.questionDotToken) return lowerer === undefined || !lowerer.chainHandled.has(cur);
      cur = cur.expression;
      continue;
    }
    return false;
  }
}

/** `recv.m` where `m` is a required method the standard library declares
 * and `recv` itself is a non-optional, never-nullish typed receiver. */
function alwaysPresentStdlibMethod(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.questionDotToken) return false;
  if (hasOptionalChainGuard(node.expression)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(node.name);
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Method) || symbol.flags & ts.SymbolFlags.Optional)
    return false;
  if (!lowerer.isStdlibSymbol(symbol)) return false;
  // A process stream has its terminal methods only on a terminal.
  if (isTerminalStreamMethodRead(lowerer, node)) return false;
  const nullable =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null |
    ts.TypeFlags.Void;
  const receiverType = lowerer.checker.getTypeAtLocation(node.expression);
  const calleeType = lowerer.checker.getTypeAtLocation(node);
  const parts = (type: ts.Type): readonly ts.Type[] =>
    type.flags & ts.TypeFlags.Union ? constituentTypes(type) : [type];
  return (
    parts(receiverType).every((part) => !(part.flags & nullable)) &&
    parts(calleeType).every((part) => !(part.flags & nullable))
  );
}

/** `f?.()` where the checker types the callee never-nullish: the guard can
 * never short-circuit, so the step IS `f()`. `any`/`unknown` stay out — a
 * type that could hold anything could hold nullish. */
function neverNullishCallee(lowerer: Lowerer, node: ts.Expression): boolean {
  const nullable =
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown |
    ts.TypeFlags.Undefined |
    ts.TypeFlags.Null |
    ts.TypeFlags.Void;
  const parts = (type: ts.Type): readonly ts.Type[] =>
    type.flags & ts.TypeFlags.Union ? constituentTypes(type) : [type];
  return parts(lowerer.typeOf(node)).every((part) => !(part.flags & nullable));
}

/** `proc?.env` for `const proc = (globalThis as { process?: P }).process`,
 * and `globalThis.process?.env`: the receiver is a global Node always
 * defines (a snapshot alias is plumbing for the global itself), so the
 * guarded step is the plain member read (the navigator rule). */
function alwaysDefinedGlobal(lowerer: Lowerer, node: ts.Expression): boolean {
  let inner = node;
  while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
  // The bare global's own spelling keeps its existing path, except the
  // globals Node always defines: `process?.env.NODE_ENV` is the plain read
  // (an alias or `globalThis.process` was already admitted below, through
  // stdlibGlobalAliases), and so is `globalThis?.crypto`, because the global
  // object itself is never nullish whatever member it names.
  if (ts.isIdentifier(inner)) {
    const symbol = lowerer.resolveValueSymbol(inner);
    if (symbol === null) return false;
    const bareName = stdlibGlobalNameOf(lowerer, inner);
    if (
      bareName !== "process" &&
      bareName !== "globalThis" &&
      !lowerer.stdlibGlobalAliases.has(symbol)
    )
      return false;
  } else if (!ts.isPropertyAccessExpression(inner)) {
    return false;
  }
  const name = stdlibGlobalNameOf(lowerer, inner);
  return name !== null && SNAPSHOT_GLOBALS.has(name);
}

/** The receiver an optional call of a member (`x.f?.()`) passes, while that
 * call lowers (member-call-receivers.ts). */
const optionalCallReceivers = new Map<ts.CallExpression, IrExpr | null>();

/** A member operation on the tail of an optional chain whose guard sits
 * behind an optional CALL (`x?.m?.(...).p()`, `getDate?.().getTime()`,
 * `f?.().x`). JavaScript short-circuits the WHOLE tail when that call's
 * callee is nullish; when the callee is present its result runs the tail,
 * so a nullish result throws on a non-optional member exactly as Node does.
 * The chain lowering binds holder and callee once and hands the call's
 * result to this tail, which lowers INSIDE the guard. `consumed` is set
 * once a guarded chain accepted it; a guard that folds away (`?.` on a
 * never-nullish callee) leaves it false so the plain path lowers the tail. */
export interface OptionalChainTail {
  /** The optional call that guards the tail (the tail's receiver). */
  inner: ts.CallExpression;
  /** The tail expression lowered on the call's result. */
  tail: ts.Expression;
  consumed: boolean;
}

/** In a JavaScript source an unchecked element or member read can be
 * nullish at runtime whatever the checker infers (a hole, an out-of-range
 * index, a missing key): `?.` must still short-circuit on the value Node
 * sees. Box such a callee into the checked-dynamic tree so the guard tests
 * the runtime value instead of trusting the declared type. */
function boxRuntimeOptionalCallee(lowerer: Lowerer, node: ts.Expression, value: IrExpr): IrExpr {
  if (value.type.kind === "dyn") return value;
  // A bare null/undefined callee can never be called: the chain's unit path
  // short-circuits it, and there is nothing to box.
  if (isUnitType(value.type)) return value;
  if (
    value.type.kind === "union" &&
    (lowerer.unions.get(value.type.unionId)?.arms.some(isUnitType) ?? false)
  )
    return value;
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(node)) ||
    !(ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) ||
    !lowerer.dynConvertible(value.type)
  )
    return value;
  return lowerer.coerceToExpected(value, DYN);
}

export function lowerOptionalChain(
  lowerer: Lowerer,
  expr: ts.CallExpression | ts.PropertyAccessExpression | ts.ElementAccessExpression,
): IrExpr {
  // `x.f?.()`: the call passes `x` as its receiver, as `x.f()` does.
  if (ts.isCallExpression(expr) && expr.questionDotToken && !optionalCallReceivers.has(expr)) {
    const holder = memberCallHolder(lowerer, expr);
    if (holder !== null)
      return withMemberCallReceiver(lowerer, expr, holder, (receiver) => {
        optionalCallReceivers.set(expr, receiver ?? null);
        try {
          return lowerOptionalChain(lowerer, expr);
        } finally {
          optionalCallReceivers.delete(expr);
        }
      });
  }
  const loc = locOf(expr);
  // The node CARRYING the ?. token and the receiver expression it guards.
  let dotNode: ts.Node;
  let recvNode: ts.Expression;
  if (ts.isCallExpression(expr) && expr.questionDotToken && !lowerer.chainHandled.has(expr)) {
    dotNode = expr; // f?.()
    recvNode = expr.expression;
  } else if (
    ts.isCallExpression(expr) &&
    (ts.isPropertyAccessExpression(expr.expression) ||
      ts.isElementAccessExpression(expr.expression)) &&
    expr.expression.questionDotToken &&
    !lowerer.chainHandled.has(expr.expression)
  ) {
    dotNode = expr.expression; // a?.m()
    recvNode = expr.expression.expression;
  } else if (
    (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) &&
    expr.questionDotToken &&
    !lowerer.chainHandled.has(expr)
  ) {
    dotNode = expr; // a?.b / a?.[i]
    recvNode = expr.expression;
  } else {
    // TAIL entry: the token sits deeper in the receiver spine and JS
    // short-circuits the WHOLE tail with it (`x?.trim().toLowerCase()`
    // reads nothing when x is nullish). The guarded member step becomes
    // the chain's dot; every step above it lowers inside the guard, its
    // checker type narrowed non-nullish below (the tag test proved it).
    const tail = chainTailDot(lowerer, expr);
    if (!tail) {
      // `f?.()(arg)`: a call chained on an optional CALL. Its guard is the
      // inner call's own `?.` (or one in that call's spine), so there is no
      // member step to name as the chain's dot: enter at the guarded call
      // and lower this call, the rest of the tail, inside the guard. A
      // guard that folds away (a never-nullish callee) re-lowers this call
      // with the guard marked handled, so the plain call is the value.
      const inner = chainTailCall(lowerer, expr);
      if (inner !== null) {
        const lowered = runChainTail(lowerer, inner, expr);
        if (lowered !== null) return lowered;
      }
      // A `f?.()` step under a member tail, or no token at all (a
      // dispatch bug): short-circuiting those is not modeled.
      lowerer.unsupported(
        "SC1090",
        expr,
        "multi-step optional chains (split them: const v = a?.b; then use v?.c)",
      );
    }
    dotNode = tail;
    recvNode = tail.expression;
  }
  // `h.getSetCookie?.()`: a required standard-library METHOD on a
  // never-nullish receiver always exists, so `?.()` is the plain call.
  // Native handle methods have no first-class value to guard; when the
  // method read itself has no lowering, re-dispatch the plain call (which
  // reports its own diagnostics) instead of failing on the value read.
  // `navigator?.userAgent`: Node's navigator global is never nullish and
  // has no value form, so the guarded step is the plain member read.
  if (isNavigatorGlobal(lowerer, recvNode) || alwaysDefinedGlobal(lowerer, recvNode)) {
    lowerer.chainHandled.add(dotNode);
    try {
      return lowerer.lowerExpr(expr);
    } finally {
      lowerer.chainHandled.delete(dotNode);
    }
  }
  // `process.getBuiltinModule("node:os")?.arch()`, `ns?.member`: a builtin
  // module's namespace object is never nullish, and its members lower at
  // their access sites (the namespace has no value form to guard), so the
  // guarded step is the plain member access. The member answers statically
  // but the receiver still evaluates first: `loadOs()?.arch()` calls loadOs
  // and keeps its side effects and exceptions, as Node does.
  if (
    ts.isPropertyAccessExpression(dotNode) &&
    lowerer.builtinNamespaceModuleOf(recvNode) !== null
  ) {
    lowerer.chainHandled.add(dotNode);
    try {
      return reflectOverNamespaceExpr(lowerer, recvNode, lowerer.lowerExpr(expr), locOf(expr));
    } finally {
      lowerer.chainHandled.delete(dotNode);
    }
  }
  // `d?.getTime()` on a handle whose JavaScript shadows `getTime`: the
  // guard cannot short-circuit a receiver the checker types never nullish,
  // so the step is the plain call, which reads the own property
  // (handle-properties.ts) instead of the native member.
  if (
    dotNode === expr.expression &&
    ts.isCallExpression(expr) &&
    neverNullishCallee(lowerer, recvNode) &&
    (ts.isPropertyAccessExpression(expr.expression) ||
      ts.isElementAccessExpression(expr.expression)) &&
    shadowedHandleMember(lowerer, expr.expression)
  ) {
    lowerer.chainHandled.add(dotNode);
    try {
      return lowerer.lowerExpr(expr);
    } finally {
      lowerer.chainHandled.delete(dotNode);
    }
  }
  let loweredReceiver: IrExpr | null;
  // `rmSync?.(…)`: a callee the checker types never-nullish whose value has
  // NO lowering at all — a module function exists only as a call (its value
  // form is fenced). The guard cannot short-circuit, so the step is the
  // plain call; re-dispatch it and let it report its own diagnostics when
  // it has no lowering either.
  if (
    dotNode === expr &&
    ts.isCallExpression(expr) &&
    !alwaysPresentStdlibMethod(lowerer, recvNode) &&
    // A process stream's terminal method is optional and has no value form
    // either: its call tests the stream itself.
    (neverNullishCallee(lowerer, recvNode) || isTerminalStreamMethodRead(lowerer, recvNode)) &&
    tryLowerExpression(lowerer, recvNode) === null
  ) {
    lowerer.chainHandled.add(dotNode);
    try {
      return lowerer.lowerExpr(expr);
    } finally {
      lowerer.chainHandled.delete(dotNode);
    }
  }
  if (dotNode === expr && alwaysPresentStdlibMethod(lowerer, recvNode)) {
    loweredReceiver = tryLowerExpression(lowerer, recvNode);
    if (loweredReceiver === null) {
      lowerer.chainHandled.add(dotNode);
      try {
        return lowerer.lowerExpr(expr);
      } finally {
        lowerer.chainHandled.delete(dotNode);
      }
    }
  } else {
    loweredReceiver = lowerer.lowerExpr(recvNode);
  }
  let receiver = lowerer.runtimeOptionalSourceValue(recvNode, loweredReceiver) ?? loweredReceiver;
  receiver = boxRuntimeOptionalCallee(lowerer, recvNode, receiver);
  // A statically nullish receiver (`null?.x`, `undefined?.x`) is never
  // present: the whole chain answers undefined, as Node does. A unit
  // literal has nothing to evaluate; any other unit-typed receiver keeps
  // its evaluation, which Node runs before the guard short-circuits.
  if (isUnitType(receiver.type)) {
    // A caller's tail short-circuits with this statically nullish guard:
    // consume it so the tail is never lowered (and cannot fence).
    const staticTail = lowerer.chainTail;
    if (staticTail !== null && staticTail.inner === expr) staticTail.consumed = true;
    if (receiver.kind === "unitLit") return dynUndefinedExpr(loc);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: lowerer.coerceInto(recvNode, receiver, DYN), loc }],
      result: dynUndefinedExpr(loc),
      type: DYN,
      loc,
    };
  }
  if (receiver.type.kind === "dyn") {
    if (dotNode === expr && ts.isCallExpression(expr)) {
      const id = lowerer.closureName(loc, "", "chain");
      const callee: IrExpr = { kind: "chainRecv", id, type: DYN, loc };
      const stmts: IrStmt[] = [];
      let guarded = receiver;
      let thisValue: IrExpr | undefined;
      // Member calls retain their receiver, evaluated before the guarded
      // property read and only once, including effectful computed keys.
      if (ts.isPropertyAccessExpression(recvNode) || ts.isElementAccessExpression(recvNode)) {
        const object = lowerer.lowerExpr(recvNode.expression);
        const local = lowerer.declareHiddenLocal("%optionalThis", object.type);
        const reference: IrExpr = { kind: "varRef", localId: local.id, type: object.type, loc };
        stmts.push({ kind: "varDecl", localId: local.id, init: object, loc });
        thisValue = lowerer.coerceInto(recvNode.expression, reference, DYN);
        const previous = lowerer.chainRecvByNode.get(recvNode.expression);
        lowerer.chainRecvByNode.set(recvNode.expression, reference);
        try {
          guarded = lowerer.lowerExpr(recvNode);
        } finally {
          if (previous) lowerer.chainRecvByNode.set(recvNode.expression, previous);
          else lowerer.chainRecvByNode.delete(recvNode.expression);
        }
        guarded = boxRuntimeOptionalCallee(lowerer, recvNode, guarded);
      }
      const spreads: { arg: number; what: string }[] = [];
      const args = expr.arguments.nodes.map((arg, index) => {
        if (!ts.isSpreadElement(arg)) return lowerer.lowerExprExpecting(arg, DYN);
        spreads.push({ arg: index, what: ts.getTextOfNode(arg.expression) });
        return lowerer.lowerExprExpecting(arg.expression, DYN);
      });
      const body: IrExpr = {
        kind: "dynCall",
        callee,
        ...(thisValue ? { receiver: thisValue } : {}),
        calleeName: ts.getTextOfNode(recvNode),
        args,
        ...(spreads.length ? { spreads } : {}),
        type: DYN,
        loc,
      };
      const result = lowerer.finishOptionalChain(expr, id, guarded, body, loc);
      return stmts.length ? { kind: "seqExpr", stmts, result, type: result.type, loc } : result;
    }
    // `pkg?.name` / `pkg?.scripts?.[k]` on a JSON.parse result: dyn
    // represents undefined directly, so the chain step IS the keyed
    // read with the optional (unit-answers-undefined) policy — no
    // optChain wrapper needed; nested steps compose the same way.
    if (dotNode === expr && ts.isPropertyAccessExpression(expr)) {
      const key: IrExpr = {
        kind: "strLit",
        value: expr.name.text,
        type: STRING,
        loc: locOf(expr.name),
      };
      // A require binding keeps the object require() answered: the optional
      // member read goes through THAT object, not the live replacement.
      const captured = cjsPartialCaptureVar(lowerer, recvNode, loc);
      return lowerer.maybeNarrow(
        { kind: "dynKeyGet", key, optional: true, value: captured ?? receiver, type: DYN, loc },
        expr,
      );
    }
    if (dotNode === expr && ts.isElementAccessExpression(expr)) {
      const id = lowerer.closureName(loc, "", "chain");
      const reference: IrExpr = { kind: "chainRecv", id, type: DYN, loc };
      lowerer.chainRecvByNode.set(recvNode, reference);
      lowerer.chainHandled.add(dotNode);
      try {
        const body = lowerer.coerceToExpected(lowerer.lowerExpr(expr), DYN);
        return lowerer.finishOptionalChain(expr, id, receiver, body, loc);
      } finally {
        lowerer.chainRecvByNode.delete(recvNode);
        lowerer.chainHandled.delete(dotNode);
      }
    }
    // The METHOD-call step (`rawName?.match(re)` on a dyn value): a
    // nullish receiver short-circuits to the undefined dyn singleton
    // (dyn represents undefined directly); anything else runs the
    // VALIDATED dynamic dispatch — the same one the truthy-guarded
    // spelling (`v ? v.match(...) : null`) compiles to, Node-shaped
    // TypeError on a kind mismatch included. The dispatch's static
    // result converts back into the checked-dynamic tree (the chain's checker type is
    // the error-any world's `any`, so dyn IS its representation).
    if (
      ts.isCallExpression(expr) &&
      ts.isPropertyAccessExpression(dotNode) &&
      dotNode === expr.expression
    ) {
      const m = dotNode.name.text;
      const id = lowerer.closureName(loc, "", "chain");
      const recvRef: IrExpr = { kind: "chainRecv", id, type: DYN, loc: locOf(recvNode) };
      lowerer.chainRecvByNode.set(recvNode, recvRef);
      lowerer.chainHandled.add(dotNode);
      let body: IrExpr;
      try {
        body = lowerer.lowerExpr(expr);
      } finally {
        lowerer.chainRecvByNode.delete(recvNode);
        lowerer.chainHandled.delete(dotNode);
      }
      if (body.type.kind !== "dyn") {
        if (body.type.kind !== "void" && !lowerer.dynConvertible(body.type)) {
          lowerer.unsupported(
            "SC1100",
            expr,
            `optional METHOD calls on 'unknown' values where the result ('${lowerer.fmt(body.type)}' ` +
              `from '.${m}(...)') has no dynamic representation`,
          );
        }
        if (body.type.kind === "void") {
          return lowerer.finishOptionalChain(expr, id, receiver, body, loc);
        }
        body = { kind: "dynFrom", value: body, type: DYN, loc };
      }
      return lowerer.finishOptionalChain(expr, id, receiver, body, loc);
    }
    const id = lowerer.closureName(loc, "", "chain");
    const reference: IrExpr = { kind: "chainRecv", id, type: DYN, loc };
    lowerer.chainRecvByNode.set(recvNode, reference);
    lowerer.chainHandled.add(dotNode);
    try {
      const body = lowerer.lowerExpr(expr);
      return lowerer.finishOptionalChain(
        expr,
        id,
        receiver,
        body.type.kind === "void" ? body : lowerer.coerceToExpected(body, DYN),
        loc,
      );
    } finally {
      lowerer.chainRecvByNode.delete(recvNode);
      lowerer.chainHandled.delete(dotNode);
    }
  }

  const def =
    receiver.type.kind === "union" ? lowerer.unions.get(receiver.type.unionId) : undefined;
  if (!def || !def.arms.some(isUnitType)) {
    // Never nullish: `?.` IS `.` — re-dispatch the plain lowering, handing
    // it the receiver lowered above (registered below) instead of lowering
    // that subtree a second time. The checker may still SPELL the receiver
    // nullable while the lowering
    // answers the plain value (`process.getuid?.()` is the POSIX
    // number), so narrow the node too — downstream receiver-typed
    // dispatch must agree with the lowered value, not the spelling.
    lowerer.chainHandled.add(dotNode);
    // The checker can spell the guard receiver nullable while the lowering
    // answers a present value (`Error.stack`, `process.getuid`). The steps
    // above the guard then run on that present value, so their element
    // types lose the chain's nullish arm too: `err.stack?.split("\n")
    // .join("\n")` types every element `string[] | undefined`, and the
    // last call's dispatch must see `string[]`. A step that can answer
    // undefined on its own (`at(-1)`, `find`) cannot stand unguarded in a
    // spine (TypeScript rejects it with TS2532), so the narrowed type is
    // the value the step really receives.
    const narrowedNodes: ts.Node[] = [];
    for (let node: ts.Expression = expr; ; node = node.expression) {
      // The chain's own result keeps its spelling: an optional member
      // (`options?.apiKey` with `apiKey?: string`) answers undefined on
      // its own, and only the steps ABOVE the result are known present.
      if (node !== expr && !lowerer.chainNarrowedType.has(node)) {
        lowerer.chainNarrowedType.set(
          node,
          lowerer.checker.getNonNullableType(chainReceiverType(lowerer, node)),
        );
        narrowedNodes.push(node);
      }
      if (node === recvNode) break;
      if (
        !ts.isCallExpression(node) &&
        !ts.isPropertyAccessExpression(node) &&
        !ts.isElementAccessExpression(node) &&
        !ts.isNonNullExpression(node) &&
        !ts.isParenthesizedExpression(node)
      )
        break;
    }
    // Reuse the receiver already lowered above instead of lowering its
    // subtree a second time: `lowerExprInner` answers `chainRecvByNode` for
    // the guarded node before any other dispatch. Without this, a nested
    // shape (`f(f(0)?.g())?.g()`) lowered every inner subtree twice per
    // level — exponential frontend work that only the per-statement budget
    // bounded. The plain dispatch consumes the same IR value the optional
    // receiver path held (the unboxed one, exactly as a plain `?.`-as-`.`
    // lowering builds it); the substituted value appears in the result tree
    // once, since the speculative receiver result is discarded here.
    const previousReceiver = lowerer.chainRecvByNode.get(recvNode);
    lowerer.chainRecvByNode.set(recvNode, loweredReceiver);
    try {
      return lowerer.lowerExpr(expr);
    } finally {
      if (previousReceiver) lowerer.chainRecvByNode.set(recvNode, previousReceiver);
      else lowerer.chainRecvByNode.delete(recvNode);
      lowerer.chainHandled.delete(dotNode);
      for (const node of narrowedNodes) lowerer.chainNarrowedType.delete(node);
    }
  }
  const rest = def.arms.filter((a) => !isUnitType(a));
  if (rest.length === 0) {
    // Every present arm is a unit: the guard always short-circuits. A
    // caller's tail is unreachable and must not be lowered.
    const staticTail = lowerer.chainTail;
    if (staticTail !== null && staticTail.inner === expr) staticTail.consumed = true;
    const result = dynUndefinedExpr(loc);
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: receiver, loc }],
      result,
      type: DYN,
      loc,
    };
  }
  const narrowed =
    rest.length === 1
      ? rest[0]!
      : { kind: "union" as const, unionId: lowerer.unions.transform(def, rest) };
  const id = lowerer.closureName(loc, "", "chain");
  // A single present arm binds its payload. Multiple present arms bind
  // the original tagged value, then retag inside the guarded body. The
  // nullish arms never enter that body, and each record keeps its identity.
  let recvRef: IrExpr = {
    kind: "chainRecv",
    id,
    type: rest.length === 1 ? narrowed : receiver.type,
    loc: locOf(recvNode),
  };
  if (narrowed.kind === "union" && receiver.type.kind === "union") {
    recvRef = lowerer.coerceInto(recvNode, recvRef, narrowed);
  }

  // `f?.()`: the callee IS the guarded value — build the indirect call
  // directly (no member dispatch exists to re-enter).
  if (dotNode === expr && ts.isCallExpression(expr)) {
    if (narrowed.kind !== "func") lowerer.badType(recvNode, lowerer.typeOf(recvNode));
    // The same completed function-value ABI an unguarded call uses: an
    // omitted optional argument still reaches the callee as undefined
    // (`cb?.onRetryFinished?.(false, attempt)` must see its third
    // parameter), a forwarded tuple completes into the slots, and an
    // effect-free surplus argument is ignored. The completion runs INSIDE
    // the guard, so a nullish callee still evaluates no argument.
    const completed = completeFuncValueArgs(lowerer, expr, narrowed, loc);
    const supplied = optionalCallReceivers.get(expr);
    const body: IrExpr = {
      kind: "callValue",
      callee: recvRef,
      ...(supplied ? { receiver: supplied } : {}),
      args: completed,
      type: narrowed.ret,
      loc,
    };
    // A callee VALUE of an overloaded type holds the set's erased function:
    // the call's result converts to the resolved overload's type inside the
    // guard, exactly as the same call without `?.` does (lower-calls.ts).
    return lowerer.finishOptionalChain(
      expr,
      id,
      receiver,
      overloadValueResult(lowerer, expr, recvRef, body),
      loc,
    );
  }

  // Member forms: re-dispatch the normal lowering with the receiver node
  // bound to the chain (reads as chainRecv, types as non-nullish).
  const narrowedTs = lowerer.checker.getNonNullableType(chainReceiverType(lowerer, recvNode));
  lowerer.chainRecvByNode.set(recvNode, recvRef);
  lowerer.chainNarrowedType.set(recvNode, narrowedTs);
  lowerer.chainHandled.add(dotNode);
  // A TAIL entry's intermediate steps (`x?.trim()` inside
  // `x?.trim().toLowerCase()`) checker-type with the chain's `|
  // undefined` even though inside the guard they are proven non-nullish
  // — narrow each so the downstream method/member dispatch rides the
  // real receiver kind. Only nodes this chain registers are cleaned up.
  const tailSteps: ts.Expression[] = [];
  if (dotNode !== expr && !(ts.isCallExpression(expr) && expr.expression === dotNode)) {
    for (let cur: ts.Expression = expr; cur !== dotNode;) {
      const next: ts.Expression = ts.isCallExpression(cur)
        ? cur.expression
        : (cur as ts.PropertyAccessExpression | ts.ElementAccessExpression | ts.NonNullExpression)
            .expression;
      if (next === dotNode) break;
      if (!lowerer.chainNarrowedType.has(next)) {
        lowerer.chainNarrowedType.set(
          next,
          lowerer.checker.getNonNullableType(lowerer.checker.getTypeAtLocation(next)),
        );
        tailSteps.push(next);
      }
      cur = next;
    }
    if (!lowerer.chainNarrowedType.has(dotNode)) {
      lowerer.chainNarrowedType.set(
        dotNode,
        lowerer.checker.getNonNullableType(lowerer.checker.getTypeAtLocation(dotNode)),
      );
      tailSteps.push(dotNode as ts.Expression);
    }
  }
  let body: IrExpr;
  try {
    body = lowerer.lowerExpr(expr);
  } finally {
    lowerer.chainRecvByNode.delete(recvNode);
    lowerer.chainNarrowedType.delete(recvNode);
    lowerer.chainHandled.delete(dotNode);
    for (const n of tailSteps) lowerer.chainNarrowedType.delete(n);
  }
  return lowerer.finishOptionalChain(expr, id, receiver, body, loc);
}

/** The call in `expr`'s receiver spine that the chain lowering must enter
 * when the tail's guard sits behind an optional CALL: the last call before
 * the first `?.` token. Null when no call sits on the path (a member-token
 * tail the chain lowering's own dot handles) or the spine leaves the chain
 * (parentheses end it). */
export function chainTailInner(expr: ts.Expression): ts.CallExpression | null {
  let cur: ts.Expression = expr;
  let call: ts.CallExpression | null = null;
  for (;;) {
    if (ts.isNonNullExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (ts.isCallExpression(cur)) {
      call = cur;
      if (cur.questionDotToken) break;
      cur = cur.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
      if (cur.questionDotToken) break;
      cur = cur.expression;
      continue;
    }
    return null;
  }
  return call;
}

/** Lower `tail` INSIDE the guard of the optional call `inner`: the callee is
 * bound once, its result is substituted for the call, and the whole
 * remaining tail runs on that result. Null when the guard cannot start here
 * (already bound, or it folds away because the callee is never nullish),
 * leaving the plain lowering. */
export function runChainTail(
  lowerer: Lowerer,
  inner: ts.CallExpression,
  tailExpr: ts.Expression,
): IrExpr | null {
  if (lowerer.chainRecvByNode.has(inner)) return null;
  if (!hasOptionalChainGuard(inner, lowerer)) return null;
  const tail: OptionalChainTail = { inner, tail: tailExpr, consumed: false };
  const previous = lowerer.chainTail;
  lowerer.chainTail = tail;
  let lowered: IrExpr;
  try {
    lowered = lowerOptionalChain(lowerer, inner);
  } finally {
    lowerer.chainTail = previous;
  }
  if (tail.consumed) return lowered;
  // The guard folded away because the lowered receiver is statically
  // present. The tail still reads the call's result, and a member above it
  // stays required: lower it with the folded guard marked handled. The
  // guard may be the call's own token (`f?.()`) or an optional member in
  // its callee spine (`a?.b()`), and the member is the node the lowering
  // re-enters if only the call is marked.
  const guard = chainTailGuardNode(inner);
  const handled: ts.Node[] = [];
  for (const node of guard === null || guard === inner ? [inner] : [inner, guard]) {
    if (!lowerer.chainHandled.has(node)) {
      lowerer.chainHandled.add(node);
      handled.push(node);
    }
  }
  try {
    return lowerer.lowerExpr(tailExpr);
  } finally {
    for (const node of handled) lowerer.chainHandled.delete(node);
  }
}

/** The `?.` token node of the guard `chainTailInner` selected: the first
 * optional member or call on the expression spine from `inner`. */
function chainTailGuardNode(inner: ts.CallExpression): ts.Node | null {
  let cur: ts.Expression = inner;
  for (;;) {
    if (ts.isNonNullExpression(cur)) {
      cur = cur.expression;
      continue;
    }
    if (cur.questionDotToken !== undefined) return cur;
    if (
      ts.isCallExpression(cur) ||
      ts.isPropertyAccessExpression(cur) ||
      ts.isElementAccessExpression(cur)
    ) {
      cur = cur.expression;
      continue;
    }
    return null;
  }
}

/** A member READ on the tail of a chain guarded by an optional call
 * (`f?.().x`, `a?.m().x`, `a.f?.().p[key()]`): the chain lowering binds
 * holder and callee once and hands the call's result to the WHOLE remaining
 * tail INSIDE the guard, so an absent callee short-circuits every later
 * link (computed keys included) while a present callee's nullish result
 * reaches the required member and throws Node's TypeError. Null when the
 * read is not such a tail (`a?.b.c` is the chain's own dot), or the guard
 * folds away because the callee is never nullish. */
export function lowerChainTailRead(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken) return null;
  if (lowerer.chainRecvByNode.has(expr)) return null;
  if (isOptionalChainTail(lowerer, expr)) return null;
  const inner = chainTailInner(expr);
  if (inner === null) return null;
  return runChainTail(lowerer, inner, expr);
}

/** The type of a chain's receiver before the chain narrows it: the
 * checker's, or, where the checker calls it `any` while a refused statement
 * lowers again (Lowerer.bindingTypedRetry), the type its bindings declare. */
function chainReceiverType(lowerer: Lowerer, recvNode: ts.Expression): ts.Type {
  const checked = lowerer.checker.getTypeAtLocation(recvNode);
  return lowerer.bindingTypedRetry && (checked.flags & ts.TypeFlags.Any) !== 0
    ? lowerer.typeOf(recvNode)
    : checked;
}

/** The optChain node around a lowered chain body: void bodies keep the
 * statement form (`cb?.();` — the checker's `void | undefined` result IS
 * void here); value bodies wrap into the checker's undefined-armed
 * result union. */
export function finishOptionalChain(
  lowerer: Lowerer,
  expr: ts.Expression,
  id: string,
  receiver: IrExpr,
  body: IrExpr,
  loc: SrcLoc,
): IrExpr {
  // A method-call tail over this guarded chain (`x?.m?.(...).p()`,
  // `getDate?.().getTime()`): lower the tail on the call's result INSIDE
  // the guard. `withExpressionOverride` substitutes the saved call for the
  // optional call node, so the holder and the callee selection are
  // evaluated exactly once. A nullish callee short-circuits the whole tail;
  // a present callee whose result is nullish reaches the non-optional
  // member access and throws there, exactly as Node does.
  const tail = lowerer.chainTail;
  if (tail !== null && !tail.consumed && tail.inner === expr) {
    tail.consumed = true;
    // A declared result that still carries a nullish arm (unchecked JS: a
    // native nullable Date, a callback that answers null) is read through
    // the checked-dynamic dispatch: a nullish result throws Node's
    // TypeError reading the non-optional member, and a present one reads
    // its real kind. A statically non-nullish result keeps its typed
    // lowering, narrowed the way the chain's own steps are: the checker
    // still spells the call `T | undefined`, and the member dispatch must
    // read the present value.
    // The link right above the call may itself answer null/undefined (an
    // unchecked JS call or field); a tail with further links reads that
    // value through the checked-dynamic dispatch, which throws Node's
    // TypeError on the next required member instead of fencing or
    // short-circuiting. A single-link tail keeps its typed lowering.
    const tailReceiver = ts.isCallExpression(tail.tail) ? tail.tail.expression : tail.tail;
    const oneLink =
      (ts.isPropertyAccessExpression(tailReceiver) || ts.isElementAccessExpression(tailReceiver)) &&
      tailReceiver.expression === tail.inner;
    let receiver = body;
    if (!oneLink) {
      receiver = lowerer.coerceToExpected(body, DYN);
    } else if (body.type.kind === "union") {
      const arms = lowerer.unions.get(body.type.unionId)?.arms ?? [];
      if (arms.some(isUnitType)) receiver = lowerer.coerceToExpected(body, DYN);
    }
    const narrowedTs =
      receiver.type.kind === "dyn"
        ? null
        : lowerer.checker.getNonNullableType(lowerer.checker.getTypeAtLocation(expr));
    const previousType = narrowedTs === null ? undefined : lowerer.chainNarrowedType.get(expr);
    if (narrowedTs !== null) lowerer.chainNarrowedType.set(expr, narrowedTs);
    // The tail reads the present result: a member read must not treat the
    // inner call's guard as its own (that would turn a present callee's
    // undefined result back into a short-circuit).
    const wasHandled = lowerer.chainHandled.has(tail.inner);
    lowerer.chainHandled.add(tail.inner);
    try {
      body = lowerer.withExpressionOverride(expr, receiver, () => lowerer.lowerExpr(tail.tail));
    } finally {
      if (!wasHandled) lowerer.chainHandled.delete(tail.inner);
      if (narrowedTs !== null) {
        if (previousType !== undefined) lowerer.chainNarrowedType.set(expr, previousType);
        else lowerer.chainNarrowedType.delete(expr);
      }
    }
    expr = tail.tail;
  }
  // A checked-dynamic chain answers in the checked-dynamic tree: its body
  // must be dyn (or void). A caller's tail can lower to a typed union
  // (`string | undefined` read off a nullable result through the dynamic
  // dispatch); box it and keep the chain's dyn result.
  if (receiver.type.kind === "dyn") {
    if (body.type.kind === "void") {
      return { kind: "optChain", id, receiver, body, type: VOID, loc };
    }
    return {
      kind: "optChain",
      id,
      receiver,
      body: body.type.kind === "dyn" ? body : lowerer.coerceToExpected(body, DYN),
      type: DYN,
      loc,
    };
  }
  if (body.type.kind === "void") {
    return { kind: "optChain", id, receiver, body, type: VOID, loc };
  }
  // A dyn body (`pricing?.[key]` — an unknown-valued index-signature
  // read) stays dyn: `unknown | undefined` IS unknown, and dyn represents
  // undefined directly (the unit path yields the undefined dyn value).
  if (body.type.kind === "dyn") {
    return { kind: "optChain", id, receiver, body, type: DYN, loc };
  }
  let type = lowerer.irTypeOf(expr);
  // The checker can call a receiver present that holds a nullish value at
  // runtime (runtime-optional reads; a stale narrowing restored to its
  // declared type). Either nullish arm short-circuits to undefined.
  const hiddenOptionalResult =
    (type.kind !== "union" || lowerer.armTag(type.unionId, UNDEFINED_T) < 0) &&
    receiver.type.kind === "union" &&
    (lowerer.unions.get(receiver.type.unionId)?.arms.some(isUnitType) ?? false) &&
    body.type.kind !== "generator"
      ? lowerer.withUndefinedArmOf(body.type)
      : null;
  if (hiddenOptionalResult) type = hiddenOptionalResult;
  // A member read can answer a union WIDER than @types/node declares it
  // (the child_process error metadata names the errno string a spawn
  // failure sets, where the declarations say number). The declared arms are
  // all present in the read's value, so the chain keeps the read's union
  // instead of narrowing it back and trapping a value Node really answers.
  if (type.kind === "union" && body.type.kind === "union" && !typeEquals(body.type, type)) {
    const bodyType = body.type;
    const declared = lowerer.unions.get(type.unionId)?.arms ?? [];
    const widened = lowerer.unions.get(bodyType.unionId)?.arms ?? [];
    if (declared.every((arm) => widened.some((other) => typeEquals(arm, other)))) type = bodyType;
  }
  if (type.kind !== "union" || lowerer.armTag(type.unionId, UNDEFINED_T) < 0) {
    lowerer.unsupported(
      "SC1090",
      expr,
      `'?.' where the result '${lowerer.fmt(type)}' has no undefined arm (narrow the receiver with 'if (x !== undefined)' instead)`,
    );
  }
  let wrapped = lowerer.coerceToExpected(body, type);
  // The checker narrowed the CHAIN itself (`typeof j?.n === "string" ? … :
  // j?.n` reads `number | undefined` in the false arm) while the guarded
  // read still answers the member's stored union. The chain node's type
  // names the arms still possible, so the stranded ones trap, as at every
  // slot a narrowed union flows into (coerceIntoSlot's sub-union bridge).
  if (wrapped.type.kind === "union" && type.kind === "union" && !typeEquals(wrapped.type, type)) {
    const helper = lowerer.narrowedRetagHelper(expr, wrapped.type.unionId, type.unionId, loc);
    if (helper) wrapped = { kind: "call", callee: helper, args: [wrapped], type, loc };
  }
  if (!typeEquals(wrapped.type, type)) lowerer.badType(expr, lowerer.typeOf(expr));
  return { kind: "optChain", id, receiver, body: wrapped, type, loc };
}
