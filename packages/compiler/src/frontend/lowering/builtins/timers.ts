import * as ts from "../../ts7/adapter.js";
import { type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { generatorMeta } from "../call-signatures.js";
import {
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrStmt,
  type IrType,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  isUnitType,
} from "../../../ir/ir.js";
import { genResultRecord } from "../../type-mapper.js";
import { lowerBuiltinOptionalDefault } from "./arguments.js";
import { builtinImportOf } from "./module-bindings.js";

/** The async generator type of a timers/promises setInterval call. The
 * fallback declarations type it AsyncGenerator<T>; @types/node types it
 * NodeJS.AsyncIterator<T>, which maps to no IR type, so the yielded type
 * comes from its type argument. */
function timersPromisesIntervalType(
  lowerer: Lowerer,
  expr: ts.CallExpression,
): (IrType & { kind: "generator" }) | null {
  const callType = lowerer.typeOf(expr);
  const mapped = lowerer.mapTypeOf(callType);
  if (mapped?.kind === "generator" && mapped.async) return mapped;
  const arg = lowerer.checker.getTypeArguments(callType as ts.TypeReference)[0];
  const yieldT = arg ? lowerer.mapTypeOf(arg) : null;
  if (!yieldT || yieldT.kind === "void" || isUnitType(yieldT)) return null;
  if (!genResultRecord(yieldT, VOID, lowerer.shapes, lowerer.unions)) return null;
  return { kind: "generator", async: true, yieldT, retT: VOID, nextT: UNDEFINED_T };
}

/** A timers/promises setInterval call, the head a `for await` loop
 * consumes as an async generator. */
export function isTimersPromisesIntervalCall(
  lowerer: Lowerer,
  node: ts.Expression,
): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || node.questionDotToken) return false;
  const callee = node.expression;
  const bi = ts.isIdentifier(callee)
    ? builtinImportOf(lowerer, callee)
    : ts.isPropertyAccessExpression(callee) && !callee.questionDotToken
      ? lowerer.builtinMemberOf(callee)
      : null;
  return bi?.module === "timers/promises" && bi.member === "setInterval";
}

/** timers/promises.setInterval(delay, value[, options]), the first Node API
 * built on the generic async-generator protocol. It lowers to a generated
 * typed async generator whose loop awaits the existing promise timeout then
 * yields the retained value; creating the iterator remains lazy. Options are
 * setTimeout's: `ref` (true when absent) and `signal`, the latter rejecting
 * the wait with an AbortError when it aborts. This lowering evaluates the
 * options as (ref, signal), so the shorthand `ref` stays refused here. */
export function lowerTimersPromisesSetInterval(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  if (bi.module !== "timers/promises" || bi.member !== "setInterval") return null;
  if (expr.arguments.nodes.some(ts.isSpreadElement)) {
    lowerer.unsupported("SC1090", expr, "spread arguments");
  }
  if (expr.arguments.nodes.length < 2 || expr.arguments.nodes.length > 3) {
    lowerer.noLowering(
      `timers/promises.setInterval with ${expr.arguments.nodes.length} arguments`,
      expr,
      "the lowered form is setInterval(delay, value[, options]) with an explicit yielded value",
    );
  }
  const delayNode = expr.arguments.nodes[0]!;
  const valueNode = expr.arguments.nodes[1]!;
  const optionsNode = expr.arguments.nodes[2];
  const delay = lowerer.lowerExpr(delayNode);
  const ms =
    delay.kind === "unitLit"
      ? ({ kind: "numLit", value: 1, type: F64, loc } satisfies IrExpr)
      : lowerer.coerceInto(delayNode, delay, F64);
  const value = lowerer.lowerExpr(valueNode);
  const genT = timersPromisesIntervalType(lowerer, expr);
  if (genT === null) lowerer.badType(expr, lowerer.typeOf(expr));
  const yielded = lowerer.coerceInto(valueNode, value, genT.yieldT);
  const { ref, signal } = timersPromisesOptions(lowerer, "setInterval", optionsNode, loc, {
    refShorthand: false,
  });
  const fnName = lowerer.closureName(loc, "_tpInterval");
  const msParam: IrLocal = { id: "%tp.ms", name: "delay", type: F64, mutable: false };
  const valueParam: IrLocal = { id: "%tp.value", name: "value", type: genT.yieldT, mutable: false };
  const refParam: IrLocal = { id: "%tp.ref", name: "ref", type: BOOL, mutable: false };
  const signalParam: IrLocal = { id: "%tp.signal", name: "signal", type: DYN, mutable: false };
  const promiseVoid: IrType = { kind: "promise", inner: VOID };
  const msRef = (): IrExpr => ({ kind: "varRef", localId: msParam.id, type: F64, loc });
  const valueRef = (): IrExpr => ({
    kind: "varRef",
    localId: valueParam.id,
    type: genT.yieldT,
    loc,
  });
  const params = [msParam, valueParam];
  const callArgs: IrExpr[] = [ms, yielded];
  if (optionsNode !== undefined) {
    params.push(refParam);
    callArgs.push(ref);
  }
  if (signal !== null) {
    params.push(signalParam);
    callArgs.push(signal);
  }
  // The iterated wait settles a void promise, so the timer's own fire is the
  // only settlement the loop observes.
  const waitValue: IrExpr = {
    kind: "intrinsic",
    name: "promise.resolve",
    args: [],
    type: promiseVoid,
    loc,
  };
  const waitFn =
    signal !== null ? "tp.setTimeoutSignal" : optionsNode ? "tp.setTimeoutValue" : "tp.setTimeout";
  const waitArgs: IrExpr[] = [msRef()];
  if (waitFn !== "tp.setTimeout") {
    waitArgs.push(waitValue);
    waitArgs.push({ kind: "varRef", localId: refParam.id, type: BOOL, loc });
  }
  if (waitFn === "tp.setTimeoutSignal") {
    waitArgs.push({ kind: "varRef", localId: signalParam.id, type: DYN, loc });
  }
  const fn: IrFunction = {
    name: fnName,
    params: params.map((p) => ({ localId: p.id, name: p.name, type: p.type })),
    returnType: VOID,
    locals: params,
    async: true,
    generator: generatorMeta(lowerer, genT),
    body: [
      {
        kind: "while",
        cond: { kind: "boolLit", value: true, type: BOOL, loc },
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "awaitExpr",
              value: { kind: "libCall", fn: waitFn, args: waitArgs, type: promiseVoid, loc },
              type: VOID,
              loc,
            },
            loc,
          },
          {
            kind: "exprStmt",
            expr: { kind: "yieldExpr", value: valueRef(), type: VOID, loc },
            loc,
          },
        ],
        loc,
      },
    ],
    loc,
  };
  lowerer.liftedFns.push(fn);
  return { kind: "call", callee: fnName, args: callArgs, type: genT, loc };
}

/** True when `node`'s checker type is the timer `Timeout` handle (the
 * fallback's `Timeout` or @types/node's `NodeJS.Timeout`) — provenance,
 * not name, so a user's own `Timeout` never matches. The handle maps to
 * f64, so the method calls below can't tell it from a plain number by IR
 * type alone; this is the discriminator. */
/** Whether `node`'s static type is the standard library's Timeout or
 * Immediate handle (the numeric timer id at run time). */
export function isTimerHandleTyped(
  lowerer: Lowerer,
  node: ts.Expression,
  name: "Timeout" | "Immediate",
): boolean {
  const t = lowerer.checker.getTypeAtLocation(node);
  const sym = t.getAliasSymbol() ?? t.getSymbol();
  if (sym === undefined || ts.symbolName(sym) !== name) return false;
  return sym.declarations.some(
    (d) =>
      // An interface in the fallback and @types/node 22+, a class in
      // @types/node 20 and older.
      (ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d)) &&
      lowerer.isStdlibFile(ts.getSourceFileOfNode(d)),
  );
}
function isTimeoutTyped(lowerer: Lowerer, node: ts.Expression): boolean {
  return isTimerHandleTyped(lowerer, node, "Timeout");
}

/** `t.unref()` / `t.ref()` / `t.hasRef()` on a Timeout handle — loop-
 * liveness bookkeeping over the numeric timer id (the handle is f64).
 * unref/ref return the handle for chaining (Node); hasRef returns a
 * bool. `refresh` and the rest of @types/node's Timeout surface fence.
 * Null when the receiver isn't a Timeout handle. */
export function lowerTimeoutMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  // `t.unref?.()` (the defensive optional CALL — mdns's timer.unref?.())
  // is the plain call: the method always exists on a Timeout handle. A
  // `t?.unref()` receiver guard is real narrowing and stays with the
  // chain machinery.
  if (access.questionDotToken) return null;
  const isTimeout = isTimeoutTyped(lowerer, access.expression);
  const isImmediate = !isTimeout && isTimerHandleTyped(lowerer, access.expression, "Immediate");
  if (!isTimeout && !isImmediate) return null;
  if (!lowerer.isStdlibMember(access)) return null;
  const name = access.name.text;
  const loc = locOf(call);
  if ((name === "unref" || name === "ref") && call.arguments.nodes.length === 0) {
    const handle = lowerer.lowerExprExpecting(access.expression, F64);
    const fn = isImmediate
      ? name === "unref"
        ? "timers.immediateUnref"
        : "timers.immediateRef"
      : name === "unref"
        ? "timers.unref"
        : "timers.ref";
    // Returns the handle for chaining (`setTimeout(...).unref()` — Node
    // returns the Timeout/Immediate); the libCall yields the f64 back.
    return { kind: "libCall", fn, args: [handle], type: F64, loc };
  }
  if (name === "hasRef" && call.arguments.nodes.length === 0) {
    const handle = lowerer.lowerExprExpecting(access.expression, F64);
    const fn = isImmediate ? "timers.immediateHasRef" : "timers.hasRef";
    return { kind: "libCall", fn, args: [handle], type: BOOL, loc };
  }
  if (name === "refresh" && call.arguments.nodes.length === 0 && !isImmediate) {
    // Re-arms to now + the original delay; yields the handle back for
    // chaining, like unref/ref.
    const handle = lowerer.lowerExprExpecting(access.expression, F64);
    return { kind: "libCall", fn: "timers.refresh", args: [handle], type: F64, loc };
  }
  if (name === "close" && call.arguments.nodes.length === 0 && !isImmediate) {
    // Node's legacy cancel: clearTimeout(this), returning the handle.
    // Like clearTimeout it is mock-aware (mock.timers' Timeout.close
    // clears the mock entry).
    const handle = lowerer.lowerExprExpecting(access.expression, F64);
    return { kind: "libCall", fn: "timers.close", args: [handle], type: F64, loc };
  }
  lowerer.noLowering(
    `${isImmediate ? "Immediate" : "Timeout"}.${name}`,
    call,
    isImmediate
      ? "unref(), ref(), and hasRef() are the supported Immediate methods"
      : "unref(), ref(), hasRef(), refresh(), and close() are the supported Timeout methods",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** `t[Symbol.dispose]()` / `t[Symbol.toPrimitive]()` and their
 * `t["close"]()` spelling on a timer handle, which the property-access
 * path never reaches. Both handles share the numeric id; Node's
 * Symbol.dispose clears (undefined result) and Symbol.toPrimitive answers
 * the id. Null when the receiver isn't a handle or the key isn't one of
 * these members. */
export function lowerTimerElementCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.ElementAccessExpression,
): IrExpr | null {
  if (access.questionDotToken || call.questionDotToken) return null;
  if (call.arguments.nodes.length !== 0) return null;
  const isTimeout = isTimeoutTyped(lowerer, access.expression);
  const isImmediate = !isTimeout && isTimerHandleTyped(lowerer, access.expression, "Immediate");
  if (!isTimeout && !isImmediate) return null;
  const loc = locOf(call);
  let key = access.argumentExpression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  const symbolName = ts.isPropertyAccessExpression(key)
    ? lowerer.stdlibGlobalMember(key, "Symbol")
    : null;
  const stringKey = ts.isPropertyAccessExpression(key) ? null : lowerer.foldedStringKeyOf(key);
  if (symbolName === "toPrimitive") {
    // The id itself; Node returns it unchanged and clearing still works.
    return lowerer.lowerExprExpecting(access.expression, F64);
  }
  if (stringKey === "close" && !isImmediate) {
    // The property spelling that reaches here only through a string key.
    const handle = lowerer.lowerExprExpecting(access.expression, F64);
    return { kind: "libCall", fn: "timers.close", args: [handle], type: F64, loc };
  }
  if (symbolName !== "dispose") return null;
  // Node's Timeout.prototype[SymbolDispose] and Immediate.prototype
  // [SymbolDispose] call the module's own clearTimeout/clearImmediate, not
  // the global functions mock.timers replaces: they act on the handle
  // whatever owns it, mock entry or loop timer. The call answers undefined
  // (unlike close()), which its own entry points declare as a void result
  // so a used value stays undefined.
  return {
    kind: "libCall",
    fn: isImmediate ? "timers.immediateDispose" : "timers.dispose",
    args: [lowerer.lowerExprExpecting(access.expression, F64)],
    type: VOID,
    loc,
  };
}

// node:timers/promises — setTimeout([delay[, value[, options]]]) and
// setImmediate([value[, options]]): promises the shared timer heap and the
// immediate queue settle. The omitted delay completes to Node's 1ms floor
// (scr_timer_coerce_ms clamps anyway; the literal keeps the emitted call
// self-describing). A resolve value travels as an already-resolved promise
// of its own type, whose settlement the result copies when it fires. The
// options object takes `ref` and `signal`; with a signal the runtime
// clears the timer and rejects with an AbortError when it aborts.
export function lowerTimersPromisesCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
): IrExpr | null {
  const promiseVoid: IrType = { kind: "promise", inner: VOID };
  if (bi.member === "scheduler.wait" || bi.member === "scheduler.yield")
    return lowerSchedulerCall(lowerer, expr, bi.member, loc);
  if (bi.member !== "setTimeout" && bi.member !== "setImmediate") return null;
  const timeout = bi.member === "setTimeout";
  const [valueNode, optionsNode] = timeout ? expr.arguments.nodes.slice(1) : expr.arguments.nodes;
  const ms: IrExpr | null = !timeout
    ? null
    : expr.arguments.nodes[0]
      ? lowerer.lowerExprExpecting(expr.arguments.nodes[0], F64)
      : { kind: "numLit", value: 1, type: F64, loc };
  if (valueNode === undefined) {
    return timeout
      ? { kind: "libCall", fn: "tp.setTimeout", args: [ms!], type: promiseVoid, loc }
      : { kind: "libCall", fn: "tp.setImmediate", args: [], type: promiseVoid, loc };
  }
  const resultT = lowerer.mapTypeOf(lowerer.typeOf(expr));
  const inner = resultT?.kind === "promise" ? resultT.inner : null;
  if (inner === null) {
    lowerer.noLowering(
      `timers/promises ${bi.member} with a resolve value of this type`,
      valueNode,
      "the resolve value's type must be representable",
    );
    return null;
  }
  // An undefined resolve value settles the void promise; awaiting it
  // yields undefined either way.
  const voidValue = inner.kind === "void" || isUnitType(inner);
  const value: IrExpr = voidValue
    ? {
        kind: "seqExpr",
        stmts: [lowerer.lowerExprStatement(valueNode)],
        result: { kind: "intrinsic", name: "promise.resolve", args: [], type: promiseVoid, loc },
        type: promiseVoid,
        loc,
      }
    : {
        kind: "intrinsic",
        name: "promise.resolve",
        args: [lowerer.lowerExprExpecting(valueNode, inner)],
        type: resultT!,
        loc,
      };
  const opts = timersPromisesOptions(lowerer, bi.member, optionsNode, loc);
  const type = voidValue ? promiseVoid : resultT!;
  // The runtime call takes the options as (ref, signal), which is also the
  // order they evaluate in unless the source object writes `signal` first.
  const head: IrExpr[] = timeout ? [ms!, value] : [value];
  const staged = timersPromisesArgs(lowerer, loc, head, opts);
  const args = [...(staged?.head ?? head)];
  const ref = staged?.ref ?? opts.ref;
  const signal = staged === null ? opts.signal : staged.signal;
  args.push(ref);
  if (signal !== null) args.push(signal);
  const fn =
    signal !== null
      ? timeout
        ? "tp.setTimeoutSignal"
        : "tp.setImmediateSignal"
      : timeout
        ? "tp.setTimeoutValue"
        : "tp.setImmediateValue";
  const call: IrExpr = { kind: "libCall", fn, args, type, loc };
  return staged === null ? call : { kind: "seqExpr", stmts: staged.stmts, result: call, type, loc };
}

/** scheduler.wait(delay[, options]) and scheduler.yield(): Node's Scheduler
 * methods return setTimeout(delay, undefined, options) and setImmediate(),
 * so both settle a void promise from the same timer heap and immediate
 * queue. The options object takes `ref` and `signal` as setTimeout's does. */
function lowerSchedulerCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  member: "scheduler.wait" | "scheduler.yield",
  loc: SrcLoc,
): IrExpr {
  const promiseVoid: IrType = { kind: "promise", inner: VOID };
  if (member === "scheduler.yield")
    return { kind: "libCall", fn: "tp.setImmediate", args: [], type: promiseVoid, loc };
  // The scheduler.wait libCalls emit timers/promises setTimeout's runtime
  // calls; mock.timers mocks scheduler.wait and leaves setTimeout's named
  // and namespace imports real. An omitted delay is NaN, Node's undefined.
  const [delayNode, optionsNode] = expr.arguments.nodes;
  const ms: IrExpr = delayNode
    ? lowerer.lowerExprExpecting(delayNode, F64)
    : { kind: "numLit", value: NaN, type: F64, loc };
  if (optionsNode === undefined)
    return { kind: "libCall", fn: "tp.schedulerWait", args: [ms], type: promiseVoid, loc };
  const opts = timersPromisesOptions(lowerer, member, optionsNode, loc);
  const value: IrExpr = {
    kind: "intrinsic",
    name: "promise.resolve",
    args: [],
    type: promiseVoid,
    loc,
  };
  const head: IrExpr[] = [ms, value];
  const staged = timersPromisesArgs(lowerer, loc, head, opts);
  const args = [...(staged?.head ?? head)];
  const ref = staged?.ref ?? opts.ref;
  const signal = staged === null ? opts.signal : staged.signal;
  args.push(ref);
  if (signal !== null) args.push(signal);
  const call: IrExpr = {
    kind: "libCall",
    fn: signal === null ? "tp.schedulerWaitValue" : "tp.schedulerWaitSignal",
    args,
    type: promiseVoid,
    loc,
  };
  return staged === null
    ? call
    : { kind: "seqExpr", stmts: staged.stmts, result: call, type: promiseVoid, loc };
}

/** A timers/promises options object literal as the runtime calls take it:
 * `ref` (true when absent), `signal` (null when absent), and the order the
 * source writes the options in. */
interface TimersPromisesOptions {
  ref: IrExpr;
  signal: IrExpr | null;
  order: ("ref" | "signal")[];
}

/** The `ref` (true when absent) and `signal` (null when absent) options of
 * a timers/promises options object literal, plus the order the source writes
 * them in. Options that are not an object literal fence. `refShorthand` is
 * false for a caller that evaluates the options as (ref, signal) regardless
 * of source order, so accepting `{ ref }` there would change which value the
 * timer keeps. */
function timersPromisesOptions(
  lowerer: Lowerer,
  member: string,
  optionsNode: ts.Expression | undefined,
  loc: SrcLoc,
  { refShorthand = true }: { refShorthand?: boolean } = {},
): TimersPromisesOptions {
  const absent: IrExpr = { kind: "boolLit", value: true, type: BOOL, loc };
  if (optionsNode === undefined) return { ref: absent, signal: null, order: [] };
  if (!ts.isObjectLiteralExpression(optionsNode)) {
    lowerer.noLowering(
      `timers/promises ${member} options that are not an object literal`,
      optionsNode,
      "pass the options as an object literal: { ref, signal }",
    );
    return { ref: absent, signal: null, order: [] };
  }
  let ref: IrExpr = absent;
  let signal: IrExpr | null = null;
  const order: ("ref" | "signal")[] = [];
  for (const prop of optionsNode.properties.nodes) {
    const name = prop.name && ts.isIdentifier(prop.name) ? prop.name.text : null;
    const shorthandValue = ts.isShorthandPropertyAssignment(prop)
      ? (prop.name as ts.Identifier)
      : null;
    if (
      name === "signal" &&
      (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
    ) {
      signal = lowerer.lowerExprExpecting(
        ts.isPropertyAssignment(prop) ? prop.initializer : shorthandValue!,
        DYN,
      );
      order.push("signal");
    } else if (
      name === "ref" &&
      (ts.isPropertyAssignment(prop) || (refShorthand && ts.isShorthandPropertyAssignment(prop)))
    ) {
      // Node destructures `ref = true`: an undefined value is the default,
      // evaluated once like any other, and `false` stays false.
      ref = lowerBuiltinOptionalDefault(
        lowerer,
        ts.isPropertyAssignment(prop) ? prop.initializer : shorthandValue!,
        BOOL,
        absent,
      );
      order.push("ref");
    } else if (name === "ref" && ts.isShorthandPropertyAssignment(prop)) {
      lowerer.noLowering(
        `timers/promises ${member} shorthand ref option`,
        prop,
        "write the option as { ref: value }",
      );
    } else {
      lowerer.noLowering(
        `timers/promises ${member} options other than ref and signal`,
        prop,
        "the lowered options object takes ref: boolean and signal: AbortSignal",
      );
    }
  }
  return { ref, signal, order };
}

/** The delay, resolve value and options of a timers/promises runtime call in
 * the order the source evaluates them. The calls take the options as
 * (ref, signal), so an options object that writes `signal` before `ref`
 * would evaluate its property values in the wrong order; there the leading
 * arguments and the option values are staged into hidden locals in source
 * order instead. Null when the source order already matches the call. */
function timersPromisesArgs(
  lowerer: Lowerer,
  loc: SrcLoc,
  head: IrExpr[],
  opts: TimersPromisesOptions,
): { stmts: IrStmt[]; head: IrExpr[]; ref: IrExpr; signal: IrExpr | null } | null {
  const signalAt = opts.order.indexOf("signal");
  const refAt = opts.order.indexOf("ref");
  if (opts.signal === null || signalAt < 0 || refAt < 0 || signalAt > refAt) return null;
  const stmts: IrStmt[] = [];
  const stage = (e: IrExpr): IrExpr => {
    const local = lowerer.declareHiddenLocal("%timerArg", e.type);
    stmts.push({ kind: "varDecl", localId: local.id, init: e, loc });
    return { kind: "varRef", localId: local.id, type: e.type, loc };
  };
  const stagedHead = head.map(stage);
  const values = new Map<string, IrExpr>();
  for (const name of opts.order) values.set(name, stage(name === "ref" ? opts.ref : opts.signal!));
  return {
    stmts,
    head: stagedHead,
    ref: values.get("ref")!,
    signal: values.get("signal")!,
  };
}
