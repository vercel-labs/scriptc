import { lowerReadlineCursorCall } from "./builtins/readline.js";
import { lowerTtyWriteStreamCall } from "./builtins/tty.js";
import {
  lowerFsPromisesWatchCall,
  lowerFsWatchFileCall,
  lowerFsOpenAsBlobCall,
  lowerMkdtempDisposableCall,
} from "./builtins/filesystem.js";
import {
  lowerEventLoopUtilizationCall,
  lowerTimerifyCall,
  lowerMonitorEventLoopDelayCall,
  lowerCreateHistogramCall,
} from "./builtins/performance.js";
import { lowerCreateSlidingWindowHistogramCall } from "./builtins/sliding-histogram.js";
import {
  lowerEnvironmentData,
  lowerPostMessageToThread,
  lowerReceiveMessageOnPort,
  lowerUncloneable,
  lowerUntransferable,
} from "./builtins/workers.js";
import * as ts from "../ts7/adapter.js";
import { dynUndefinedExpr, strLit } from "../../ir/build.js";
import { BOOL, DYN, type IrExpr, STRING, type SrcLoc, VOID } from "../../ir/ir.js";
import { lowerEventsEmitterHelper, lowerEventsOn, lowerEventsOnce } from "./lower-event-emitter.js";
import { lowerBase64Call } from "./lower-calls.js";
import type { Lowerer } from "./lowerer.js";
import { checkedTimerStyleCallback, lowerTimersMemberCall } from "./lower-timers.js";
import { lowerStreamModuleCall } from "./lower-stream.js";
import { lowerCallbackPromisify } from "./builtins/promisify-callback.js";
import { lowerNodeModuleCall } from "./builtins/module-resolution.js";
import { builtinModuleFnOf, builtinFenceHintOf } from "./surfaces.js";
import { builtinModuleHasOwnMember } from "./builtin-module-members.js";
import { builtinNamespaceMemberTest, reflectOverNamespaceExpr } from "./builtin-namespace-probe.js";
import { foldedStringKeyOf } from "./expressions/object-literals.js";
import { resultIsDiscarded } from "./call-position.js";
import { locOf, requireSpecOf } from "../program.js";

/** `events.addAbortListener(signal, listener)`: the runtime registers the
 * once/resist-stop-propagation abort listener (or queues the call for an
 * aborted signal) and answers the disposer; the Disposable is a fresh
 * object carrying it under Symbol.dispose. */
export function lowerAddAbortListener(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  if (args.length > 2 || args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`addAbortListener with this argument list`, expr);
  }
  const values = [0, 1].map((i) =>
    args[i] ? lowerer.lowerExprExpecting(args[i]!, DYN) : dynUndefinedExpr(loc),
  );
  const key: IrExpr = {
    kind: "dynFrom",
    value: {
      kind: "libCall",
      fn: "sym.wellKnown",
      args: [{ kind: "strLit", value: "dispose", type: { kind: "string" }, loc }],
      type: { kind: "symbol" },
      loc,
    },
    type: DYN,
    loc,
  };
  const dispose: IrExpr = {
    kind: "libCall",
    fn: "events.addAbortListener",
    args: values,
    type: DYN,
    loc,
  };
  return { kind: "dynObjLit", fields: [{ key, value: dispose }], type: DYN, loc };
}

/** graceful-fs's `gracefulify(fsModule)` (graceful-fs is served as node:fs —
 * builtin-modules.ts): it patches a module object with the retry queue,
 * which statically lowered fs calls never consult, so the call statement
 * is a no-op. The argument still evaluates unless it is a plain reference
 * (the patched module, typically `require("fs")` or a namespace binding).
 * The returned module object has no representation; other positions
 * fence. */
function lowerGracefulify(lowerer: Lowerer, expr: ts.CallExpression, loc: SrcLoc): IrExpr {
  const args = expr.arguments.nodes;
  if (!resultIsDiscarded(expr) || args.length !== 1 || ts.isSpreadElement(args[0]!)) {
    lowerer.noLowering(
      "gracefulify",
      expr,
      "graceful-fs compiles as node:fs; gracefulify(fsModule) lowers as a statement whose result is unused",
    );
  }
  let arg: ts.Expression = args[0]!;
  while (ts.isParenthesizedExpression(arg)) arg = arg.expression;
  const plain =
    ts.isIdentifier(arg) ||
    (ts.isCallExpression(arg) && requireSpecOf(arg) !== null) ||
    (ts.isPropertyAccessExpression(arg) && ts.isIdentifier(arg.expression));
  if (plain) return { kind: "seqExpr", stmts: [], result: dynUndefinedExpr(loc), type: DYN, loc };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: lowerer.lowerExpr(arg), loc: locOf(arg) }],
    result: dynUndefinedExpr(loc),
    type: DYN,
    loc,
  };
}

/** `ns.hasOwnProperty("name")` on a builtin module namespace: Node's own
 * member test answered from the census's own names. An `import * as`
 * namespace object has a null prototype and no hasOwnProperty at all (Node
 * throws TypeError), so that spelling keeps a fence. A non-literal
 * string key answers through the interned name-comparison helper. */
function lowerBuiltinHasOwnPropertyCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
): IrExpr | null {
  const callee = expr.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken) return null;
  if (callee.name.text !== "hasOwnProperty") return null;
  const shape = lowerer.builtinNamespaceShapeOf(callee.expression);
  if (shape === null) return null;
  if (shape.flavor === "esm")
    lowerer.unsupported(
      "SC1090",
      expr,
      "hasOwnProperty on an 'import * as' module namespace (Node's module namespace objects have no hasOwnProperty; the call throws TypeError)",
    );
  if (shape.flavor === "unknown")
    lowerer.unsupported(
      "SC1090",
      expr,
      "hasOwnProperty on a builtin module namespace whose runtime shape is not known statically (bind the namespace where it is imported or required)",
    );
  if (expr.arguments.nodes.length !== 1) return null;
  const arg = expr.arguments.nodes[0]!;
  if (ts.isSpreadElement(arg)) return null;
  const key = foldedStringKeyOf(lowerer, arg);
  if (key !== null) {
    const own = builtinModuleHasOwnMember(shape.module, shape.flavor, key);
    return own === null
      ? null
      : reflectOverNamespaceExpr(
          lowerer,
          callee.expression,
          { kind: "boolLit", value: own, type: BOOL, loc },
          loc,
        );
  }
  // A runtime string key answers through the same interned census-name
  // helper the `in` operator uses, over the own names only.
  if (lowerer.mapTypeOf(lowerer.typeOf(arg))?.kind !== "string") return null;
  const member = builtinNamespaceMemberTest(
    lowerer,
    shape,
    true,
    lowerer.lowerExprExpecting(arg, STRING),
    loc,
  );
  return member === null ? null : reflectOverNamespaceExpr(lowerer, callee.expression, member, loc);
}

/** Named imports, namespace members and callable aliases share validation
 * and dispatch. Resolve diagnostic provenance only if no handler accepts. */
export function lowerBuiltinCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  bi: { module: string; member: string },
  loc: SrcLoc,
  namespaceMember?: ts.MemberName,
): IrExpr {
  if (bi.module === "tty" && bi.member === "WriteStream") {
    return lowerTtyWriteStreamCall(lowerer, expr, loc);
  }
  if (bi.module === "child_process" && (bi.member === "execFile" || bi.member === "exec")) {
    return lowerer.lowerExecFileCall(expr, loc, bi.member === "exec");
  }
  if (bi.member === "hasOwnProperty") {
    const own = lowerBuiltinHasOwnPropertyCall(lowerer, expr, loc);
    if (own) return own;
  }
  if (bi.module === "events" && bi.member === "addAbortListener") {
    return lowerAddAbortListener(lowerer, expr, loc);
  }
  if (bi.module === "events" && bi.member === "once") return lowerEventsOnce(lowerer, expr, loc);
  if (bi.module === "events" && bi.member === "on") return lowerEventsOn(lowerer, expr, loc);
  if (bi.module === "buffer" && (bi.member === "atob" || bi.member === "btoa")) {
    return lowerBase64Call(lowerer, expr, bi.member, loc);
  }
  if (bi.module === "buffer" && bi.member === "resolveObjectURL") {
    // buffer.resolveObjectURL(id): the Blob registered under an object URL's
    // id, or undefined when nothing is registered under it. Node coerces the
    // argument with the template-literal ToString, so any value is boxed and
    // the runtime converts it — a symbol throws there, as Node's does.
    const args = expr.arguments.nodes;
    if (args.length !== 1 || ts.isSpreadElement(args[0]!)) {
      lowerer.noLowering("buffer.resolveObjectURL with this argument shape", expr);
    }
    const value = lowerer.lowerExpr(args[0]!);
    const id: IrExpr =
      value.type.kind === "dyn" ? value : { kind: "dynFrom", value, type: DYN, loc };
    return { kind: "libCall", fn: "buffer.resolveObjectURL", args: [id], type: DYN, loc };
  }
  if (bi.module === "perf_hooks" && bi.member === "monitorEventLoopDelay") {
    return lowerMonitorEventLoopDelayCall(lowerer, expr);
  }
  if (bi.module === "perf_hooks" && bi.member === "createHistogram") {
    return lowerCreateHistogramCall(lowerer, expr);
  }
  if (bi.module === "perf_hooks" && bi.member === "createSlidingWindowHistogram") {
    return lowerCreateSlidingWindowHistogramCall(lowerer, expr);
  }
  if (bi.module === "perf_hooks" && bi.member === "eventLoopUtilization") {
    return lowerEventLoopUtilizationCall(lowerer, expr);
  }
  if (bi.module === "perf_hooks" && bi.member === "timerify") {
    return lowerTimerifyCall(lowerer, expr, loc);
  }
  if (bi.module === "events") {
    const helper = lowerEventsEmitterHelper(lowerer, expr, bi.member, loc);
    if (helper) return helper;
  }
  if (bi.module === "timers") {
    const timersServed = lowerTimersMemberCall(lowerer, expr, bi.member, loc);
    if (timersServed) return timersServed;
  }
  // `import { nextTick } from "node:process"`: the named import is the same
  // scheduling call as process.nextTick (checkedTimerStyleCallback's path).
  if (bi.module === "process" && bi.member === "nextTick") {
    if (expr.arguments.nodes.length === 0) {
      return {
        kind: "libCall",
        fn: "error.argTypeThrow",
        args: [strLit("callback", loc), strLit("of type function", loc), dynUndefinedExpr(loc)],
        type: VOID,
        loc,
      };
    }
    return checkedTimerStyleCallback(
      lowerer,
      expr.arguments.nodes,
      "process.nextTick",
      loc,
      (cb) => ({
        kind: "libCall",
        fn: "process.nextTick",
        args: [cb],
        type: VOID,
        loc,
      }),
    );
  }
  const clusterServed = lowerer.lowerClusterModuleCall(expr, bi, loc);
  if (clusterServed) return clusterServed;
  const served = lowerer.lowerNetModuleCall(expr, bi, loc);
  if (served) return served;
  const dgramServed = lowerer.lowerDgramDnsModuleCall(expr, bi, loc);
  if (dgramServed) return dgramServed;
  const assertServed = lowerer.lowerAssertModuleCall(expr, bi, loc);
  if (assertServed) return assertServed;
  const testServed = lowerer.lowerNodeTestModuleCall(expr, bi, loc);
  if (testServed) return testServed;
  const utilServed = lowerer.lowerUtilModuleCall(expr, bi, loc);
  if (utilServed) return utilServed;
  if (bi.module === "util" && bi.member === "promisify") {
    const promisified = lowerCallbackPromisify(lowerer, expr, loc);
    if (promisified) return promisified;
  }
  const streamServed = lowerStreamModuleCall(lowerer, expr, bi, loc);
  if (streamServed) return streamServed;
  const fsTs = lowerer.lowerFsToUnixTimestampCall(expr, bi, loc);
  if (fsTs) return fsTs;
  // fs.watchFile/fs.unwatchFile have no table entry (their checked-dynamic
  // form is the fs.watchFileChk ladder below), so the typed polling forms
  // dispatch here; anything else falls through to the ladder and the fence.
  if (bi.module === "fs" && (bi.member === "watchFile" || bi.member === "unwatchFile")) {
    const polling = lowerFsWatchFileCall(lowerer, expr, loc, bi.member === "unwatchFile");
    if (polling) return polling;
  }
  // fsPromises.watch: the async iterator a `for await` drains (the
  // lowering of that loop drives it; any other use has no lowering and is
  // refused where it stands).
  // fsPromises.mkdtempDisposable / fs.mkdtempDisposableSync: the created
  // directory plus its removal and disposal hooks.
  if (
    (bi.module === "fs/promises" && bi.member === "mkdtempDisposable") ||
    (bi.module === "fs" && bi.member === "mkdtempDisposableSync")
  ) {
    const disposable = lowerMkdtempDisposableCall(
      lowerer,
      expr,
      bi.member === "mkdtempDisposable",
      loc,
    );
    if (disposable) return disposable;
  }
  if (bi.module === "fs/promises" && bi.member === "watch") {
    const watching = lowerFsPromisesWatchCall(lowerer, expr, loc);
    if (watching) return watching;
    lowerer.noLowering(
      "fsPromises.watch outside a for await",
      expr,
      "the iterator is consumed by `for await (const info of fsPromises.watch(path, options))`, which is the only supported shape",
    );
  }
  // fs.openAsBlob: Node's Blob over a file's bytes, read on demand.
  if (bi.module === "fs" && bi.member === "openAsBlob") {
    return lowerFsOpenAsBlobCall(lowerer, expr, loc);
  }
  const fsLadder = lowerer.lowerFsLadderCall(expr, bi, loc);
  if (fsLadder) return fsLadder;
  const cryptoServed = lowerer.lowerCryptoModuleCall(expr, bi, loc);
  if (cryptoServed) return cryptoServed;
  const timersInterval = lowerer.lowerTimersPromisesSetInterval(expr, bi, loc);
  if (timersInterval) return timersInterval;
  const nodeModuleServed = lowerNodeModuleCall(lowerer, expr, bi, loc);
  if (nodeModuleServed) return nodeModuleServed;
  if (bi.module === "readline") {
    const cursorServed = lowerReadlineCursorCall(lowerer, expr, bi.member, loc);
    if (cursorServed) return cursorServed;
  }
  if (bi.module === "worker_threads" && bi.member === "receiveMessageOnPort") {
    return lowerReceiveMessageOnPort(lowerer, expr);
  }
  if (bi.module === "worker_threads" && bi.member === "postMessageToThread") {
    return lowerPostMessageToThread(lowerer, expr);
  }
  if (
    bi.module === "worker_threads" &&
    (bi.member === "setEnvironmentData" || bi.member === "getEnvironmentData")
  ) {
    return lowerEnvironmentData(lowerer, expr, bi.member);
  }
  if (
    bi.module === "worker_threads" &&
    (bi.member === "markAsUntransferable" || bi.member === "isMarkedAsUntransferable")
  ) {
    return lowerUntransferable(lowerer, expr, bi.member);
  }
  if (bi.module === "worker_threads" && bi.member === "markAsUncloneable") {
    return lowerUncloneable(lowerer, expr);
  }
  if (bi.module === "fs" && bi.member === "gracefulify")
    return lowerGracefulify(lowerer, expr, loc);
  const builtinFn = builtinModuleFnOf(lowerer, bi.module, bi.member);
  if (!builtinFn) {
    lowerer.noLowering(
      `${bi.module}.${bi.member}`,
      expr,
      builtinFenceHintOf(bi.module, bi.member),
      namespaceMember
        ? lowerer.checker.getSymbolAtLocation(namespaceMember)
        : ts.isIdentifier(expr.expression)
          ? lowerer.resolveValueSymbol(expr.expression)
          : undefined,
    );
  }
  return lowerer.lowerBuiltinModuleCall(expr, bi, builtinFn, loc);
}
