import { voidThunkValue } from "../void-thunk.js";
import { keyedHelperName } from "../stable-names.js";
import { stdinKeypressListener } from "./readline.js";
import { lowerWithCheckedParams } from "./child-process-methods.js";
import {
  envSnapshotHelper,
  isAmbientProcessEnv,
  lowerProcessLoadEnvFile,
  refuseDefinedEnvKey,
  refuseDefinedEnvWrite,
} from "./environment.js";
import {
  dynUndefinedExpr,
  nodeThrowExpr,
  boolLit,
  numLit,
  strLit,
  varRef,
} from "../../../ir/build.js";
import { withIgnoredArguments } from "./call-arguments.js";
import { dynArgumentPack } from "../call-arguments.js";
import { checkedTimerStyleCallback } from "../lower-timers.js";
import { isTimerHandleTyped } from "./timers.js";
import * as ts from "../../ts7/adapter.js";
import { withoutParenthesesTypeWrappers } from "../../outer-expressions.js";
import { requestGeneralStreamSurface } from "../general-streams.js";
import {
  isDeclaredInAmbientModule,
  isDeclaredInAmbientNamespace,
  isGeneralNodeStreamInterface,
} from "../../type-mapper.js";
import { knownBufEncoding, lowerEncodingArgument } from "../containers/bytes.js";
import { type Lowerer, own } from "../lowerer.js";
import { isJsSourceFile, locOf } from "../../program.js";
import { isSafeToDiscard } from "../expressions/evaluation-safety.js";
import { resultIsDiscarded } from "../call-position.js";
import { defaultAfterUndefined, lowerStaticallyUndefinedArgument } from "../optional-arguments.js";
import { voidizedCallback } from "../lower-server.js";
import {
  BIGINT_T,
  BOOL,
  BYTES_U8,
  DYN,
  F64,
  PROCSTREAM_T,
  type IrExpr,
  type IrLibFn,
  type IrStmt,
  type IrType,
  STRING,
  type SrcLoc,
  UNDEFINED_T,
  VOID,
  arrayOf,
  canBoxFuncIntoDyn,
  funcOf,
  isUnitType,
  setOf,
  typeKey,
} from "../../../ir/ir.js";
import { lowerBuiltinLoaderValue } from "../lower-builtin-values.js";
import { builtinFunctionValue } from "../lower-exprs.js";
import { canonicalBuiltinModule } from "../../builtin-modules.js";
import {
  lowerProcessIpcDisconnect,
  lowerProcessIpcSend,
  ipcMessageListener,
  ipcDisconnectListener,
} from "./ipc.js";
import { lowerDiagnosticsSubscriber, lowerTracingArguments } from "./async-context.js";
import { isCheckerPanic } from "../../../diagnostics/diagnostic.js";
import { refuseCallbackThis } from "../callback-arg.js";

/** The process events whose listeners register as checked-dynamic callbacks
 * and whose emit has no default handling of its own, so `process.emit` can
 * dispatch them in the runtime (scr_process_emit_named). Keep this set and
 * that function in step. */
const DISPATCHED_PROCESS_EVENTS: ReadonlySet<string> = new Set([
  "uncaughtException",
  "uncaughtExceptionMonitor",
  "worker",
]);

/** The process events whose emit a checked-dynamic dispatch cannot reproduce
 * yet: the typed listener closures (exit, beforeExit, signals, IPC), the
 * warning family (Node's emit prints the default report as well), and the
 * rejection families (their listeners take a promise). */
const UNSUPPORTED_PROCESS_EVENTS: ReadonlySet<string> = new Set([
  "warning",
  "unhandledRejection",
  "rejectionHandled",
  "multipleResolves",
  "exit",
  "beforeExit",
  "message",
  "disconnect",
]);

/** A `process.emit('error', ...)` in value position: `stmts` build the
 * argument vector, then `call` throws (it never returns), so the expression
 * ends in an unreachable read behind a fence. */
function emitThrows(lowerer: Lowerer, stmts: IrStmt[], call: IrExpr, loc: SrcLoc): IrExpr {
  const slot = lowerer.declareHiddenLocal("%emitError", BOOL);
  slot.mutable = true;
  return {
    kind: "seqExpr",
    stmts: [
      ...stmts,
      { kind: "exprStmt", expr: call, loc },
      { kind: "varDecl", localId: slot.id, init: null, loc },
      {
        kind: "runtimeFence",
        code: "SC9002",
        message: "unreachable: process.emit('error') returned — please report this",
        loc,
      },
    ],
    result: varRef(slot.id, BOOL, loc),
    diverges: true,
    type: BOOL,
    loc,
  };
}

/** Whether the process has an IPC channel, Node's test for defining
 * process.send and process.disconnect: a channel this fork child opened
 * (programs with fork targets only), or a non-empty NODE_CHANNEL_FD from a
 * Node.js parent, the variable Node itself tests at startup. Built from the
 * existing environment read, so the presence test links no runtime code. */
export function processHasIpc(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  const envT = lowerer.envValueType();
  const unionId = (envT as IrType & { kind: "union" }).unionId;
  const stringTag = lowerer.armTag(unionId, STRING);
  const value = lowerer.declareHiddenLocal("%channelFd", envT);
  const fromNode: IrExpr = {
    kind: "seqExpr",
    stmts: [
      {
        kind: "varDecl",
        localId: value.id,
        init: {
          kind: "libCall",
          fn: "process.envGet",
          args: [strLit("NODE_CHANNEL_FD", loc)],
          type: envT,
          loc,
        },
        loc,
      },
    ],
    result: {
      kind: "logical",
      op: "&&",
      left: {
        kind: "unionIsTag",
        unionId,
        tag: stringTag,
        negated: false,
        value: varRef(value.id, envT, loc),
        type: BOOL,
        loc,
      },
      right: {
        kind: "toBool",
        operand: {
          kind: "unionNarrow",
          unionId,
          tag: stringTag,
          value: varRef(value.id, envT, loc),
          type: STRING,
          loc,
        },
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    },
    type: BOOL,
    loc,
  };
  // A cluster worker's channel is the re-exec marker's, so it is a runtime
  // question whether this process has one (the primary does not). The
  // marker channel answers process.ipcOpen, which the child unit owns.
  if (lowerer.forkTargets.length === 0 && !lowerer.clusterUsed) return fromNode;
  return {
    kind: "logical",
    op: "||",
    left: { kind: "libCall", fn: "process.ipcOpen", args: [], type: BOOL, loc },
    right: fromNode,
    type: BOOL,
    loc,
  };
}

/** True when the value of `node` is consumed only by ToBoolean: a
 * condition, the operand of `!`, `Boolean(node)`, or an operand of `&&` /
 * `||` whose own value is consumed that way (or discarded, for the left
 * operand). */
export function isTruthinessOnlyRead(lowerer: Lowerer, node: ts.Expression): boolean {
  let child: ts.Node = node;
  let parent = node.parent;
  while (parent !== undefined && ts.isParenthesizedExpression(parent)) {
    child = parent;
    parent = parent.parent;
  }
  if (parent === undefined) return false;
  if (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent))
    return parent.expression === child;
  if (ts.isForStatement(parent)) return parent.condition === child;
  if (ts.isConditionalExpression(parent)) return parent.condition === child;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (ts.isCallExpression(parent)) {
    return (
      !parent.questionDotToken &&
      parent.arguments.nodes.length === 1 &&
      parent.arguments.nodes[0] === child &&
      lowerer.isStdlibGlobal(parent.expression, "Boolean")
    );
  }
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    if (op !== ts.SyntaxKind.AmpersandAmpersandToken && op !== ts.SyntaxKind.BarBarToken)
      return false;
    if (isTruthinessOnlyRead(lowerer, parent)) return true;
    let outer: ts.Node | undefined = parent.parent;
    while (outer !== undefined && ts.isParenthesizedExpression(outer)) outer = outer.parent;
    return parent.left === child && outer !== undefined && ts.isExpressionStatement(outer);
  }
  return false;
}

/** Whether a program source reads process.exitCode. Such a program
 * records its exit-code assignments (process.setExitCodeTracked), so a
 * read can tell an unset code from 0; other programs keep the untracked
 * write. Computed once per lowering pass. */
export function programReadsExitCode(lowerer: Lowerer): boolean {
  if (lowerer.readsExitCode !== null) return lowerer.readsExitCode;
  let found = false;
  const walk = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "exitCode" &&
      !(
        ts.isBinaryExpression(node.parent) &&
        node.parent.left === node &&
        node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) &&
      lowerer.stdlibGlobalMember(node, "process") === "exitCode"
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, walk);
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    walk(sf);
    if (found) break;
  }
  lowerer.readsExitCode = found;
  return found;
}

/** Whether any program file replaces a process output stream's write
 * method: `process.stdout.write = …` / `process.stderr.write = …`, or the
 * same assignment through a first-class alias of the stream (a value whose
 * type maps to the process stream). Such a program routes its typed
 * stdout/stderr writes through the stream object, so the replacement sees
 * them with their arguments, as in Node. Cached per program. Node islands
 * need no such scan: a program that holds the stream object at all shares
 * its write slot with them (the stdioObject runtime feature). */
export function programPatchesStdio(lowerer: Lowerer): boolean {
  if (lowerer.patchesStdio !== null) return lowerer.patchesStdio;
  let found = false;
  const isStream = (recv: ts.Expression): boolean => {
    if (ts.isPropertyAccessExpression(recv)) {
      const direct = lowerer.stdlibGlobalMember(recv, "process");
      if (direct === "stdout" || direct === "stderr") return true;
    }
    // An arbitrary receiver's mapping is a query, never a commit: a checker
    // panic (the type has no readable form) is not a patch site.
    try {
      return lowerer.mapTypeOf(lowerer.typeOf(recv))?.kind === "procStream";
    } catch (e) {
      if (!isCheckerPanic(e)) throw e;
      return false;
    }
  };
  const walk = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "write"
    ) {
      if (isStream(node.left.expression)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, walk);
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    walk(sf);
    if (found) break;
  }
  lowerer.patchesStdio = found;
  return found;
}

/** Whether the program may write `process.hrtime` or its `bigint` member
 * (fail closed). A direct `process.hrtime.bigint()` call site compiles to the
 * runtime's clock, which is only Node's answer while nothing can replace
 * the member. So the fact is set by any write that could reach it: an
 * assignment (any operator), delete, or increment/decrement whose target is
 * the hrtime object, the process global's `hrtime` member, or any value of a
 * type that may hold the hrtime (untyped, or callable with a `bigint`
 * member — an inferred alias keeps that shape), through dot or bracket
 * access; and any `Object.assign`/`defineProperty`/`defineProperties` or
 * `Reflect.set` on such a value. Such a program keeps the dynamic call,
 * which reads the live member. Cached per program. */
export function programPatchesHrtime(lowerer: Lowerer): boolean {
  if (lowerer.patchesHrtime !== null) return lowerer.patchesHrtime;
  let found = false;
  /** Whether a value could be the hrtime object. */
  const isHrtimeValue = (recv: ts.Expression): boolean => {
    const bare = withoutParenthesesTypeWrappers(recv);
    if (ts.isPropertyAccessExpression(bare)) {
      if (lowerer.stdlibGlobalMember(bare, "process") === "hrtime") return true;
    }
    if (lowerer.isStdlibGlobal(bare, "process")) return true;
    try {
      const type = lowerer.typeOf(recv);
      if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) return true;
      // process.hrtime's type is a callable with a `bigint` member; an
      // inferred alias of it keeps that shape.
      if (
        lowerer.checker.getCallSignatures(type).length > 0 &&
        lowerer.checker.getPropertyOfType(type, "bigint") !== undefined
      )
        return true;
      return lowerer.mapTypeOf(type)?.kind === "dyn";
    } catch (e) {
      // A checker panic cannot prove the write absent: fail closed.
      if (!isCheckerPanic(e)) throw e;
      return true;
    }
  };
  const isProcessGlobal = (expr: ts.Expression): boolean =>
    lowerer.isStdlibGlobal(withoutParenthesesTypeWrappers(expr), "process");
  /** Whether a write target can reach the hrtime member. */
  const isTarget = (node: ts.Expression): boolean => {
    if (ts.isPropertyAccessExpression(node)) {
      if (node.name.text === "hrtime" && isProcessGlobal(node.expression)) return true;
      // Any member of the hrtime object could be the one that matters
      // (`bigint`), or change whether it is callable.
      return !isProcessGlobal(node.expression) && isHrtimeValue(node.expression);
    }
    if (ts.isElementAccessExpression(node)) {
      if (isProcessGlobal(node.expression)) {
        const key = node.argumentExpression;
        // A computed key cannot be proven not to be "hrtime".
        return key === undefined || !ts.isStringLiteralLike(key) || key.text === "hrtime";
      }
      return isHrtimeValue(node.expression);
    }
    return false;
  };
  /** The name of a global constructor receiver (`Object`, `Reflect`,
   * `globalThis.Object`, …), or null. */
  const globalCtorName = (expr: ts.Expression): string | null => {
    const bare = withoutParenthesesTypeWrappers(expr);
    if (ts.isIdentifier(bare)) return lowerer.isStdlibGlobal(bare, bare.text) ? bare.text : null;
    if (ts.isPropertyAccessExpression(bare) && ts.isIdentifier(bare.expression)) {
      const root = bare.expression;
      if (root.text === "globalThis" && lowerer.isStdlibGlobal(root, "globalThis")) {
        return bare.name.text;
      }
    }
    return null;
  };
  /** Object.assign/defineProperty/defineProperties and Reflect.set on a
   * value that could hold the hrtime object install or replace the member. */
  const isMemberInstall = (node: ts.CallExpression): boolean => {
    const callee = withoutParenthesesTypeWrappers(node.expression);
    if (!ts.isPropertyAccessExpression(callee)) return false;
    const method = callee.name.text;
    const base = globalCtorName(callee.expression);
    const installs =
      (base === "Object" &&
        (method === "assign" || method === "defineProperty" || method === "defineProperties")) ||
      (base === "Reflect" && method === "set");
    if (!installs) return false;
    const target = node.arguments.nodes[0];
    return target !== undefined && isHrtimeValue(target);
  };
  const walk = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      isTarget(node.left)
    ) {
      found = true;
      return;
    }
    if (ts.isDeleteExpression(node) && isTarget(node.expression)) {
      found = true;
      return;
    }
    if (
      ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      isTarget(node.operand)
    ) {
      found = true;
      return;
    }
    if (ts.isCallExpression(node) && isMemberInstall(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, walk);
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    walk(sf);
    if (found) break;
  }
  lowerer.patchesHrtime = found;
  return found;
}

/** The pinned Node release the runtime reports as process.versions.node
 * (packages/runtime/src/scr_lib.c SCR_NODE_COMPAT_VERSION, kept equal to
 * internal/compatibility/node-v24.json by test/node-pin.test.ts). */
export const NODE_COMPAT_VERSION = "24.22.1";

/** Whether an expression names the std IN stream: the global itself, an
 * alias or a parameter of tty.ReadStream (or the fallback declarations'
 * StdinStream). The value is the process stream scalar like stdout's, but
 * only stdin has the read side (pause, read, setEncoding, 'data'). */
export function isStdinStreamValue(lowerer: Lowerer, node: ts.Expression): boolean {
  if (processStreamMemberOf(lowerer, node) === "stdin") return true;
  const seen = new Set<ts.Type>();
  const derives = (type: ts.Type, depth: number): boolean => {
    if (depth > 8 || seen.has(type)) return false;
    seen.add(type);
    if (type.isUnionType() || type.isIntersectionType())
      return ts.constituentTypes(type).some((part) => derives(part, depth + 1));
    const sym = type.getSymbol();
    if (sym !== undefined && isStdinStreamSymbol(lowerer, sym)) return true;
    if (type.isClassOrInterface()) {
      for (const base of lowerer.checker.getBaseTypes(type))
        if (derives(base, depth + 1)) return true;
    }
    return false;
  };
  return derives(lowerer.checker.getNonNullableType(lowerer.typeOf(node)), 0);
}

function isStdinStreamSymbol(lowerer: Lowerer, symbol: ts.Symbol): boolean {
  return symbol.declarations.some((declaration) => {
    const name =
      declaration.name !== undefined && ts.isIdentifier(declaration.name)
        ? declaration.name.text
        : ts.symbolName(symbol);
    if (!(ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)))
      return false;
    if (!lowerer.isStdlibFile(ts.getSourceFileOfNode(declaration))) return false;
    if (name === "StdinStream") return true;
    return (
      name === "ReadStream" &&
      (isDeclaredInAmbientModule(declaration, "tty") ||
        isDeclaredInAmbientNamespace(declaration, "NodeJS"))
    );
  });
}

/** Method calls on first-class process-stream receivers (procStream —
 * a WritableStream-typed value like prefixStream's `output` param):
 * write(data) with one string and terminal geometry, dispatched onto
 * the original stdout/stderr descriptor. Other declared stream members
 * retain member-qualified diagnostics.
 * Null for non-procStream receivers. */
/** The tty.WriteStream cursor methods a process stream has only while its
 * descriptor is a terminal, by the rl.seq kind that builds their escape
 * sequence: cursorTo(x[, y]), moveCursor(dx, dy), clearLine(dir) and
 * clearScreenDown(). */
const CURSOR_STREAM_METHODS: ReadonlyMap<string, number> = new Map([
  ["cursorTo", 0],
  ["moveCursor", 1],
  ["clearLine", 2],
  ["clearScreenDown", 3],
]);

function isNullishNode(node: ts.Expression): boolean {
  const value = withoutParenthesesTypeWrappers(node);
  return (
    value.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(value) && value.text === "undefined")
  );
}

/** `out.cursorTo(x[, y][, callback])`, `out.moveCursor(dx, dy[, callback])`,
 * `out.clearLine(dir[, callback])` and `out.clearScreenDown([callback])`:
 * the escape sequence rl.seq builds, written through the stream. A stream
 * whose descriptor is no terminal has none of these methods in Node, so the
 * call throws Node's TypeError there instead of writing. */
function lowerProcStreamCursorCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  kind: number,
  loc: SrcLoc,
): IrExpr {
  const name = access.name.text;
  const args = [...call.arguments.nodes];
  const optional = call.questionDotToken !== undefined;
  if (args.some(ts.isSpreadElement)) {
    lowerer.noLowering(`WritableStream.${name} with a spread argument`, call);
  }
  const isFuncNode = (node: ts.Expression): boolean =>
    lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "func";
  const numberCount = kind === 0 || kind === 1 ? 2 : kind === 2 ? 1 : 0;
  const minimum = kind === 1 ? 2 : kind === 2 ? 1 : 0;
  let numberNodes: ts.Expression[];
  let callbackNode: ts.Expression | undefined;
  if (kind === 0 && args.length === 2 && isFuncNode(args[1]!)) {
    // cursorTo(x, callback): the second slot is the completion callback.
    numberNodes = [args[0]!];
    callbackNode = args[1];
  } else if (kind === 0 && args.length === 3 && args[2] !== undefined && isFuncNode(args[2])) {
    // cursorTo(x, y, callback), and cursorTo(x, undefined, callback).
    numberNodes = isNullishNode(args[1]!) ? [args[0]!] : [args[0]!, args[1]!];
    callbackNode = args[2];
  } else {
    numberNodes = args.slice(0, numberCount);
    callbackNode = args[numberCount];
  }
  const numeric = numberNodes.filter((node) => !isNullishNode(node));
  if (args.length > numberCount + 1 || numeric.length < minimum) {
    lowerer.noLowering(`WritableStream.${name} with ${args.length} arguments`, call);
  }
  const prelude: IrStmt[] = [];
  const stream = (() => {
    const slot = lowerer.declareHiddenLocal("%cursorStream", lowerer.irTypeOf(access.expression));
    const value = lowerer.lowerExpr(access.expression);
    prelude.push({ kind: "varDecl", localId: slot.id, init: value, loc });
    return { kind: "varRef" as const, localId: slot.id, type: value.type, loc };
  })();
  const isTTY = processStreamValueMember(lowerer, "isTTY", stream, loc);
  const terminal = isTTY === null ? null : lowerer.ensureBool(isTTY, access.expression);
  // Everything below runs only when the stream really is a terminal: Node
  // skips an optional call (and its arguments) on a pipe, and a plain one
  // throws.
  /* A plain call evaluates its arguments before the call is attempted;
   * only an optional call skips them when the method is absent. */
  const callStmts: IrStmt[] = [];
  const argStmts = optional ? callStmts : prelude;
  const hold = (label: string, value: IrExpr): IrExpr => {
    const slot = lowerer.declareHiddenLocal(label, value.type);
    argStmts.push({ kind: "varDecl", localId: slot.id, init: value, loc });
    return { kind: "varRef", localId: slot.id, type: value.type, loc };
  };
  let noX = false;
  const values: IrExpr[] = [];
  let hasB = false;
  for (let i = 0; i < numberNodes.length; i++) {
    const node = numberNodes[i]!;
    if (kind === 0 && isNullishNode(node)) {
      if (i === 0) {
        noX = true;
        values.push(numLit(0, loc));
      }
      continue;
    }
    if (!(lowerer.typeOf(node).flags & ts.TypeFlags.NumberLike)) {
      lowerer.noLowering(`WritableStream.${name} with an argument that is not a number`, node);
    }
    values.push(hold("%cursorArg", lowerer.lowerExprExpecting(node, F64)));
    if (i === 1) hasB = true;
  }
  let callback: IrExpr | null = null;
  if (callbackNode !== undefined && !isNullishNode(callbackNode)) {
    const c = lowerer.lowerExpr(callbackNode);
    if (c.type.kind !== "func" || c.type.params.length > 0 || c.type.ret.kind !== "void") {
      lowerer.noLowering(
        `WritableStream.${name} callbacks with parameters or a return value`,
        callbackNode,
        "() => void callbacks are supported",
      );
    }
    callback = hold("%cursorCallback", voidizedCallback(lowerer, c, loc));
  }
  const seqKind = noX && hasB && kind === 0 ? 4 : kind;
  /* The escape sequence is built only where the method exists: rl.seq
   * applies Node's NaN checks and throws ERR_INVALID_ARG_VALUE, and a
   * stream without the method never reaches them — its call answers the
   * TypeError first, after the arguments above have been evaluated. */
  const seqSlot = lowerer.declareHiddenLocal("%cursorSeq", STRING);
  callStmts.push({
    kind: "varDecl",
    localId: seqSlot.id,
    init: {
      kind: "libCall",
      fn: "rl.seq",
      args: [
        numLit(seqKind, loc),
        values[0] ?? numLit(0, loc),
        values[1] ?? numLit(0, loc),
        boolLit(hasB, loc),
      ],
      type: STRING,
      loc,
    },
    loc,
  });
  const seq: IrExpr = { kind: "varRef", localId: seqSlot.id, type: STRING, loc };
  /* Node's tty methods write through the stream (`stream.write(data,
   * callback)`, readline's cursorTo/moveCursor/...), so a replaced write
   * decides when — or whether — the completion callback runs. With a
   * callback the write goes through the stream object's own write method;
   * without one the direct descriptor write keeps its path. */
  const write: IrExpr = callback
    ? lowerer.coerceInto(
        call,
        {
          kind: "dynInvoke",
          recv: lowerer.coerceToExpected(
            { kind: "libCall", fn: "process.stdioOf", args: [stream], type: DYN, loc },
            DYN,
          ),
          method: "write",
          calleeName: name,
          args: [lowerer.coerceToExpected(seq, DYN), lowerer.coerceToExpected(callback, DYN)],
          type: DYN,
          loc,
        },
        BOOL,
      )
    : { kind: "libCall", fn: "procStream.write", args: [stream, seq], type: BOOL, loc };
  /* The branch that writes nothing (a zero-delta moveCursor, a cursorTo
   * without a column) still runs Node's next-tick callback. */
  const skip: IrExpr = callback
    ? {
        kind: "seqExpr",
        stmts: [
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "process.nextTick", args: [callback], type: VOID, loc },
            loc,
          },
        ],
        result: boolLit(true, loc),
        type: BOOL,
        loc,
      }
    : boolLit(true, loc);
  let callBody: IrExpr;
  if (noX && !hasB) {
    callBody = skip;
  } else if (kind === 1) {
    callBody = {
      kind: "ternary",
      cond: { kind: "libCall", fn: "rl.moves", args: [values[0]!, values[1]!], type: BOOL, loc },
      then: write,
      else_: skip,
      type: BOOL,
      loc,
    };
  } else {
    callBody = write;
  }
  const body: IrExpr = { kind: "seqExpr", stmts: callStmts, result: callBody, type: BOOL, loc };
  if (terminal === null) {
    return { kind: "seqExpr", stmts: prelude, result: body, type: BOOL, loc };
  }
  const absent: IrExpr = optional
    ? lowerer.coerceToExpected(
        { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        lowerer.withUndefinedArmOf(BOOL) ?? BOOL,
      )
    : nodeThrowExpr(1, "", `${ts.getTextOfNode(call.expression)} is not a function`, BOOL, loc);
  const resultType = optional ? (lowerer.withUndefinedArmOf(BOOL) ?? BOOL) : BOOL;
  return {
    kind: "seqExpr",
    stmts: prelude,
    result: {
      kind: "ternary",
      cond: terminal,
      then: lowerer.coerceToExpected(body, resultType),
      else_: absent,
      type: resultType,
      loc,
    },
    type: resultType,
    loc,
  };
}

/** A stdin setEncoding argument whose type is a literal spelling Node
 * knows (any letter case): its canonical name and the argument's
 * evaluation when that is observable (a helper can return the literal type
 * after a check or throw). Null for a run-time value, which normalizes at
 * the call instead. */
function stdinLiteralEncoding(
  lowerer: Lowerer,
  node: ts.Expression,
): { encoding: string; effect: IrExpr | null } | null {
  const type = lowerer.typeOf(node);
  const known = type.isStringLiteralType() ? knownBufEncoding(type.value) : undefined;
  if (known === undefined) return null;
  const evaluated = lowerer.lowerExpr(node);
  return { encoding: known, effect: isSafeToDiscard(evaluated) ? null : evaluated };
}

/** Run a folded setEncoding argument's side effects before the native call. */
function withEncodingEffect(
  spec: { encoding: string; effect: IrExpr | null } | null,
  call: IrExpr,
  loc: SrcLoc,
): IrExpr {
  if (spec === null || spec.effect === null) return call;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: spec.effect, loc: spec.effect.loc }],
    result: call,
    type: call.type,
    loc,
  };
}

/** An event-name argument folded from its literal type still evaluates: a
 * helper can return the literal type after an authorization check or throw,
 * so the call reads it before registering its listener. Null when evaluating
 * the expression is unobservable. */
function eventArgumentEffect(lowerer: Lowerer, node: ts.Expression): IrExpr | null {
  const value = lowerer.lowerExpr(node);
  return isSafeToDiscard(value) ? null : value;
}

/** `process.stdin.rawMode`: Node's 'raw' | 'io' | false, and undefined on a
 * pipe-backed stdin (the runtime answers -1 there). */
function stdinRawModeRead(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  const arms: IrType[] = [STRING, BOOL, UNDEFINED_T];
  arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
  return {
    kind: "libCall",
    fn: "process.stdinRawMode",
    args: [],
    type: { kind: "union", unionId: lowerer.unions.intern(arms) },
    loc,
  };
}

/** The member path Node names in a missing-method TypeError, printed from
 * the syntax so source trivia never reaches the message. */
function stdinMemberPath(node: ts.Expression): string | null {
  const inner = withoutParenthesesTypeWrappers(node);
  if (ts.isIdentifier(inner)) return inner.text;
  if (!ts.isPropertyAccessExpression(inner)) return null;
  const base = stdinMemberPath(inner.expression);
  return base === null ? null : `${base}.${inner.name.text}`;
}

/** process.stdin.setRawMode(mode) as the lib call its argument selects: a
 * boolean enters or leaves raw mode, and every string is the runtime's name
 * check on the value, which throws ERR_INVALID_ARG_VALUE for a string that
 * names no mode. Node's stdin is a Socket without setRawMode on a pipe, so
 * the call throws a TypeError naming the callee, while a terminal runs the
 * mode switch. A plain call evaluates the callee and then its arguments
 * before the callable test fails, so the argument is held first: its effects
 * run on a pipe too, and its own exception replaces the TypeError. */
function lowerStdinSetRawMode(
  lowerer: Lowerer,
  arg: ts.Expression | undefined,
  callee: string,
  loc: SrcLoc,
): IrExpr {
  const pre: IrStmt[] = [];
  const call = (fn: IrLibFn, args: IrExpr[]): IrExpr => ({
    kind: "libCall",
    fn,
    args,
    type: VOID,
    loc,
  });
  const hold = (value: IrExpr, name: string): IrExpr => {
    const held = lowerer.declareHiddenLocal(name, value.type);
    pre.push({ kind: "varDecl", localId: held.id, init: value, loc: value.loc });
    return varRef(held.id, value.type, value.loc);
  };
  let native: IrExpr;
  if (arg === undefined) {
    native = call("process.stdinSetRawMode", [boolLit(false, loc)]);
  } else {
    const type = lowerer.typeOf(arg);
    const boolean = (type.flags & (ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) !== 0;
    if (boolean) {
      native = call("process.stdinSetRawMode", [
        hold(lowerer.lowerExprExpecting(arg, BOOL), "%rawMode"),
      ]);
    } else if ((type.flags & ts.TypeFlags.StringLike) !== 0) {
      native = call("process.stdinSetRawModeNamed", [
        hold(lowerer.lowerExprExpecting(arg, STRING), "%rawMode"),
      ]);
    } else {
      native = call("process.stdinSetRawModeValue", [
        hold(lowerer.coerceToExpected(lowerer.lowerExpr(arg), DYN), "%rawMode"),
      ]);
    }
  }
  return {
    kind: "seqExpr",
    stmts: pre,
    result: {
      kind: "ternary",
      cond: { kind: "libCall", fn: "process.isTTY", args: [numLit(0, loc)], type: BOOL, loc },
      then: {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: native, loc }],
        result: boolLit(true, loc),
        type: BOOL,
        loc,
      },
      else_: nodeThrowExpr(1, "", `${callee} is not a function`, BOOL, loc),
      type: BOOL,
      loc,
    },
    type: BOOL,
    loc,
  };
}

/** Run an event-name argument's side effects before a registration whose
 * event was folded from the argument's type. */
function withEventEffect(effect: IrExpr | null, call: IrExpr, loc: SrcLoc): IrExpr {
  if (effect === null) return call;
  return {
    kind: "seqExpr",
    stmts: [{ kind: "exprStmt", expr: effect, loc: effect.loc }],
    result: call,
    type: call.type,
    loc,
  };
}

/** `out.on("resize", cb)` / `out.once("resize", cb)` on a process stream
 * value: a compiled zero-argument listener joins the stream's resize list
 * (Node registers it on the tty.WriteStream and fires it on SIGWINCH). A
 * write-position call or a listener with parameters keeps the dynamic
 * stream-object path. */
function lowerStaticResizeRegistration(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver?: IrExpr,
): IrExpr | null {
  const name = access.name.text;
  if (name !== "on" && name !== "once") return null;
  const args = call.arguments.nodes;
  if (args.length !== 2 || args.some(ts.isSpreadElement)) return null;
  if (!resultIsDiscarded(call)) return null;
  const event = lowerer.typeOf(args[0]!);
  if (!event.isStringLiteralType() || event.value !== "resize") return null;
  const eventEffect = eventArgumentEffect(lowerer, args[0]!);
  // stdin's value is not a WriteStream; a resize listener there is no
  // lowered surface.
  if (isStdinStreamValue(lowerer, access.expression)) return null;
  const cb = lowerer.lowerExpr(args[1]!);
  if (cb.type.kind !== "func" || cb.type.params.length !== 0) return null;
  const listener = voidThunkValue(lowerer, cb, locOf(args[1]!));
  if (listener === null) return null;
  const stream = receiver ?? lowerer.lowerExpr(access.expression);
  if (stream.type.kind !== "procStream") return null;
  if (eventEffect === null) {
    return {
      kind: "libCall",
      fn: "stdio.onResize",
      args: [stream, listener, boolLit(name === "once", locOf(call))],
      type: VOID,
      loc: locOf(call),
    };
  }
  // Node evaluates the receiver, then the event argument, then the listener.
  // The event's value is folded from its type, so it is held only for its
  // effects; the receiver is held so those effects still follow it.
  const slot = lowerer.declareHiddenLocal("%resizeStream", stream.type);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: slot.id, init: stream, loc: stream.loc },
      { kind: "exprStmt", expr: eventEffect, loc: eventEffect.loc },
    ],
    result: {
      kind: "libCall",
      fn: "stdio.onResize",
      args: [
        { kind: "varRef", localId: slot.id, type: stream.type, loc: stream.loc },
        listener,
        boolLit(name === "once", locOf(call)),
      ],
      type: VOID,
      loc: locOf(call),
    },
    type: VOID,
    loc: locOf(call),
  };
}

/** `out.getColorDepth([env])` / `out.hasColors([...])` on a process stream
 * value: the runtime's color rules over the environment argument, guarded
 * by the terminal test Node's tty.WriteStream performs by having the method
 * at all. A pipe or file has neither method: an optional call answers
 * undefined without evaluating its arguments, while a plain call evaluates
 * its arguments in order and then throws the is-not-a-function TypeError,
 * as Node does. */
function lowerStaticColorMethod(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  name: string,
  loc: SrcLoc,
): IrExpr | null {
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement)) return null;
  if (args.length > (name === "getColorDepth" ? 1 : 2)) return null;
  const stream = lowerer.lowerExpr(access.expression);
  if (stream.type.kind !== "procStream") return null;
  refuseAssertedTerminalAnswer(lowerer, call, access, name);
  const optional = call.questionDotToken !== undefined;
  const base: IrType = name === "getColorDepth" ? F64 : BOOL;
  const resultType = optional ? lowerer.withUndefinedArmOf(base) : base;
  if (resultType === null) return null;
  const held = lowerer.declareHiddenLocal("%colorStream", stream.type);
  const receiver = varRef(held.id, stream.type, loc);
  // Node evaluates a plain call's arguments before the callable test fails;
  // an optional call skips them when the method is absent.
  const outerStmts: IrStmt[] = [{ kind: "varDecl", localId: held.id, init: stream, loc }];
  const thenStmts: IrStmt[] = [];
  const argStmts = optional ? thenStmts : outerStmts;
  const hold = (label: string, node: ts.Expression): IrExpr => {
    const value = lowerer.lowerExprExpecting(node, DYN);
    const slot = lowerer.declareHiddenLocal(label, DYN);
    argStmts.push({ kind: "varDecl", localId: slot.id, init: value, loc: locOf(node) });
    return varRef(slot.id, DYN, loc);
  };
  let body: IrExpr;
  if (name === "getColorDepth") {
    const env = args[0] === undefined ? dynUndefinedExpr(loc) : hold("%colorEnv", args[0]);
    body = { kind: "libCall", fn: "stdio.colorDepth", args: [env], type: F64, loc };
  } else {
    const first = args[0] === undefined ? dynUndefinedExpr(loc) : hold("%colorFirst", args[0]);
    const second = args[1] === undefined ? dynUndefinedExpr(loc) : hold("%colorSecond", args[1]);
    body = {
      kind: "libCall",
      fn: "stdio.hasColors",
      args: [first, second, numLit(args.length, loc)],
      type: BOOL,
      loc,
    };
  }
  if (thenStmts.length > 0)
    body = { kind: "seqExpr", stmts: thenStmts, result: body, type: body.type, loc };
  const absent: IrExpr = optional
    ? lowerer.coerceToExpected(
        { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        resultType,
      )
    : nodeThrowExpr(1, "", `${ts.getTextOfNode(call.expression)} is not a function`, base, loc);
  return {
    kind: "seqExpr",
    stmts: outerStmts,
    result: {
      kind: "ternary",
      cond: { kind: "libCall", fn: "process.isTTYOf", args: [receiver], type: BOOL, loc },
      then: lowerer.coerceToExpected(body, resultType),
      else_: absent,
      type: resultType,
      loc,
    },
    type: resultType,
    loc,
  };
}

/** Evaluate a stdin-typed receiver expression before the native stdin call.
 * Node evaluates the receiver (and so runs an authorizing helper's throw or a
 * getter) even though the runtime operation addresses fd 0. Only a plain
 * process.stdin member read is side-effect free and skipped. */
function lowerStdinValueCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const statements: IrStmt[] = [];
  let receiver: IrExpr | null = null;
  if (processStreamMemberOf(lowerer, access.expression) !== "stdin") {
    const value = lowerer.lowerExpr(access.expression);
    const loc = locOf(access.expression);
    const slot = lowerer.declareHiddenLocal("%stdinReceiver", value.type);
    statements.push({ kind: "varDecl", localId: slot.id, init: value, loc });
    receiver = varRef(slot.id, value.type, loc);
  }
  const lowered = lowerStdinValueCallBody(lowerer, call, access, receiver);
  if (lowered === null || statements.length === 0) return lowered;
  return {
    kind: "seqExpr",
    stmts: statements,
    result: lowered,
    type: lowered.type,
    loc: locOf(call),
  };
}

/** Method calls on a std IN stream VALUE (an alias or parameter of
 * process.stdin). The runtime's stdin surface takes no receiver: there is
 * one stdin, so the lowering dispatches to the same lib calls the spelled
 * `process.stdin.m(...)` uses. Null for a member this does not cover. */
function lowerStdinValueCallBody(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  receiver: IrExpr | null,
): IrExpr | null {
  const name = access.name.text;
  const loc = locOf(call);
  const args = call.arguments.nodes;
  const statementPosition = (): boolean => {
    if (ts.isExpressionStatement(call.parent) || ts.isArrowFunction(call.parent)) return true;
    lowerer.unsupported(
      "SC1090",
      call,
      `using the result of stdin.${name}(...) (the ReadStream chain — call it as its own statement)`,
    );
    return false;
  };
  if (name === "setEncoding") {
    if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
    const folded =
      args[0] === undefined
        ? { encoding: "utf8", effect: null }
        : stdinLiteralEncoding(lowerer, args[0]);
    // A literal spelling keeps its compile-time name and evaluation order;
    // any other value normalizes at the call (Node's StringDecoder read).
    const encoding =
      folded !== null ? strLit(folded.encoding, loc) : lowerEncodingArgument(lowerer, args[0]!);
    if (!resultIsDiscarded(call)) {
      // Node answers `this`; a used result keeps the dynamic invocation,
      // exactly as the spelled process.stdin.setEncoding does.
      return withEncodingEffect(
        folded,
        {
          kind: "dynInvoke",
          recv: lowerer.coerceToExpected(receiver ?? lowerer.lowerExpr(access.expression), DYN),
          method: "setEncoding",
          calleeName: ts.getTextOfNode(call.expression),
          args: [lowerer.coerceToExpected(encoding, DYN)],
          type: DYN,
          loc,
        },
        loc,
      );
    }
    return withEncodingEffect(
      folded,
      { kind: "libCall", fn: "stdin.setEncoding", args: [encoding], type: VOID, loc },
      loc,
    );
  }
  if (name === "setRawMode") {
    if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
    if (!statementPosition()) return null;
    return lowerStdinSetRawMode(lowerer, args[0], stdinMemberPath(access) ?? "setRawMode", loc);
  }
  if (name === "pause" || name === "resume" || name === "ref" || name === "unref") {
    if (args.length !== 0) return null;
    if (!statementPosition()) return null;
    return {
      kind: "libCall",
      fn:
        name === "pause"
          ? "stdin.pause"
          : name === "resume"
            ? "stdin.resume"
            : name === "ref"
              ? "stdin.ref"
              : "stdin.unref",
      args: [],
      type: VOID,
      loc,
    };
  }
  if (name === "isPaused") {
    if (args.length !== 0) return null;
    return { kind: "libCall", fn: "stdin.isPaused", args: [], type: BOOL, loc };
  }
  if (name === "destroy") {
    if (args.length !== 0) return null;
    return { kind: "libCall", fn: "process.stdinDestroy", args: [], type: VOID, loc };
  }
  if (name === "read") {
    if (args.length > 1 || args.some(ts.isSpreadElement)) return null;
    const sizeNode = args[0];
    const all =
      sizeNode === undefined || (lowerer.typeOf(sizeNode).flags & ts.TypeFlags.Undefined) !== 0;
    const size: IrExpr = !all
      ? lowerer.lowerExprExpecting(sizeNode!, F64)
      : sizeNode === undefined
        ? numLit(0, loc)
        : {
            kind: "seqExpr",
            stmts: [{ kind: "exprStmt", expr: lowerer.lowerExpr(sizeNode), loc }],
            result: numLit(0, loc),
            type: F64,
            loc,
          };
    const arms: IrType[] = [BYTES_U8, { kind: "nullT" }];
    arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
    const type: IrType = { kind: "union", unionId: lowerer.unions.intern(arms) };
    return lowerer.maybeNarrow(
      { kind: "libCall", fn: "stdin.read", args: [boolLit(all, loc), size], type, loc },
      call,
    );
  }
  if (
    (name === "off" || name === "removeListener" || name === "addListener") &&
    args.length === 2 &&
    !args.some(ts.isSpreadElement)
  ) {
    // Removal matches the runtime's adapter target (an async listener is
    // registered through a void thunk), so it keeps the stream object's
    // own method rather than the static registration list.
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    if (
      event !== "data" &&
      event !== "end" &&
      event !== "error" &&
      event !== "readable" &&
      event !== "keypress"
    )
      return null;
    return {
      kind: "dynInvoke",
      recv: lowerer.coerceToExpected(receiver ?? lowerer.lowerExpr(access.expression), DYN),
      method: name === "removeListener" ? "removeListener" : name === "addListener" ? "on" : "off",
      calleeName: ts.getTextOfNode(call.expression),
      args: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
      type: DYN,
      loc,
    };
  }
  if ((name === "on" || name === "once") && args.length === 2 && !args.some(ts.isSpreadElement)) {
    const once = name === "once";
    const evT = lowerer.typeOf(args[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    if (
      event !== "data" &&
      event !== "end" &&
      event !== "error" &&
      event !== "readable" &&
      event !== "keypress"
    )
      return null;
    const eventEffect = eventArgumentEffect(lowerer, args[0]!);
    if (!resultIsDiscarded(call)) {
      lowerer.unsupported(
        "SC1090",
        call,
        "chaining stdin listener registration (the result is void here — register each listener as its own statement)",
      );
      return null;
    }
    const onceArg: IrExpr = { kind: "boolLit", value: once, type: BOOL, loc };
    if (event === "keypress") {
      return withEventEffect(
        eventEffect,
        {
          kind: "libCall",
          fn: "stdin.onKeypress",
          args: [stdinKeypressListener(lowerer, args[1]!), onceArg],
          type: VOID,
          loc,
        },
        loc,
      );
    }
    const dataChunk = event === "data" ? untypedStdinDataChunk(lowerer, args[1]!) : null;
    const cb =
      dataChunk !== null
        ? lowerStdinDataListener(lowerer, args[1]!, dataChunk)
        : lowerer.lowerExpr(args[1]!);
    if (cb.type.kind !== "func" || cb.type.params.length > 1) return null;
    const listener = voidThunkValue(lowerer, cb, loc);
    if (listener === null) return null;
    const param = cb.type.params[0];
    if (event === "data") {
      if (
        param !== undefined &&
        !(param.kind === "bytes" && param.elem === "u8") &&
        param.kind !== "string" &&
        param.kind !== "dyn"
      )
        return null;
      return withEventEffect(
        eventEffect,
        {
          kind: "libCall",
          fn: param?.kind === "dyn" ? "stdin.onDataDyn" : "stdin.onData",
          args: [listener, onceArg],
          type: VOID,
          loc,
        },
        loc,
      );
    }
    if (event === "end" || event === "readable") {
      if (param !== undefined) return null;
      return withEventEffect(
        eventEffect,
        {
          kind: "libCall",
          fn: event === "end" ? "stdin.onEnd" : "stdin.onReadable",
          args: [listener, onceArg],
          type: VOID,
          loc,
        },
        loc,
      );
    }
    if (param !== undefined && !(param.kind === "object" && param.className === "%Error"))
      return null;
    return withEventEffect(
      eventEffect,
      { kind: "libCall", fn: "stdin.onError", args: [listener, onceArg], type: VOID, loc },
      loc,
    );
  }
  return null;
}

export function lowerProcStreamMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (lowerer.chainBlocked(call, access)) return null;
  const declared = lowerer.mapTypeOf(lowerer.typeOf(access.expression));
  const stored =
    declared?.kind === "procStream" || !ts.isIdentifier(access.expression)
      ? undefined
      : (lowerer.peekLocal(access.expression)?.type ?? lowerer.globalOf(access.expression)?.type);
  // A binding that kept the descriptor of a stream under a record
  // annotation (`const sink: Sink = process.stdout`) still names that
  // stream: its `write` member is the stream's own method. A `const` alias
  // of a stream member (even one widened to `unknown`) names it too, but a
  // widened or record-typed binding does not hold the descriptor scalar:
  // its members keep the lowering their value type names (the dynamic call,
  // or the record's own function member), so only stdin's value calls are
  // answered from the model the alias still names.
  const streamAlias = processStreamMemberOf(lowerer, access.expression);
  const nativeReceiver = declared?.kind === "procStream" || stored?.kind === "procStream";
  const name = access.name.text;
  const stdinAlias =
    !nativeReceiver && streamAlias === "stdin" && !isJsSourceFile(ts.getSourceFileOfNode(call));
  if (!nativeReceiver && !stdinAlias) return null;
  if (nativeReceiver && !lowerer.isStdlibMember(access) && name !== "write") return null;
  if (stdinAlias) {
    const stdinCall = lowerStdinValueCall(lowerer, call, access);
    if (stdinCall !== null) return stdinCall;
    // A member the stdin lowering does not model keeps the ordinary dynamic
    // call, as the widened alias did before.
    return null;
  }
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    isStdinStreamValue(lowerer, access.expression)
  ) {
    const stdinCall = lowerStdinValueCall(lowerer, call, access);
    if (stdinCall !== null) return stdinCall;
  }
  const loc = locOf(call);
  if (isJsSourceFile(ts.getSourceFileOfNode(call))) {
    const receiver = lowerer.lowerExpr(access.expression);
    if (receiver.type.kind === "dyn") {
      // A JavaScript stdin 'data' listener reaches the runtime's standard
      // stream object, which boxes either chunk kind; its unannotated
      // parameter binds as that checked-dynamic value, as on a child
      // stream (the declarations say Buffer, Node passes the decoded
      // string once setEncoding ran).
      const args = call.arguments.nodes;
      const dataChunk =
        (name === "on" ||
          name === "once" ||
          name === "addListener" ||
          name === "prependListener" ||
          name === "prependOnceListener") &&
        args.length === 2 &&
        ts.isStringLiteralLike(args[0]!) &&
        args[0]!.text === "data" &&
        processStreamMemberOf(lowerer, access.expression) === "stdin"
          ? untypedStdinDataChunk(lowerer, args[1]!)
          : null;
      return {
        kind: "dynInvoke",
        recv: receiver,
        method: name,
        calleeName: ts.getTextOfNode(call.expression),
        args: args.map((arg, i) =>
          i === 1 && dataChunk !== null
            ? lowerer.coerceToExpected(lowerStdinDataListener(lowerer, arg, dataChunk), DYN)
            : lowerer.lowerExprExpecting(arg, DYN),
        ),
        type: DYN,
        loc,
      };
    }
  }
  const cursorKind = CURSOR_STREAM_METHODS.get(name);
  if (cursorKind !== undefined) {
    return lowerProcStreamCursorCall(lowerer, call, access, cursorKind, loc);
  }
  const terminalArity = TERMINAL_STREAM_METHODS.get(name);
  if (
    terminalArity !== undefined &&
    !(call.questionDotToken !== undefined && isJsSourceFile(ts.getSourceFileOfNode(call))) &&
    call.arguments.nodes.length <= terminalArity &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    noteTerminalColorRefusal(lowerer, call, name);
    if (name === "getColorDepth" || name === "hasColors") {
      const staticColor = lowerStaticColorMethod(lowerer, call, access, name, loc);
      if (staticColor !== null) return staticColor;
    }
    const invoke = (stream: IrExpr): IrExpr =>
      lowerer.coerceInto(
        call,
        {
          kind: "dynInvoke",
          recv: lowerer.coerceToExpected(stream, DYN),
          method: name,
          calleeName: ts.getTextOfNode(call.expression),
          args: call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
          type: DYN,
          loc,
        },
        lowerer.irTypeOf(call),
      );
    const stream = lowerer.lowerExpr(access.expression);
    // getWindowSize's pair keeps the plain call: an optional pair has no
    // compiled form yet.
    if (
      call.questionDotToken === undefined ||
      stream.type.kind !== "procStream" ||
      name === "getWindowSize"
    )
      return invoke(stream);
    // `out.getColorDepth?.(env)`: the stream has the method exactly when its
    // descriptor is a terminal, which is when it has `isTTY`. The stream is
    // evaluated once; on a pipe the call and its arguments never run and the
    // answer is undefined, whatever the declarations promise.
    refuseAssertedTerminalAnswer(lowerer, call, access, name);
    const held = lowerer.declareHiddenLocal("%terminalStream", stream.type);
    const read: IrExpr = { kind: "varRef", localId: held.id, type: stream.type, loc };
    const terminal = processStreamValueMember(lowerer, "isTTY", read, loc);
    const body = invoke(read);
    const type = lowerer.withUndefinedArmOf(body.type);
    if (terminal === null || type === null) return body;
    return {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: held.id, init: stream, loc }],
      result: {
        kind: "optChain",
        id: lowerer.closureName(loc, "", "chain"),
        receiver: terminal,
        body: lowerer.coerceToExpected(body, type),
        type,
        loc,
      },
      type,
      loc,
    };
  }
  const staticResize = lowerStaticResizeRegistration(lowerer, call, access);
  if (staticResize !== null) return staticResize;
  const viaObject = lowerProcStreamObjectCall(lowerer, call, access);
  if (viaObject !== null) return viaObject;
  if (name === "write" && call.arguments.nodes.length === 1) {
    const receiver = lowerer.lowerExpr(access.expression);
    const data = lowerer.lowerExpr(call.arguments.nodes[0]!);
    if (data.type.kind !== "string") {
      requestGeneralStreamSurface(lowerer, access.expression);
      lowerer.noLowering(
        `write of '${lowerer.fmt(data.type)}' data on a stream value`,
        call.arguments.nodes[0]!,
        "one string is the supported form here — narrow unions first",
      );
    }
    return { kind: "libCall", fn: "procStream.write", args: [receiver, data], type: BOOL, loc };
  }
  requestGeneralStreamSurface(lowerer, access.expression);
  lowerer.noLowering(
    `WritableStream.${name}`,
    call,
    isGeneralNodeStreamInterface(
      lowerer.checker.getNonNullableType(lowerer.typeOf(access.expression)),
      lowerer.typeCtx,
    )
      ? "write(data) with one string and getWindowSize() are the supported stream-value methods"
      : "write(data[, encoding][, callback]), listeners for 'resize', 'error' and 'close' (as literals), getWindowSize(), getColorDepth([env]) and hasColors([count][, env]) are the supported stream-value methods",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** The methods a process stream has only while its descriptor is a terminal
 * (Node's tty.WriteStream; a piped or redirected stream is a net.Socket or a
 * file stream and has none of them), with the most arguments each takes. The
 * runtime's stream object serves them with Node's own semantics: the window
 * size, and the color depth Node derives from an environment object. */
const TERMINAL_STREAM_METHODS: ReadonlyMap<string, number> = new Map([
  ["getWindowSize", 0],
  ["getColorDepth", 1],
  ["hasColors", 2],
]);

/** The kinds of environment argument the runtime's color rules refuse: Node
 * reads variables from any object, and only a plain object has a compiled
 * reading. */
/** The `TERM` values that name a member of Object.prototype in Node's table
 * of terminals (the table is a plain object and the lookup lowercases the
 * value): Node answers that member, which is no color depth. */
const PROTOTYPE_TERMS: ReadonlySet<string> = new Set(["constructor", "__proto__"]);

/** SC6015 for a `getColorDepth` or `hasColors` call whose environment
 * argument the build can see the runtime refuses when the call runs: an
 * environment that is no plain object, or a literal environment whose one
 * variable is a `TERM` naming a member of Object.prototype. An environment
 * the build cannot see (a parameter, the process's own variables) is not
 * named: the runtime's refusal names itself when such a call throws. */
function noteTerminalColorRefusal(lowerer: Lowerer, call: ts.CallExpression, name: string): void {
  if (name !== "getColorDepth" && name !== "hasColors") return;
  const args = call.arguments.nodes;
  // hasColors([count][, env]): a lone argument is the environment unless it
  // is a number.
  let env = name === "hasColors" && args.length === 2 ? args[1] : args[0];
  if (env === undefined) return;
  while (ts.isParenthesizedExpression(env)) env = env.expression;
  if (!ts.isObjectLiteralExpression(env) || env.properties.nodes.length !== 1) return;
  const only = env.properties.nodes[0]!;
  if (!ts.isPropertyAssignment(only) || !ts.isStringLiteralLike(only.initializer)) return;
  const key = only.name;
  if (!(ts.isIdentifier(key) || ts.isStringLiteralLike(key)) || key.text !== "TERM") return;
  if (!PROTOTYPE_TERMS.has(only.initializer.text.toLowerCase())) return;
  lowerer.noteDeferredRefusal(
    call,
    "SC2020: Native process stream getColorDepth for a TERM that names a member of Object.prototype has no lowering",
    "name a terminal Node knows (`xterm`, `linux`, `screen`); Node answers the member of Object.prototype for this value, which is no color depth",
  );
}

/** Refuses an assertion that the optional call of a process stream's color
 * method answered (`out.getColorDepth?.() as number`, `…!`). The stream has
 * the method only on a terminal, so on a pipe or a file the call answers
 * undefined: Node lets that undefined through the assertion, and a slot of
 * the asserted type cannot hold it. */
function refuseAssertedTerminalAnswer(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
  name: string,
): void {
  if (name !== "getColorDepth" && name !== "hasColors") return;
  let node: ts.Node = call;
  while (node.parent && ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const assertion = node.parent;
  if (!assertion) return;
  if (!ts.isNonNullExpression(assertion)) {
    if (!ts.isAsExpression(assertion) && !ts.isTypeAssertion(assertion)) return;
    const asserted = lowerer.mapTypeOf(lowerer.typeOf(assertion));
    // An assertion to a type that still holds undefined, or to an untyped
    // one, asserts nothing about the answer.
    if (
      !asserted ||
      asserted.kind === "dyn" ||
      asserted.kind === "void" ||
      asserted.kind === "undefinedT" ||
      (asserted.kind === "union" && lowerer.armTag(asserted.unionId, UNDEFINED_T) >= 0)
    )
      return;
  }
  lowerer.noLowering(
    `an asserted answer of WritableStream.${name}?.()`,
    assertion,
    "the stream has the method only on a terminal, and on a pipe or a file the optional call answers undefined: test the answer (`?? 1`, `=== undefined`) instead of asserting it",
    lowerer.checker.getSymbolAtLocation(access.name),
  );
}

/** Whether `node` reads one of those methods from a process stream: a member
 * the declarations require and a stream that is no terminal does not have,
 * so an optional call of it (`out.getColorDepth?.()`) is a real test. */
export function isTerminalStreamMethodRead(lowerer: Lowerer, node: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(node) || !TERMINAL_STREAM_METHODS.has(node.name.text))
    return false;
  // A JavaScript source reads the member from the stream object and tests
  // the value it gets.
  if (isJsSourceFile(ts.getSourceFileOfNode(node))) return false;
  return lowerer.mapTypeOf(lowerer.typeOf(node.expression))?.kind === "procStream";
}

/** The event names the runtime's process stream object takes listeners
 * for on stdout and stderr. */
const PROC_STREAM_EVENTS: ReadonlySet<string> = new Set(["resize", "error", "close"]);

/** The listener methods of the runtime's process stream object. */
const PROC_STREAM_LISTENER_METHODS: ReadonlySet<string> = new Set([
  "on",
  "once",
  "off",
  "addListener",
  "removeListener",
]);

/** Whether a written chunk is one the stream object's write takes: a
 * string, a byte view, or a union of the two. */
function isProcStreamChunk(lowerer: Lowerer, type: IrType): boolean {
  if (type.kind === "string") return true;
  if (type.kind === "bytes") return type.elem === "u8";
  if (type.kind !== "union") return false;
  const arms = lowerer.unions.get(type.unionId)?.arms ?? [];
  return arms.length > 0 && arms.every((arm) => isProcStreamChunk(lowerer, arm));
}

/** Calls on a process stream value that the runtime's stream object serves
 * with Node's own semantics: `on` / `once` / `off` / `addListener` /
 * `removeListener` for 'resize' and 'error', and `write` with a byte chunk,
 * an encoding or a completion callback. The call is made on the stream
 * object, as a JavaScript source's is; the one-string write keeps its
 * direct form. A receiver declared as one of the general stream interfaces
 * is left to the general representation (general-streams.ts). Null for any
 * other call. */
function lowerProcStreamObjectCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const name = access.name.text;
  const args = call.arguments.nodes;
  if (args.some(ts.isSpreadElement)) return null;
  const listener = PROC_STREAM_LISTENER_METHODS.has(name);
  // destroy() tears the stream down; the runtime's stream object fires the
  // 'close' listeners on the next tick and later writes still reach the
  // descriptor, as in Node 24.
  const destroy = name === "destroy";
  if (listener) {
    if (args.length !== 2) return null;
    const event = lowerer.typeOf(args[0]!);
    if (!event.isStringLiteralType() || !PROC_STREAM_EVENTS.has(event.value)) return null;
  } else if (destroy) {
    if (args.length !== 0) return null;
  } else if (name !== "write" || args.length < 1 || args.length > 3) {
    return null;
  }
  const declared = lowerer.checker.getNonNullableType(lowerer.typeOf(access.expression));
  if (isGeneralNodeStreamInterface(declared, lowerer.typeCtx)) return null;
  const loc = locOf(call);
  const stream = lowerer.lowerExpr(access.expression);
  if (stream.type.kind !== "procStream") return null;
  let lowered: IrExpr[];
  if (listener) {
    lowered = args.map((arg) => lowerer.lowerExprExpecting(arg, DYN));
  } else if (destroy) {
    lowered = [];
  } else {
    const chunk = lowerer.lowerExpr(args[0]!);
    // The one-string write is the direct descriptor write.
    if (args.length === 1 && chunk.type.kind === "string") {
      return { kind: "libCall", fn: "procStream.write", args: [stream, chunk], type: BOOL, loc };
    }
    if (!isProcStreamChunk(lowerer, chunk.type)) {
      lowerer.noLowering(
        `write of '${lowerer.fmt(chunk.type)}' data on a stream value`,
        args[0]!,
        "a string or a Uint8Array is the supported data here — narrow unions first",
      );
    }
    // A string | Uint8Array (or untyped) chunk with no encoding or
    // callback: the runtime's stream write validates the chunk and writes
    // it through the target descriptor's write slot, exactly as the direct
    // process.stdout.write union does.
    if (
      args.length === 1 &&
      (chunk.type.kind === "dyn" ||
        (chunk.type.kind === "bytes" && chunk.type.elem === "u8") ||
        (chunk.type.kind === "union" && lowerer.dynConvertible(chunk.type)))
    ) {
      const fd: IrExpr = {
        kind: "libCall",
        fn: "process.stdioFdOf",
        args: [{ kind: "dynFrom", value: stream, type: DYN, loc }],
        type: F64,
        loc,
      };
      return {
        kind: "libCall",
        fn: "process.stdioWriteDyn",
        args: [fd, lowerer.coerceToExpected(chunk, DYN)],
        type: BOOL,
        loc,
      };
    }
    lowered = [
      lowerer.coerceToExpected(chunk, DYN),
      ...args.slice(1).map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
    ];
  }
  const invoke = (recv: IrExpr): IrExpr => ({
    kind: "dynInvoke",
    recv: { kind: "dynFrom", value: recv, type: DYN, loc: recv.loc },
    method: name,
    calleeName: ts.getTextOfNode(call.expression),
    args: lowered,
    type: DYN,
    loc,
  });
  if (resultIsDiscarded(call)) return invoke(stream);
  // write answers Node's boolean.
  if (!listener && !destroy) return lowerer.coerceToExpected(invoke(stream), BOOL);
  // A listener method and destroy answer the stream they were called on.
  const kept = lowerer.declareHiddenLocal("%procStream", PROCSTREAM_T);
  const receiver = varRef(kept.id, PROCSTREAM_T, loc);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: kept.id, init: stream, loc },
      { kind: "exprStmt", expr: invoke(receiver), loc },
    ],
    result: receiver,
    type: PROCSTREAM_T,
    loc,
  };
}

/** Standard streams expose optional terminal properties: pipes have no
 * isTTY, columns, or rows, and only a TTY stdin has a raw-mode flag. The
 * declarations do not prove their presence. */
export function isOptionalProcessStreamProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): boolean {
  if (!OPTIONAL_PROCESS_STREAM_MEMBERS.includes(expr.name.text)) return false;
  let recv = expr.expression;
  while (ts.isParenthesizedExpression(recv) || ts.isAsExpression(recv) || ts.isTypeAssertion(recv))
    recv = recv.expression;
  if (ts.isPropertyAccessExpression(recv)) {
    const stream = lowerer.stdlibGlobalMember(recv, "process");
    if (
      stream === "stdout" ||
      stream === "stderr" ||
      (stream === "stdin" && (expr.name.text === "isTTY" || expr.name.text === "isRaw"))
    )
      return true;
  }
  return (
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "procStream" ||
    isTerminalStreamMember(lowerer, expr)
  );
}

/** Whether the member read is declared by the standard library's terminal
 * streams: tty.ReadStream and tty.WriteStream, which the types of
 * process.stdin, process.stdout and process.stderr extend, or the fallback
 * declaration of process.stdin (a type literal). A value of such a type
 * may be a pipe or a file at run time (`const input = process.stdin`, a
 * parameter typed `NodeJS.ReadStream`), where Node has no such property. */
export function isTerminalStreamMember(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): boolean {
  if (!OPTIONAL_PROCESS_STREAM_MEMBERS.includes(expr.name.text)) return false;
  return isTerminalStreamSymbol(lowerer, lowerer.checker.getSymbolAtLocation(expr.name));
}

function isTerminalStreamSymbol(lowerer: Lowerer, symbol: ts.Symbol | undefined): boolean {
  if (!symbol || symbol.declarations.length === 0 || !lowerer.isStdlibSymbol(symbol)) return false;
  return symbol.declarations.every((declaration) => {
    const owner = declaration.parent;
    if (owner === undefined) return false;
    if (ts.isTypeLiteralNode(owner)) return true;
    if (!ts.isClassDeclaration(owner) && !ts.isInterfaceDeclaration(owner)) return false;
    const name = owner.name?.text;
    return name === "ReadStream" || name === "WriteStream";
  });
}

/** The process.versions entries @types/node declares as plain strings
 * that the runtime's versions object (node and openssl only) lacks. */
const ABSENT_DECLARED_VERSIONS: ReadonlySet<string> = new Set([
  "http_parser",
  "v8",
  "ares",
  "uv",
  "zlib",
  "modules",
]);

/** A process.versions member read whose declaration promises a string the
 * runtime does not have. @types/node declares the entries above as plain
 * strings, so a checked string read would throw on the absent entry and
 * equality with undefined would fold to false. These reads keep the
 * undefined arm, like the optional stream properties. The shipped fallback
 * types declare other entries `string | undefined` and never reach this.
 * An element read with a computed key qualifies when the checker types it
 * as a plain string. */
export function isOptionalProcessVersionsRead(lowerer: Lowerer, node: ts.Node): boolean {
  let key: string | null;
  if (ts.isPropertyAccessExpression(node)) key = node.name.text;
  else if (ts.isElementAccessExpression(node))
    key = ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
  else return false;
  if (key !== null && !ABSENT_DECLARED_VERSIONS.has(key)) return false;
  if (!programMentionsVersions(lowerer)) return false;
  const symbol = lowerer.typeOf(node.expression).getSymbol();
  return (
    symbol !== undefined &&
    ts.symbolName(symbol) === "ProcessVersions" &&
    symbol.declarations.some(
      (d) => ts.isInterfaceDeclaration(d) && lowerer.isStdlibFile(d.getSourceFile()),
    ) &&
    lowerer.mapTypeOf(lowerer.typeOf(node))?.kind === "string"
  );
}

/** Whether any implementation source spells `versions`. Programs that
 * never do skip the per-read checker queries above entirely. */
function programMentionsVersions(lowerer: Lowerer): boolean {
  lowerer.mentionsProcessVersions ??= lowerer.program
    .getImplementationSourceFiles()
    .some((sf) => !sf.isDeclarationFile && ts.sourceTextIncludes(sf, "versions"));
  return lowerer.mentionsProcessVersions;
}

/** The members a process stream has only on a terminal (and `isRaw` only
 * on a terminal stdin): a pipe or a file has none of them. */
export const OPTIONAL_PROCESS_STREAM_MEMBERS: readonly string[] = [
  "isTTY",
  "columns",
  "rows",
  "isRaw",
];

/** Whether an object pattern's source is a process stream: a value of the
 * process-stream type (`process.stdout`, `process.stderr`, an alias, a
 * parameter), `process.stdin` itself, whose value is the stream object, or
 * a dynamic value of a terminal stream type (an alias of `process.stdin`). */
export function isProcessStreamPatternSource(
  lowerer: Lowerer,
  source: ts.Expression,
  sourceType: IrType | null,
): boolean {
  if (sourceType?.kind === "procStream") return true;
  const e = withoutParenthesesTypeWrappers(source);
  if (ts.isPropertyAccessExpression(e)) {
    const stream = lowerer.stdlibGlobalMember(e, "process");
    if (stream === "stdin" || stream === "stdout" || stream === "stderr") return true;
  }
  // A value of a terminal stream type that is dynamic (`const input =
  // process.stdin`): its terminal members are absent off a terminal too.
  const type = lowerer.checker.getNonNullableType(lowerer.typeOf(source));
  return isTerminalStreamSymbol(lowerer, lowerer.checker.getPropertyOfType(type, "isTTY"));
}

/** The members a process stream VALUE answers as data, wherever the value
 * came from (an alias, a parameter, a call result, a destructuring source).
 * One table for the member read `stream.columns` and the pattern
 * `const { columns } = stream`. */
export const PROCESS_STREAM_VALUE_MEMBERS: readonly string[] = [
  "isTTY",
  "columns",
  "rows",
  "fd",
  "isRaw",
  "rawMode",
  "readableLength",
  "writableLength",
  "writableHighWaterMark",
  "writableNeedDrain",
  "destroyed",
];

/** The members of a process output stream that do not depend on the stream:
 * the compiled binary's fd 1/2 writes are synchronous, so nothing is ever
 * queued (Node's writableLength is always 0 and the drain flag never set),
 * and the high-water mark is Node's default. Null for other members. */
function processStreamConstantMember(member: string, loc: SrcLoc): IrExpr | null {
  if (member === "writableNeedDrain") return { kind: "boolLit", value: false, type: BOOL, loc };
  if (member === "writableLength") return { kind: "numLit", value: 0, type: F64, loc };
  if (member === "writableHighWaterMark") return { kind: "numLit", value: 65536, type: F64, loc };
  return null;
}

/** A data member read off a process stream value: `receiver` is the value
 * (the stream's descriptor scalar, or the stream object it boxes to). The
 * stream-independent members answer their constants; the others are keyed
 * reads of the runtime's stream object, which answers the live values
 * (isatty, the terminal's geometry, the descriptor) and undefined where
 * Node has no such property (a pipe has no isTTY, columns or rows). Null
 * for a member outside PROCESS_STREAM_VALUE_MEMBERS. The receiver is read
 * for the keyed members only: a caller with an effectful receiver
 * evaluates it itself for the constants. */
export function processStreamValueMember(
  lowerer: Lowerer,
  member: string,
  receiver: IrExpr,
  loc: SrcLoc,
  stdin = false,
): IrExpr | null {
  if (!PROCESS_STREAM_VALUE_MEMBERS.includes(member)) return null;
  // A member answered without reading the descriptor still evaluates the
  // receiver: a helper or getter that returns the stdin value runs its side
  // effects (and throws) once, in order, as the property read would.
  const withEffect = (value: IrExpr): IrExpr => {
    if (isSafeToDiscard(receiver)) return value;
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: receiver, loc: receiver.loc }],
      result: value,
      type: value.type,
      loc,
    };
  };
  const constant = processStreamConstantMember(member, loc);
  if (constant !== null) return withEffect(constant);
  // The members a stream VALUE answers: the descriptor scalar names the
  // stream, and the runtime's probes read it directly — no property lookup
  // on a checked-dynamic object, so a typed function that reads them stays
  // in the static tier.
  if (member === "isTTY") {
    const type = lowerer.withUndefinedArm(BOOL);
    return {
      kind: "ternary",
      cond: { kind: "libCall", fn: "process.isTTYOf", args: [receiver], type: BOOL, loc },
      then: lowerer.coerceToExpected(boolLit(true, loc), type),
      else_: lowerer.coerceToExpected(
        { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type,
      ),
      type,
      loc,
    };
  }
  if (member === "columns" || member === "rows") {
    return {
      kind: "libCall",
      fn: member === "rows" ? "process.rowsOf" : "process.columnsOf",
      args: [receiver],
      type: lowerer.withUndefinedArm(F64),
      loc,
    };
  }
  if (member === "fd") {
    return {
      kind: "libCall",
      fn: "process.stdioFdOf",
      args: [{ kind: "dynFrom", value: receiver, type: DYN, loc }],
      type: F64,
      loc,
    };
  }
  if (stdin && member === "isRaw") {
    return withEffect({
      kind: "libCall",
      fn: "process.stdinIsRaw",
      args: [],
      type: lowerer.withUndefinedArm(BOOL),
      loc,
    });
  }
  if (stdin && member === "rawMode") return withEffect(stdinRawModeRead(lowerer, loc));
  if (stdin && member === "readableLength") {
    return withEffect({ kind: "libCall", fn: "stdin.readableLength", args: [], type: F64, loc });
  }
  // `destroyed` has no static accessor yet; a checked-dynamic read keeps
  // Node's value (the stdin socket flips it, stdout/stderr stay false).
  return lowerer.coerceToExpected(
    {
      kind: "dynKeyGet",
      value: lowerer.coerceToExpected(receiver, DYN),
      key: strLit(member, loc),
      type: DYN,
      loc,
    },
    member === "destroyed" ? BOOL : lowerer.withUndefinedArm(member === "isTTY" ? BOOL : F64),
  );
}

export function lowerProcessStreamProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (expr.questionDotToken && !lowerer.chainHandled.has(expr)) return null;
  const member = expr.name.text;
  const direct = ts.isPropertyAccessExpression(expr.expression)
    ? lowerer.stdlibGlobalMember(expr.expression, "process")
    : null;
  if (
    isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    (direct === "stdin" ||
      direct === "stdout" ||
      direct === "stderr" ||
      lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "procStream")
  ) {
    const value = lowerer.lowerExpr(expr.expression);
    if (value.type.kind === "dyn")
      return {
        kind: "dynKeyGet",
        value,
        key: strLit(member, locOf(expr.name)),
        type: DYN,
        loc: locOf(expr),
      };
  }
  // The write method as a VALUE in TypeScript (`const original =
  // process.stdout.write`, `process.stdout.write.bind(process.stdout)`):
  // the stream object's current write slot, a checked-dynamic function
  // (the native method until a program replaces it).
  if (member === "write" && (direct === "stdout" || direct === "stderr")) {
    const loc = locOf(expr);
    return {
      kind: "dynKeyGet",
      value: {
        kind: "libCall",
        fn: "process.stdioSlot",
        args: [numLit(direct === "stdout" ? 1 : 2, loc)],
        type: DYN,
        loc,
      },
      key: strLit("write", locOf(expr.name)),
      type: DYN,
      loc,
    };
  }
  // The same value through a first-class stream (`const original =
  // out.write` where `out: NodeJS.WriteStream` holds stdout or stderr): the
  // write slot of the stream object the value names.
  if (
    member === "write" &&
    direct === null &&
    !isJsSourceFile(ts.getSourceFileOfNode(expr)) &&
    lowerer.mapTypeOf(lowerer.typeOf(expr.expression))?.kind === "procStream"
  ) {
    const out = lowerer.lowerExpr(expr.expression);
    if (out.type.kind === "procStream") {
      return {
        kind: "dynKeyGet",
        value: lowerer.coerceToExpected(out, DYN),
        key: strLit("write", locOf(expr.name)),
        type: DYN,
        loc: locOf(expr),
      };
    }
  }
  // `if (process.stdin.setRawMode)`: Node's stdin has the method only
  // when it is a TTY. The runtime's stream object answers the same
  // presence (the method or undefined); calls keep their direct lowering.
  if (
    member === "setRawMode" &&
    (direct === "stdin" || isStdinStreamValue(lowerer, expr.expression))
  ) {
    const rawModeLoc = locOf(expr);
    const receiver = lowerer.lowerExpr(expr.expression);
    const read: IrExpr = {
      kind: "dynKeyGet",
      value: {
        kind: "libCall",
        fn: "process.stdioOf",
        args: [{ kind: "numLit", value: 0, type: PROCSTREAM_T, loc: rawModeLoc }],
        type: DYN,
        loc: rawModeLoc,
      },
      key: strLit(member, locOf(expr.name)),
      type: DYN,
      loc: rawModeLoc,
    };
    if (isSafeToDiscard(receiver)) return read;
    return {
      kind: "seqExpr",
      stmts: [{ kind: "exprStmt", expr: receiver, loc: receiver.loc }],
      result: read,
      type: DYN,
      loc: rawModeLoc,
    };
  }
  // process.stdin.readableLength: the bytes waiting in the read buffer
  // (Node's Readable#readableLength). Only stdin has the readable side;
  // its held input is the runtime's buffer.
  if (direct === "stdin" && member === "readableLength") {
    return { kind: "libCall", fn: "stdin.readableLength", args: [], type: F64, loc: locOf(expr) };
  }
  if (direct === "stdin" && member === "rawMode") return stdinRawModeRead(lowerer, locOf(expr));
  if (
    member !== "isTTY" &&
    member !== "columns" &&
    member !== "rows" &&
    member !== "writableLength" &&
    member !== "readableLength" &&
    member !== "fd" &&
    member !== "isRaw" &&
    member !== "rawMode" &&
    member !== "writableHighWaterMark" &&
    member !== "writableNeedDrain" &&
    member !== "destroyed"
  )
    return null;
  let recv: ts.Expression = expr.expression;
  while (ts.isParenthesizedExpression(recv) || ts.isAsExpression(recv) || ts.isTypeAssertion(recv))
    recv = recv.expression;
  // Browser-compatible packages commonly write
  // `(process.stdout || {}).isTTY`. Node's stream object is always
  // present and truthy, so the fallback cannot run; match the left
  // receiver exactly as the value-level always-truthy `||` lowering
  // does, preserving the native isatty/columns answer.
  if (ts.isBinaryExpression(recv) && recv.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    let left = recv.left;
    while (
      ts.isParenthesizedExpression(left) ||
      ts.isAsExpression(left) ||
      ts.isTypeAssertion(left)
    )
      left = left.expression;
    if (ts.isPropertyAccessExpression(left)) recv = left;
  }
  if (
    lowerer.mapTypeOf(lowerer.typeOf(recv))?.kind === "procStream" &&
    !(
      ts.isPropertyAccessExpression(recv) &&
      ["stdout", "stderr"].includes(lowerer.stdlibGlobalMember(recv, "process") ?? "")
    )
  ) {
    // A FIRST-CLASS ALIAS of the stream (`const out = process.stdout;
    // out.writableLength`): processStreamValueMember, the one reading of a
    // member off a stream VALUE.
    const constant = processStreamConstantMember(member, locOf(expr));
    if (constant !== null) {
      // The receiver still EVALUATES: a call or property read that hands
      // back the stream runs its own side effects — and throws where Node
      // throws — before the constant answers, exactly as the read of the
      // member would. A pure receiver (the alias above) folds away.
      const effect = lowerer.lowerExpr(expr.expression);
      if (isSafeToDiscard(effect)) return constant;
      return {
        kind: "seqExpr",
        stmts: [{ kind: "exprStmt", expr: effect, loc: locOf(expr.expression) }],
        result: constant,
        type: constant.type,
        loc: locOf(expr),
      };
    }
    return processStreamValueMember(
      lowerer,
      member,
      lowerer.lowerExpr(expr.expression),
      locOf(expr),
      isStdinStreamValue(lowerer, expr.expression),
    );
  }
  if (!ts.isPropertyAccessExpression(recv)) return null;
  const stream = lowerer.stdlibGlobalMember(recv, "process");
  if (stream !== "stdin" && stream !== "stdout" && stream !== "stderr") return null;
  const loc = locOf(expr);
  const fd: IrExpr = {
    kind: "numLit",
    value: stream === "stdin" ? 0 : stream === "stdout" ? 1 : 2,
    type: F64,
    loc,
  };
  // The compiled binary writes to fd 1/2 SYNCHRONOUSLY: when the call
  // returns, the bytes have reached the descriptor and nothing is queued
  // in the stream's buffer — Node's number, always 0 (`write()` answers
  // true for the same reason). Backpressure probes read 0 and stay
  // correct; the write itself never defers.
  if (member === "writableLength") return { kind: "numLit", value: 0, type: F64, loc };
  // Node's default high-water mark for the process streams, and the
  // drain flag a synchronous write never sets.
  if (member === "writableHighWaterMark") {
    if (stream === "stdin") return null;
    return { kind: "numLit", value: 65536, type: F64, loc };
  }
  if (member === "writableNeedDrain") {
    if (stream === "stdin") return null;
    return { kind: "boolLit", value: false, type: BOOL, loc };
  }
  if (member === "isTTY") {
    const type = lowerer.withUndefinedArm(BOOL);
    return {
      kind: "ternary",
      cond: { kind: "libCall", fn: "process.isTTY", args: [fd], type: BOOL, loc },
      then: lowerer.coerceToExpected(boolLit(true, loc), type),
      else_: lowerer.coerceToExpected(
        { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type,
      ),
      type,
      loc,
    };
  }
  if (member === "fd") {
    // The process streams are built over fd 0/1/2 (Node answers those on
    // a TTY, a pipe, and a redirected file alike).
    return {
      kind: "numLit",
      value: stream === "stdin" ? 0 : stream === "stdout" ? 1 : 2,
      type: F64,
      loc,
    };
  }
  // Node's special stdout/stderr streams answer destroyed=false, before and
  // after destroy() (the stdin socket keeps its own flag, which the value
  // path serves). Without this branch the read fell through to the terminal
  // geometry tail below and answered process.columns.
  if (member === "destroyed" && stream !== "stdin")
    return { kind: "boolLit", value: false, type: BOOL, loc };
  if (stream === "stdin") {
    if (member === "rawMode") return stdinRawModeRead(lowerer, loc);
    if (member !== "isRaw") return null;
    // Node answers the raw-mode flag of a TTY stdin and undefined on
    // anything else (a pipe-backed stdin); the runtime sentinel carries
    // both (scr_process_stdin_is_raw).
    return {
      kind: "libCall",
      fn: "process.stdinIsRaw",
      args: [],
      type: lowerer.withUndefinedArm(BOOL),
      loc,
    };
  }
  const want = lowerer.withUndefinedArm(F64);
  return {
    kind: "libCall",
    fn: member === "rows" ? "process.rows" : "process.columns",
    args: [fd],
    type: want,
    loc,
  };
}

/** `process.argv` / `process.platform` / `process.pid` property READS
 * lower to zero-arg libCalls (argv returns +1 on one interned array —
 * identity and mutation semantics match Node's stable process.argv).
 * `process.env` as a WHOLE value lowers to a fresh SNAPSHOT record —
 * `{ [k: string]: string | undefined }` built over environ by the
 * interned %env.snapshot helper: `{ ...process.env }`, Object.keys, and
 * spawn-env flows all snapshot at the read, exactly what Node's own
 * spread does (and nothing in a compiled program mutates environ between
 * a snapshot and its use except process.env writes, which precede the
 * read in source order). Method members referenced without a call are
 * rejected specifically. Null for non-process receivers (the chain keeps
 * trying other property lowerings). */
/** The value of a DATA member of the process global taken off by
 * destructuring (`const { env, argv } = process` in JavaScript, the
 * supports-color opening): the same values the spelled `process.env` /
 * `process.argv` reads produce, typed by the binding. Null for members
 * this does not cover (methods keep the destructuring fence). */
export function processDataMemberValue(
  lowerer: Lowerer,
  member: string,
  binding: ts.Node,
  loc: SrcLoc,
): IrExpr | null {
  switch (member) {
    case "env": {
      const mapped = lowerer.mapTypeOf(lowerer.typeOf(binding));
      if (mapped?.kind !== "record") return null;
      const helper = envSnapshotHelper(lowerer, mapped.shapeId, loc);
      return helper === null ? null : { kind: "call", callee: helper, args: [], type: mapped, loc };
    }
    case "argv":
      return { kind: "libCall", fn: "process.argv", args: [], type: arrayOf(STRING), loc };
    case "platform":
      return { kind: "libCall", fn: "process.platform", args: [], type: STRING, loc };
    case "arch":
      return { kind: "libCall", fn: "process.arch", args: [], type: STRING, loc };
    case "pid":
      return { kind: "libCall", fn: "process.pid", args: [], type: F64, loc };
    case "execPath":
      return { kind: "libCall", fn: "process.execPath", args: [], type: STRING, loc };
    case "execArgv":
      return { kind: "libCall", fn: "process.execArgv", args: [], type: arrayOf(STRING), loc };
    case "release":
      // One object, the one the spelled `process.release` reads.
      return { kind: "libCall", fn: "process.release", args: [], type: DYN, loc };
    case "allowedNodeEnvironmentFlags":
      return { kind: "libCall", fn: "process.allowedEnvFlags", args: [], type: setOf(STRING), loc };
    case "versions":
      return { kind: "libCall", fn: "process.versions", args: [], type: DYN, loc };
    case "features":
      return { kind: "libCall", fn: "process.features", args: [], type: DYN, loc };
    case "stdin":
    case "stdout":
    case "stderr":
      // The process module exports the global's stream objects, so a
      // binding taken off it reads the value the spelled property reads.
      return processStreamValue(
        lowerer,
        member,
        isJsSourceFile(ts.getSourceFileOfNode(binding)),
        loc,
      );
    default:
      return null;
  }
}

/** The literal members of an `Object.defineProperty(process.env, …)`
 * descriptor, or null when the call's descriptor is not a literal this build
 * can decide. `effects` are the member expressions Node evaluates in source
 * order before its trap runs. */
interface EnvDescriptorLiteral {
  value: ts.Expression | null;
  writable: boolean | null;
  enumerable: boolean | null;
  configurable: boolean | null;
  accessor: boolean;
  effects: ts.Expression[];
}

/** Node's EnvDefiner trap takes only a data descriptor that spells
 * writable, enumerable and configurable as true (the value is setenv'd
 * through ToString) and raises ERR_INVALID_OBJECT_DEFINE_PROPERTY for every
 * other shape (src/node_env_var.cc), so a literal descriptor decides the
 * whole call here. Null for receivers other than the environment. */
export function lowerProcessEnvDefineProperty(
  lowerer: Lowerer,
  call: ts.CallExpression,
  reflect = false,
): IrExpr | null {
  const [target, keyNode, descriptor] = call.arguments.nodes;
  if (target === undefined || keyNode === undefined || descriptor === undefined) return null;
  if (!isAmbientProcessEnv(lowerer, target)) return null;
  const loc = locOf(call);
  const mapped = lowerer.mapTypeOf(lowerer.typeOf(target));
  if (mapped?.kind !== "record") return null;
  const answer: IrType = reflect ? BOOL : mapped;
  const fields = envDescriptorLiteral(descriptor);
  if (fields === null)
    lowerer.unsupported(
      "SC1090",
      call,
      "Object.defineProperty on process.env with a descriptor built at run time (spell it at the call: { value, writable: true, enumerable: true, configurable: true })",
    );
  const thrown = (code: string, message: string): IrExpr => {
    const key = lowerer.declareHiddenLocal("%envDefineKey", DYN);
    const stmts: IrStmt[] = [
      {
        kind: "varDecl",
        localId: key.id,
        init: lowerer.lowerExprExpecting(keyNode, DYN),
        loc: locOf(keyNode),
      },
      ...fields.effects.map((node) => lowerer.lowerExprStatement(node)),
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.propertyKey",
          args: [varRef(key.id, DYN, locOf(keyNode))],
          type: DYN,
          loc: locOf(keyNode),
        },
        loc: locOf(keyNode),
      },
    ];
    return {
      kind: "seqExpr",
      stmts,
      result: nodeThrowExpr(1, code, message, answer, loc),
      type: answer,
      loc,
    };
  };
  if (fields.accessor && (fields.value !== null || fields.writable !== null))
    return thrown("", ENV_DESCRIPTOR_MIXED);
  if (fields.value === null)
    return thrown(
      "ERR_INVALID_OBJECT_DEFINE_PROPERTY",
      fields.accessor ? ENV_DESCRIPTOR_ACCESSOR : ENV_DESCRIPTOR_FLAGS,
    );
  if (fields.writable !== true || fields.enumerable !== true || fields.configurable !== true)
    return thrown("ERR_INVALID_OBJECT_DEFINE_PROPERTY", ENV_DESCRIPTOR_FLAGS);
  const helper = reflect ? null : envSnapshotHelper(lowerer, mapped.shapeId, loc);
  if (!reflect && helper === null) return null;
  const write: IrStmt = {
    kind: "exprStmt",
    expr: envDefineWrite(lowerer, keyNode, fields.value, call, call.arguments.nodes.slice(3)),
    loc,
  };
  const result: IrExpr =
    helper === null
      ? boolLit(true, loc)
      : { kind: "call", callee: helper, args: [], type: mapped, loc };
  return { kind: "seqExpr", stmts: [write], result, type: answer, loc };
}

const ENV_DESCRIPTOR_FLAGS =
  "'process.env' only accepts a configurable, writable, and enumerable data descriptor";
const ENV_DESCRIPTOR_ACCESSOR =
  "'process.env' does not accept an accessor(getter/setter) descriptor";
const ENV_DESCRIPTOR_MIXED =
  "Invalid property descriptor. Cannot both specify accessors and a value or writable attribute, #<Object>";

/** The environment write behind an accepted definition: Node's EnvSetter,
 * which ToStrings the key and then the value (a string key and value keep the
 * direct setenv). */
function envDefineWrite(
  lowerer: Lowerer,
  keyNode: ts.Expression,
  valueNode: ts.Expression,
  at: ts.Node,
  after: readonly ts.Expression[],
): IrExpr {
  const loc = locOf(keyNode);
  const bare = withoutParenthesesTypeWrappers(keyNode);
  const text = ts.isStringLiteralLike(bare) ? bare.text : null;
  if (text === null) refuseDefinedEnvKey(lowerer, keyNode, at);
  else refuseDefinedEnvWrite(lowerer, strLit(text, loc), at);
  const value = (dyn: boolean): IrExpr => {
    const lowered = dyn ? lowerer.lowerExprExpecting(valueNode, DYN) : lowerer.lowerExpr(valueNode);
    if (after.length === 0) return lowered;
    const saved = lowerer.declareHiddenLocal("%envDefineValue", lowered.type);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: saved.id, init: lowered, loc },
        ...after.map((node) => lowerer.lowerExprStatement(node)),
      ],
      result: varRef(saved.id, lowered.type, loc),
      type: lowered.type,
      loc,
    };
  };
  if (text === null)
    return {
      kind: "libCall",
      fn: "process.envSetKeyDyn",
      args: [lowerer.lowerExprExpecting(keyNode, DYN), value(true)],
      type: VOID,
      loc,
    };
  const key = strLit(text, loc);
  if (lowerer.mapTypeOf(lowerer.typeOf(valueNode))?.kind === "string")
    return { kind: "libCall", fn: "process.envSet", args: [key, value(false)], type: VOID, loc };
  return { kind: "libCall", fn: "process.envSetDyn", args: [key, value(true)], type: VOID, loc };
}

/** The members a descriptor literal spells, each name once. Null for any
 * other descriptor: a spread, a computed name, a name Node ignores, a
 * repeated name, or a flag that is not a boolean literal. */
function envDescriptorLiteral(node: ts.Expression): EnvDescriptorLiteral | null {
  const literal = withoutParenthesesTypeWrappers(node);
  if (!ts.isObjectLiteralExpression(literal)) return null;
  const fields: EnvDescriptorLiteral = {
    value: null,
    writable: null,
    enumerable: null,
    configurable: null,
    accessor: false,
    effects: [],
  };
  for (const member of literal.properties.nodes) {
    const name = member.name;
    if (name === undefined || ts.isComputedPropertyName(name)) return null;
    const text = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
    if (text === null) return null;
    if (text === "get" || text === "set") {
      if (ts.isMethodDeclaration(member) || ts.isPropertyAssignment(member)) {
        if (ts.isPropertyAssignment(member)) fields.effects.push(member.initializer);
        fields.accessor = true;
        continue;
      }
      return null;
    }
    const expression: ts.Expression | null = ts.isPropertyAssignment(member)
      ? member.initializer
      : ts.isShorthandPropertyAssignment(member) && ts.isIdentifier(member.name)
        ? member.name
        : null;
    if (expression === null) return null;
    if (text === "value") {
      if (fields.value !== null) return null;
      fields.value = expression;
      fields.effects.push(expression);
      continue;
    }
    if (text !== "writable" && text !== "enumerable" && text !== "configurable") return null;
    const literalKind = withoutParenthesesTypeWrappers(expression).kind;
    const flag =
      literalKind === ts.SyntaxKind.TrueKeyword
        ? true
        : literalKind === ts.SyntaxKind.FalseKeyword
          ? false
          : null;
    if (flag === null) return null;
    if (text === "writable") fields.writable = flag;
    else if (text === "enumerable") fields.enumerable = flag;
    else fields.configurable = flag;
  }
  return fields;
}

/** The function members of the process object that have a function value:
 * what `process.<member>` read as a value answers, and what the same member
 * of a stored process object answers (node-value-reads.ts), so the two are
 * one function. Null for the members that are call-only or have no
 * lowering. `held` is whether the member is built for a stored process
 * object, not spelled. */
export function processFunctionMemberValue(
  lowerer: Lowerer,
  member: string,
  loc: SrcLoc,
  held = false,
): IrExpr | null {
  if (member === "hrtime") {
    return { kind: "libCall", fn: "process.hrtimeValue", args: [], type: DYN, loc };
  }
  // A stored process.nextTick (`cond ? setImmediate : process.nextTick`):
  // the interned builtin function value, the same function the direct call
  // runs.
  if (member === "nextTick") return builtinFunctionValue("process.nextTick", loc);
  if (member === "getBuiltinModule") {
    // Keep the native loader's argument validation when the function is
    // stored. The declaration's string signature must not insert a checked
    // adapter before the loader gets to report Node's invalid-id error.
    return { kind: "dynFrom", value: lowerBuiltinLoaderValue(lowerer, loc, held), type: DYN, loc };
  }
  // process.cwd as a value: the process module's member (surfaces.ts).
  if (member === "cwd")
    return lowerer.lowerBuiltinCallableValue({ module: "process", member }, loc);
  // The POSIX credential readers as values (`process.getuid ? process.getuid()
  // : 501`): a function value that calls the same runtime reader through the
  // same native callable-value wrapper every module function value uses. Node
  // has no such member on Windows, so a Windows target reads undefined — and
  // WASI has no uid/gid process model either, so its readers are absent there
  // too (their runtime entry points throw the missing-member TypeError, and a
  // truthy value would make a feature-detected call throw instead of taking
  // the fallback).
  if (PROCESS_CREDENTIAL_FNS.has(member)) {
    if (lowerer.targetPlatform === "win32" || lowerer.targetPlatform === "wasi")
      return dynUndefinedExpr(loc);
    const fn = PROCESS_CREDENTIAL_FNS.get(member)!;
    return lowerer.lowerNativeCallableValue(
      {
        fn,
        params: [],
        result: member === "getgroups" ? arrayOf(F64) : F64,
        valueParams: [],
      },
      `process.${member}`,
      loc,
    );
  }
  return null;
}

/** The three streams Node exposes both as properties of the process global
 * and as members of the node:process module object (module.exports IS the
 * global process object, so `import { stdin } from "node:process"` binds
 * the same value `process.stdin` reads). */
export type ProcessStreamMember = "stdin" | "stdout" | "stderr";

function isProcessStreamMember(member: string | null): member is ProcessStreamMember {
  return member === "stdin" || member === "stdout" || member === "stderr";
}

/** The process stream an expression NAMES: `process.stdin` or the same
 * member through a node:process import binding (the named import, or its
 * destructured-require twin). Null for any other expression, including a
 * local that happens to share the name. */
export function processStreamMemberOf(
  lowerer: Lowerer,
  node: ts.Expression,
): ProcessStreamMember | null {
  const expr = withoutParenthesesTypeWrappers(node);
  if (ts.isPropertyAccessExpression(expr)) {
    const member = lowerer.stdlibGlobalMember(expr, "process");
    return isProcessStreamMember(member) ? member : null;
  }
  if (!ts.isIdentifier(expr)) return null;
  const binding = lowerer.builtinImportOf(expr);
  if (binding?.module === "process" && isProcessStreamMember(binding.member)) return binding.member;
  return aliasedStreamMember(lowerer, expr, 0);
}

/** The member a `const` binding holds a process stream value under, however
 * its annotation widens it (`const input: unknown = process.stdin` still
 * holds the stream descriptor at run time). Aliases chain; reassignable
 * bindings name no stream. */
function aliasedStreamMember(
  lowerer: Lowerer,
  ident: ts.Identifier,
  depth: number,
): ProcessStreamMember | null {
  if (depth > 8) return null;
  const symbol = lowerer.resolveValueSymbol(ident) ?? lowerer.checker.getSymbolAtLocation(ident);
  const declaration = symbol?.valueDeclaration;
  if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return null;
  if ((ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) === 0) return null;
  if (declaration.initializer === undefined) return null;
  const init = withoutParenthesesTypeWrappers(declaration.initializer);
  if (ts.isPropertyAccessExpression(init)) {
    const member = lowerer.stdlibGlobalMember(init, "process");
    return isProcessStreamMember(member) ? member : null;
  }
  return ts.isIdentifier(init) ? aliasedStreamMember(lowerer, init, depth + 1) : null;
}

/** Whether some `setEncoding` call in this program targets process.stdin
 * (spelled, imported, or through a const alias): Node's stdin then passes
 * strings to its 'data' listeners, so an unannotated chunk parameter holds
 * a Buffer (a chunk delivered before the call) or a string. Cached, since
 * every stdin data listener asks. */
export function stdinEncodingReachable(lowerer: Lowerer): boolean {
  if (lowerer.stdinEncodingReachable !== null) return lowerer.stdinEncodingReachable;
  let reachable = false;
  for (const file of lowerer.program.getImplementationSourceFiles()) {
    if (!ts.sourceTextIncludes(file, "setEncoding")) continue;
    ts.walkPreorder(file, (node) => {
      if (reachable) return "skip";
      if (!ts.isCallExpression(node)) return undefined;
      const callee = node.expression;
      const receiver =
        ts.isPropertyAccessExpression(callee) && callee.name.text === "setEncoding"
          ? callee.expression
          : ts.isElementAccessExpression(callee) &&
              ts.isStringLiteralLike(callee.argumentExpression) &&
              callee.argumentExpression.text === "setEncoding"
            ? callee.expression
            : null;
      if (receiver !== null && processStreamMemberOf(lowerer, receiver) === "stdin")
        reachable = true;
      return undefined;
    });
    if (reachable) break;
  }
  lowerer.stdinEncodingReachable = reachable;
  return reachable;
}

/** An inline 'data' listener whose chunk parameter has no annotation, for a
 * program whose stdin may have an encoding set: the declarations type the
 * chunk as Buffer (net.Socket's 'data' overload), while Node passes the
 * decoded string once setEncoding ran. Its parameter binds as a
 * checked-dynamic value (the child-stream listener's shape), so the body
 * observes whichever Node passes. Null for every other listener. */
function untypedStdinDataChunk(lowerer: Lowerer, listener: ts.Expression): ts.Identifier | null {
  if (!ts.isArrowFunction(listener) && !ts.isFunctionExpression(listener)) return null;
  const params = listener.parameters.nodes;
  if (params.length !== 1) return null;
  const chunk = params[0]!;
  if (chunk.type !== undefined || chunk.dotDotDotToken || !ts.isIdentifier(chunk.name)) return null;
  return stdinEncodingReachable(lowerer) ? chunk.name : null;
}

/** Lowers an inline stdin 'data' listener whose unannotated chunk must hold
 * either kind Node passes. */
function lowerStdinDataListener(
  lowerer: Lowerer,
  listener: ts.Expression,
  chunk: ts.Identifier,
): IrExpr {
  const symbol = lowerer.checker.getSymbolAtLocation(chunk);
  return symbol ? lowerWithCheckedParams(lowerer, listener, [symbol]) : lowerer.lowerExpr(listener);
}

/** Methods every process stream value answers in the runtime's stream model,
 * so `'name' in value` and `typeof value.name` answer without reading the
 * stream. Conditional members (`setRawMode`, `getWindowSize`, the color
 * methods) are absent here. */
const STDIN_ALWAYS_METHODS: ReadonlySet<string> = new Set([
  "on",
  "once",
  "removeListener",
  "addListener",
  "off",
  "pause",
  "resume",
  "isPaused",
  "read",
  "setEncoding",
  "destroy",
  "ref",
  "unref",
]);
const OUTPUT_ALWAYS_METHODS: ReadonlySet<string> = new Set([
  "on",
  "once",
  "removeListener",
  "addListener",
  "off",
  "write",
  "setEncoding",
  "destroy",
]);

/** Whether the runtime stream model always answers `name` as a method on
 * the named process stream. */
export function processStreamHasMethod(member: ProcessStreamMember, name: string): boolean {
  return (member === "stdin" ? STDIN_ALWAYS_METHODS : OUTPUT_ALWAYS_METHODS).has(name);
}

/** The VALUE of a process stream. A TypeScript source reads the
 * descriptor scalar (`process.stdout` into a `NodeJS.WritableStream`
 * slot); stdin is the checked-dynamic handle the runtime boxes either
 * way, and a JavaScript source reads the runtime stream object for all
 * three, so member and identity probes answer what Node's object does. */
function processStreamValue(
  lowerer: Lowerer,
  member: ProcessStreamMember,
  js: boolean,
  loc: SrcLoc,
): IrExpr {
  if (js) {
    const fd = member === "stdin" ? 0 : member === "stdout" ? 1 : 2;
    return { kind: "libCall", fn: "process.stdio", args: [numLit(fd, loc)], type: DYN, loc };
  }
  // The TypeScript value is the fd scalar, stdin's included (0). The
  // member and method lowerings know which stream a value names from the
  // descriptor it carries.
  const fd = member === "stdin" ? 0 : member === "stdout" ? 1 : 2;
  return { kind: "numLit", value: fd, type: PROCSTREAM_T, loc };
}

export function lowerProcessProperty(
  lowerer: Lowerer,
  expr: ts.PropertyAccessExpression,
): IrExpr | null {
  if (
    !expr.questionDotToken &&
    expr.name.text === "bigint" &&
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "process") === "hrtime"
  ) {
    const loc = locOf(expr);
    return {
      kind: "dynKeyGet",
      value: { kind: "libCall", fn: "process.hrtimeValue", args: [], type: DYN, loc },
      key: { kind: "strLit", value: "bigint", type: STRING, loc },
      type: DYN,
      loc,
    };
  }
  // node and openssl name the compatibility target, not linked engines.
  // Read the stable object so descriptor edits through aliases stay visible.
  if (
    (expr.name.text === "node" || expr.name.text === "openssl") &&
    !expr.questionDotToken &&
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "process") === "versions"
  ) {
    // versions.openssl answers the compat target's string for the same
    // reason versions.node does: Boolean(versions.openssl) is Node's own
    // "is crypto available" probe, and the crypto module exists here
    // (unsupported members fence per site). SEMANTICS.md documents that
    // the string names the compat target, not a linked library.
    const loc = locOf(expr);
    return lowerer.coerceToExpected(
      {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        value: { kind: "libCall", fn: "process.versions", args: [], type: DYN, loc },
        type: DYN,
        loc,
      },
      STRING,
    );
  }
  // Other components begin absent. Consult the same object even for the
  // capability probes: users can define or delete their own entries.
  if (
    ts.isPropertyAccessExpression(expr.expression) &&
    lowerer.stdlibGlobalMember(expr.expression, "process") === "versions"
  ) {
    const loc = locOf(expr);
    return {
      kind: "dynKeyGet",
      key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
      value: { kind: "libCall", fn: "process.versions", args: [], type: DYN, loc },
      type: DYN,
      loc,
    };
  }
  // The capability-probe members that honestly DON'T EXIST in a
  // compiled binary — each reads undefined (their declared types carry
  // the undefined arm), so feature probes take their documented
  // fallbacks: no gyp build config (process.config.variables.* — no QUIC
  // — and process.config.target_defaults; v8_enable_i18n_support is the
  // exception below, answered from the binary's linked ICU).
  if (!expr.questionDotToken && ts.isPropertyAccessExpression(expr.expression)) {
    const container = lowerer.stdlibGlobalMember(expr.expression, "process");
    if (
      container === "config" &&
      (expr.name.text === "variables" || expr.name.text === "target_defaults")
    ) {
      // The build description object Node exposes: its frozen `variables`
      // and `target_defaults` members.
      return {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc: locOf(expr) },
        value: {
          kind: "libCall",
          fn: "process.configValue",
          args: [],
          type: DYN,
          loc: locOf(expr),
        },
        type: DYN,
        loc: locOf(expr),
      };
    }
    // process.config.variables.<name> — the full chain.
    if (
      ts.isPropertyAccessExpression(expr.expression.expression) &&
      expr.expression.name.text === "variables" &&
      lowerer.stdlibGlobalMember(expr.expression.expression, "process") === "config"
    ) {
      // The one variable a compiled binary can answer truthfully:
      // v8_enable_i18n_support. Node bundles ICU and answers the number 1;
      // this read selects the `icu` runtime feature (scr_intl.c), so a
      // binary that reports ICU is a binary that carries it.
      if (expr.name.text === "v8_enable_i18n_support") {
        return { kind: "libCall", fn: "icu.i18nSupport", args: [], type: F64, loc: locOf(expr) };
      }
      const loc = locOf(expr);
      const variables: IrExpr = {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: "variables", type: STRING, loc },
        value: { kind: "libCall", fn: "process.configValue", args: [], type: DYN, loc },
        type: DYN,
        loc,
      };
      return {
        kind: "dynKeyGet",
        key: { kind: "strLit", value: expr.name.text, type: STRING, loc },
        value: variables,
        type: DYN,
        loc,
      };
    }
  }
  const member = lowerer.stdlibGlobalMember(expr, "process");
  if (member === null) return null;
  const loc = locOf(expr);
  // `if (process.send)`: Node defines process.send and process.disconnect
  // only when the process has an IPC channel. A read whose value only
  // feeds a truthiness test answers that presence; other value uses keep
  // the member fence.
  if (
    (member === "send" || member === "disconnect") &&
    !expr.questionDotToken &&
    isTruthinessOnlyRead(lowerer, expr)
  ) {
    return processHasIpc(lowerer, loc);
  }
  if (member === "versions") {
    return { kind: "libCall", fn: "process.versions", args: [], type: DYN, loc };
  }
  if (member === "config") {
    return { kind: "libCall", fn: "process.configValue", args: [], type: DYN, loc };
  }
  // process.exitCode: undefined until something assigns it, then the
  // assigned code. A read the checker narrowed to number follows an
  // assignment, so the code is set.
  if (member === "exitCode" && !expr.questionDotToken) {
    const current: IrExpr = {
      kind: "libCall",
      fn: "process.currentExitCode",
      args: [],
      type: F64,
      loc,
    };
    if (lowerer.mapTypeOf(lowerer.typeOf(expr))?.kind === "f64") return current;
    const type: IrType = { kind: "union", unionId: lowerer.unions.intern([F64, UNDEFINED_T]) };
    return {
      kind: "ternary",
      cond: { kind: "libCall", fn: "process.hasExitCode", args: [], type: BOOL, loc },
      then: lowerer.coerceToExpected(current, type),
      else_: lowerer.coerceToExpected(
        { kind: "unitLit", unit: "undefined", type: UNDEFINED_T, loc },
        type,
      ),
      type,
      loc,
    };
  }
  // process.features as a value (`"sea" in process.features`, Object.keys,
  // a stored alias): one stable object holding the flags the member reads
  // above answer, in Node's key order.
  if (member === "features") {
    return { kind: "libCall", fn: "process.features", args: [], type: DYN, loc };
  }
  // process.noDeprecation / process.throwDeprecation /
  // process.traceDeprecation / process.traceProcessWarnings: the values the
  // program assigned (undefined before that — no Node flags reach a
  // compiled binary). The trace flags are plain writable properties in Node
  // too: they are absent until assigned, and the warning report reads them
  // on every warning.
  if (
    member === "noDeprecation" ||
    member === "throwDeprecation" ||
    member === "traceDeprecation" ||
    member === "traceProcessWarnings"
  ) {
    const slot =
      member === "noDeprecation"
        ? 0
        : member === "throwDeprecation"
          ? 1
          : member === "traceDeprecation"
            ? 2
            : 3;
    return {
      kind: "libCall",
      fn: "process.deprecationFlag",
      args: [numLit(slot, loc)],
      type: DYN,
      loc,
    };
  }
  // process.permission: Node defines the Permission object only when it
  // runs with --permission. A compiled binary has no such mode, so the
  // member is undefined exactly as it is in Node without the flag; a
  // member read on it (`process.permission.has(...)`) throws Node's
  // TypeError for reading a property of undefined.
  if (member === "permission") {
    return dynUndefinedExpr(loc);
  }
  // process.finalization: one stable object holding register,
  // registerBeforeExit and unregister (scr_process_finalization, the
  // events unit). Its members are ordinary function properties, so a
  // stored method, a destructured one and a direct call all reach the
  // same runtime thunk.
  if (member === "finalization") {
    return { kind: "libCall", fn: "process.finalization", args: [], type: DYN, loc };
  }
  if (member === "version") {
    // Node's own version string for the compatibility target, the same
    // release process.versions.node names (the runtime's
    // SCR_NODE_COMPAT_VERSION) with Node's leading "v".
    return strLit(`v${NODE_COMPAT_VERSION}`, loc);
  }
  {
    const value = processFunctionMemberValue(lowerer, member, loc);
    if (value !== null) return value;
  }
  if (member === "argv") {
    return { kind: "libCall", fn: "process.argv", args: [], type: arrayOf(STRING), loc };
  }
  if (member === "connected") {
    // The channel's state, false without a channel. A JavaScript source
    // reads undefined there, as Node does (node-value-reads.ts
    // untypedNodeMemberRead); a TypeScript read is typed boolean by its
    // declaration.
    return { kind: "libCall", fn: "process.connected", args: [], type: BOOL, loc };
  }
  if (member === "channel") {
    // The IPC channel object: undefined in a process that never had one,
    // null once it is gone, else the channel. The runtime answers one
    // dynamic value (its ref/unref are read as members at run time), so
    // the read is DYN however the declaration spells the type.
    return { kind: "libCall", fn: "process.channel", args: [], type: DYN, loc };
  }
  // process.execArgv: the Node runtime flags kept out of process.argv (in
  // node:test programs, the leading --test-update-snapshots and reporter
  // options), else [].
  if (member === "execArgv") {
    return { kind: "libCall", fn: "process.execArgv", args: [], type: arrayOf(STRING), loc };
  }
  // process.allowedNodeEnvironmentFlags: one stable set of the option
  // names the compatibility target's NODE_OPTIONS accepts (the same
  // identity on every read, like Node's).
  if (member === "allowedNodeEnvironmentFlags") {
    return { kind: "libCall", fn: "process.allowedEnvFlags", args: [], type: setOf(STRING), loc };
  }
  // process._exiting — the runtime's exit-sequence flag (true while
  // 'exit' listeners run), Node's own undocumented member.
  if (member === "_exiting") {
    return { kind: "libCall", fn: "process.exiting", args: [], type: BOOL, loc };
  }
  if (member === "platform") {
    return { kind: "libCall", fn: "process.platform", args: [], type: STRING, loc };
  }
  // process.arch: the compiled binary's OWN architecture ("arm64",
  // "x64") — the same answer Node gives for its own build on the same
  // machine.
  if (member === "arch") {
    return { kind: "libCall", fn: "process.arch", args: [], type: STRING, loc };
  }
  if (member === "pid") {
    return { kind: "libCall", fn: "process.pid", args: [], type: F64, loc };
  }
  if (member === "ppid") {
    return { kind: "libCall", fn: "process.ppid", args: [], type: F64, loc };
  }
  // process.debugPort: the inspector port, 9229 until a write
  // (lower-stmts' process.debugPort assignment). The setter keeps the
  // previous value when Node's 0-or-1024..65535 check refuses it.
  if (member === "debugPort") {
    return { kind: "libCall", fn: "process.debugPort", args: [], type: F64, loc };
  }
  // process.sourceMapsEnabled: false until setSourceMapsEnabled(true).
  if (member === "sourceMapsEnabled") {
    return { kind: "libCall", fn: "process.sourceMapsEnabled", args: [], type: BOOL, loc };
  }
  // process.title: libuv's process title — argv[0] until a write
  // (lower-stmts' process.title assignment) replaces it.
  if (member === "title") {
    return { kind: "libCall", fn: "process.title", args: [], type: STRING, loc };
  }
  if (member === "argv0") {
    return { kind: "libCall", fn: "process.argv0", args: [], type: STRING, loc };
  }
  // process.release: the compatibility target's release record, one
  // stable object like Node's.
  if (member === "release") {
    return { kind: "libCall", fn: "process.release", args: [], type: DYN, loc };
  }
  // process.report: the diagnostic report is answered by the Node island,
  // which is this same process — one bridge call, no native
  // reimplementation, and sharedObjects lists the binary's real libraries.
  // A build without islands keeps the member fence that names
  // process.report (no report is fabricated here).
  if (member === "report") {
    if (lowerer.nodeIslands === null) return null;
    return { kind: "libCall", fn: "nodeIsland.processReport", args: [], type: DYN, loc };
  }
  // process.execPath: the compiled binary's own resolved absolute path —
  // the honest answer where Node's is the node executable's (SEMANTICS.md
  // divergence 12, the argv[0]/argv[1] precedent).
  if (member === "execPath") {
    return { kind: "libCall", fn: "process.execPath", args: [], type: STRING, loc };
  }
  if (member === "env") {
    let mapped = lowerer.mapTypeOf(lowerer.typeOf(expr));
    // `(globalThis as { process?: { env?: E } }).process?.env`: the cast
    // types env as optional, but Node always defines it. Snapshot into the
    // record arm; the caller's coercion wraps it into the optional type.
    if (mapped?.kind === "union") {
      const arms = lowerer.unions.get(mapped.unionId)?.arms ?? [];
      const records = arms.filter((arm) => arm.kind === "record");
      if (records.length === 1 && arms.every((arm) => arm.kind === "record" || isUnitType(arm)))
        mapped = records[0]!;
    }
    if (mapped?.kind === "record") {
      const helper = envSnapshotHelper(lowerer, mapped.shapeId, loc);
      if (helper !== null) {
        return { kind: "call", callee: helper, args: [], type: mapped, loc };
      }
    }
    lowerer.unsupported(
      "SC1090",
      expr,
      "process.env as a value of this type (read one variable: process.env.NAME or process.env[name])",
    );
  }
  if (member === "exit" || member === "cwd" || member === "kill") {
    lowerer.unsupported("SC1090", expr, `process methods as values (call '${member}' directly)`);
  }
  // process.stdout / process.stderr as first-class VALUES (flowing into
  // a `NodeJS.WritableStream` slot — the prefixStream idiom): the
  // procStream scalar, minted as the stream's fd. Member reads
  // (`process.stdout.isTTY`, `.write(...)`) never reach here — their
  // OUTER expressions dispatch first.
  if (isProcessStreamMember(member)) {
    return processStreamValue(lowerer, member, isJsSourceFile(ts.getSourceFileOfNode(expr)), loc);
  }
  // Other members: type errors under the fallback declarations; with
  // @types/node they typecheck and fall through to stdlibMemberFence
  // (SC2020 naming process.<member>, with the console.log hint for
  // stdout/stderr).
  return null;
}

/** process.execve(file[, args[, env]]): POSIX execve(2) behind Node's
 * validation ladder, which the runtime runs itself, so the three values cross
 * as checked-dynamic values and an omitted one as undefined. The call answers
 * only when it throws, because a replaced image never returns. */
export function lowerProcessExecve(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  const nodes = call.arguments.nodes;
  if (nodes.slice(0, 3).some(ts.isSpreadElement)) {
    lowerer.noLowering("process.execve with a spread argument", call);
  }
  const loc = locOf(call);
  const arg = (index: number): IrExpr => {
    const node = nodes[index];
    return node ? lowerer.lowerExprExpecting(node, DYN) : dynUndefinedExpr(loc);
  };
  return withIgnoredArguments(lowerer, [arg(0), arg(1), arg(2)], nodes.slice(3), (args) => ({
    kind: "libCall",
    fn: "process.execve",
    args,
    type: VOID,
    loc,
  }));
}

/** `process.exit(code)` / `process.cwd()` → libCall. The fallback
 * declaration makes exit's code required; @types/node declares it
 * optional. A bare `process.exit()` uses the current exitCode, or zero
 * when unset. */
export function lowerProcessMethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.questionDotToken) return null;
  // process.hrtime.bigint(...) at a direct call site: read the monotonic
  // clock into one bigint instead of going through the dynamic hrtime
  // object's key lookup and closure call. The member answers the same
  // function (scr_process_hrtime_value's bigint calls this one), so a
  // stored value still takes the dynamic path; Node ignores the call's
  // arguments, which are evaluated here for their side effects alone. A
  // program that writes the property keeps the dynamic call, which reads
  // whatever was installed there, as Node does.
  if (
    access.name.text === "bigint" &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "hrtime" &&
    !programPatchesHrtime(lowerer) &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const loc = locOf(call);
    const callExpr: IrExpr = {
      kind: "libCall",
      fn: "process.hrtimeBigInt",
      args: [],
      type: BIGINT_T,
      loc,
    };
    if (call.arguments.nodes.length === 0) return callExpr;
    return {
      kind: "seqExpr",
      stmts: call.arguments.nodes.map((arg): IrStmt => ({
        kind: "exprStmt",
        expr: lowerer.lowerExpr(arg),
        loc: locOf(arg),
      })),
      result: callExpr,
      type: BIGINT_T,
      loc,
    };
  }
  if (
    isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    ts.isPropertyAccessExpression(access.expression)
  ) {
    const stream = lowerer.stdlibGlobalMember(access.expression, "process");
    if (stream === "stdin" || stream === "stdout" || stream === "stderr") {
      if (call.arguments.nodes.some(ts.isSpreadElement))
        lowerer.noLowering("process stream spread arguments", call);
      const loc = locOf(call);
      // The one-argument string form of write: the runtime writes the text
      // for an unreplaced write, and a replaced write still receives the
      // call with the string as its only argument. Static for the handle
      // receivers, which read their write slot when they are called, so
      // reading it in the runtime keeps the order JavaScript has.
      const only = call.arguments.nodes[0];
      if (
        stream !== "stdin" &&
        access.name.text === "write" &&
        call.arguments.nodes.length === 1 &&
        only !== undefined &&
        lowerer.mapTypeOf(lowerer.typeOf(only))?.kind === "string"
      ) {
        return {
          kind: "libCall",
          fn: "process.stdioWriteStr",
          args: [numLit(stream === "stderr" ? 2 : 1, loc), lowerer.lowerExpr(only)],
          type: DYN,
          loc,
        };
      }
      // process.stdin.on("data", (chunk) => ...) in a JavaScript file: the
      // runtime's stream object boxes either chunk kind, and an unannotated
      // parameter binds as that checked-dynamic value (the declarations say
      // Buffer, Node passes the decoded string once setEncoding ran).
      const args = call.arguments.nodes;
      const dataChunk =
        stream === "stdin" &&
        (access.name.text === "on" ||
          access.name.text === "once" ||
          access.name.text === "addListener" ||
          access.name.text === "prependListener" ||
          access.name.text === "prependOnceListener") &&
        args.length === 2 &&
        ts.isStringLiteralLike(args[0]!) &&
        args[0]!.text === "data"
          ? untypedStdinDataChunk(lowerer, args[1]!)
          : null;
      return {
        kind: "dynInvoke",
        recv: lowerer.lowerExpr(access.expression),
        method: access.name.text,
        calleeName: ts.getTextOfNode(access),
        args: args.map((arg, i) =>
          i === 1 && dataChunk !== null
            ? lowerer.coerceToExpected(lowerStdinDataListener(lowerer, arg, dataChunk), DYN)
            : lowerer.lowerExprExpecting(arg, DYN),
        ),
        type: DYN,
        loc,
      };
    }
  }
  const directProcessMember = lowerer.stdlibGlobalMember(access, "process");
  if (directProcessMember === "loadEnvFile") return lowerProcessLoadEnvFile(lowerer, call);
  if (directProcessMember === "hrtime") {
    if (call.arguments.nodes.some(ts.isSpreadElement))
      lowerer.noLowering("process.hrtime with spread arguments", call);
    const loc = locOf(call);
    return {
      kind: "dynCall",
      callee: { kind: "libCall", fn: "process.hrtimeValue", args: [], type: DYN, loc },
      args: call.arguments.nodes.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
      calleeName: "process.hrtime",
      type: DYN,
      loc,
    };
  }
  if (directProcessMember === "getBuiltinModule") {
    if (call.arguments.nodes.some(ts.isSpreadElement))
      lowerer.noLowering("process.getBuiltinModule with spread arguments", call);
    const loc = locOf(call);
    const id = call.arguments.nodes[0]
      ? lowerer.lowerExprExpecting(call.arguments.nodes[0], DYN)
      : (dynUndefinedExpr(loc) satisfies IrExpr);
    const binding = lowerer.declareHiddenLocal("%builtinId", DYN);
    return {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: binding.id, init: id, loc },
        ...call.arguments.nodes.slice(1).map((arg): IrStmt => ({
          kind: "exprStmt",
          expr: lowerer.lowerExpr(arg),
          loc: locOf(arg),
        })),
      ],
      result: {
        kind: "callValue",
        callee: lowerBuiltinLoaderValue(lowerer, loc),
        args: [varRef(binding.id, DYN, loc)],
        type: DYN,
        loc,
      },
      type: DYN,
      loc,
    };
  }
  // process.abort(): Node's abort — the process terminates by SIGABRT
  // (a parent sees the signal, not an exit status) after its output is
  // flushed. Node also dumps its native and JavaScript stack traces to
  // stderr; those name Node's own addresses and internal frames, so the
  // compiled binary raises the signal without the dump.
  // Arguments are ignored but still evaluated, like any call.
  if (directProcessMember === "abort") {
    const loc = locOf(call);
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "libCall",
      fn: "process.abort",
      args: [],
      type: VOID,
      loc,
    }));
  }
  if (directProcessMember === "send") return lowerProcessIpcSend(lowerer, call);
  if (directProcessMember === "disconnect") return lowerProcessIpcDisconnect(lowerer, call);
  if (directProcessMember === "execve") return lowerProcessExecve(lowerer, call);
  // process.stdout.write(s[, encoding][, callback]) and stderr's twin:
  // raw bytes, no newline or formatting. stdout shares console.log's
  // promptly-submitted stream, preserving source order. Node's boolean
  // is a backpressure signal; this synchronous write is constantly true.
  // String encodings are compile-time-known BufferEncoding spellings;
  // byte chunks evaluate but ignore the encoding like Node. Completion
  // callbacks ride the next-tick queue and receive the success `null`.
  // process.stdin.destroy(): a deliberate no-op — no stream machinery
  // exists to tear down, and no other stdin surface observes the
  // destroyed state (SEMANTICS.md documents it).
  if (
    access.name.text === "destroy" &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "stdin"
  ) {
    if (call.arguments.nodes.length !== 0) {
      lowerer.noLowering("stdin.destroy with arguments", call);
    }
    return { kind: "libCall", fn: "process.stdinDestroy", args: [], type: VOID, loc: locOf(call) };
  }
  // process.stdin.setEncoding(encoding): the static encoding name, folded
  // from the literal spelling (the runtime decodes later 'data' chunks with
  // it). A discarded call keeps the direct lib call; a used one answers
  // Node's `this`, which the dynamic invocation form keeps.
  if (
    access.name.text === "setEncoding" &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "stdin" &&
    !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    resultIsDiscarded(call) &&
    call.arguments.nodes.length <= 1 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const folded =
      call.arguments.nodes[0] === undefined
        ? { encoding: "utf8", effect: null }
        : stdinLiteralEncoding(lowerer, call.arguments.nodes[0]);
    const encoding =
      folded !== null
        ? strLit(folded.encoding, locOf(call))
        : lowerEncodingArgument(lowerer, call.arguments.nodes[0]!);
    return withEncodingEffect(
      folded,
      { kind: "libCall", fn: "stdin.setEncoding", args: [encoding], type: VOID, loc: locOf(call) },
      locOf(call),
    );
  }
  // process.stdin.setRawMode(mode): the libuv termios mode when stdin IS a
  // TTY (UV_TTY_MODE_RAW for true/'raw', UV_TTY_MODE_IO for 'io'; false
  // restores the entry state). When stdin is NOT a TTY, Node's
  // process.stdin is a Socket with no setRawMode member at all, so the
  // call throws Node's exact catchable TypeError — the portless
  // exit-hook wraps it in try/catch and relies on exactly that. Node
  // returns `this` for chaining; that composition has no lowering, so
  // statement position (or a concise arrow body) is required.
  if (
    access.name.text === "setRawMode" &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "stdin"
  ) {
    const loc = locOf(call);
    if (!ts.isExpressionStatement(call.parent) && !ts.isArrowFunction(call.parent)) {
      lowerer.unsupported(
        "SC1090",
        call,
        "using the result of stdin.setRawMode(...) (the ReadStream chain — call it as its own statement)",
      );
    }
    if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(
        `stdin.setRawMode with ${call.arguments.nodes.length} arguments`,
        call,
        "the supported form is setRawMode(mode) with one boolean or 'raw'/'io'",
      );
    }
    return lowerStdinSetRawMode(
      lowerer,
      call.arguments.nodes[0],
      stdinMemberPath(access) ?? "setRawMode",
      loc,
    );
  }
  // process.stdin.pause() / resume() / isPaused() / read([size]): the
  // readable side of the stream, Node's paused-mode surface. pause() and
  // resume() set the flowing flag (input arrives buffered for read() and
  // the 'readable' event while paused, and reaches 'data' listeners
  // again on resume); Node answers `this`, and that composition has no
  // lowering, so statement position is required. isPaused() answers the
  // flag — true while a 'readable' listener pins paused mode. read()
  // takes held input with Node's size coercion (truncation, "read all"
  // for NaN, nothing for a non-positive size, ERR_OUT_OF_RANGE above
  // 1 GiB) and answers `Uint8Array | null`. A JavaScript file the checker
  // does not type keeps the stream object's untyped members: its dyn read()
  // answers a value whose own methods (Buffer#toString(encoding)) still
  // lower, which a `Uint8Array | null` union cannot.
  if (
    !isJsSourceFile(ts.getSourceFileOfNode(call)) &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "stdin"
  ) {
    const loc = locOf(call);
    const member = access.name.text;
    const args = call.arguments.nodes;
    if (member === "pause" || member === "resume" || member === "ref" || member === "unref") {
      if (args.length !== 0) {
        lowerer.noLowering(`stdin.${member} with ${args.length} arguments`, call);
      }
      if (!ts.isExpressionStatement(call.parent) && !ts.isArrowFunction(call.parent)) {
        lowerer.unsupported(
          "SC1090",
          call,
          `using the result of stdin.${member}() (the ReadStream chain — call it as its own statement)`,
        );
      }
      return {
        kind: "libCall",
        fn:
          member === "pause"
            ? "stdin.pause"
            : member === "resume"
              ? "stdin.resume"
              : member === "ref"
                ? "stdin.ref"
                : "stdin.unref",
        args: [],
        type: VOID,
        loc,
      };
    }
    if (member === "isPaused") {
      if (args.length !== 0) {
        lowerer.noLowering(`stdin.isPaused with ${args.length} arguments`, call);
      }
      return { kind: "libCall", fn: "stdin.isPaused", args: [], type: BOOL, loc };
    }
    if (member === "read") {
      if (args.length > 1) {
        lowerer.noLowering(
          `stdin.read with ${args.length} arguments`,
          call,
          "the supported form is read([size])",
        );
      }
      if (args.some(ts.isSpreadElement)) {
        lowerer.noLowering("stdin.read with a spread argument", call);
      }
      const sizeNode = args[0];
      // read(undefined) is read(), as in Node: the undefined size reads
      // everything held rather than coercing through a number. A size
      // argument written out still evaluates — Node evaluates every
      // argument before the call, so its side effects and throws are the
      // read's — it just contributes 0.
      const all =
        sizeNode === undefined || (lowerer.typeOf(sizeNode).flags & ts.TypeFlags.Undefined) !== 0;
      const size: IrExpr = !all
        ? lowerer.lowerExprExpecting(sizeNode!, F64)
        : sizeNode === undefined
          ? numLit(0, loc)
          : {
              kind: "seqExpr",
              stmts: [{ kind: "exprStmt", expr: lowerer.lowerExpr(sizeNode), loc }],
              result: numLit(0, loc),
              type: F64,
              loc,
            };
      // The interner's identity is the typeKey-SORTED arm list.
      const arms: IrType[] = [BYTES_U8, { kind: "nullT" }];
      arms.sort((a, b) => (typeKey(a) < typeKey(b) ? -1 : 1));
      const type: IrType = { kind: "union", unionId: lowerer.unions.intern(arms) };
      const read: IrExpr = {
        kind: "libCall",
        fn: "stdin.read",
        args: [boolLit(all, loc), size],
        type,
        loc,
      };
      return lowerer.maybeNarrow(read, call);
    }
  }
  // process.stdout/stderr.on("drain", fn) and its spellings: Node emits
  // 'drain' only after a write() returned false, and these writes are
  // synchronous (they never return false), so the listener can never run.
  // Registering it is therefore observably a no-op: the receiver and the
  // listener are evaluated for their effects and nothing is retained.
  // listenerCount/listeners/eventNames on the process streams stay
  // refused, so the missing registration cannot be observed.
  if (
    [
      "on",
      "once",
      "off",
      "addListener",
      "removeListener",
      "prependListener",
      "prependOnceListener",
    ].includes(access.name.text) &&
    ts.isPropertyAccessExpression(access.expression) &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    const stream = lowerer.stdlibGlobalMember(access.expression, "process");
    const evT = lowerer.typeOf(call.arguments.nodes[0]!);
    if (
      (stream === "stdout" || stream === "stderr") &&
      evT.isStringLiteralType() &&
      evT.value === "drain"
    ) {
      const loc = locOf(call);
      const parent = call.parent;
      const discarded =
        ts.isExpressionStatement(parent) || (ts.isArrowFunction(parent) && parent.body === call);
      if (!discarded) {
        lowerer.unsupported(
          "SC1090",
          call,
          `using the result of process.${stream}.${access.name.text}("drain", ...) (register it as its own statement)`,
        );
      }
      const stmts: IrStmt[] = [];
      for (const arg of call.arguments.nodes) {
        const value = lowerer.lowerExprExpecting(arg, DYN);
        if (!isSafeToDiscard(value)) stmts.push({ kind: "exprStmt", expr: value, loc: value.loc });
      }
      // The call's value is discarded (statement position or a void arrow
      // body), so the lowering is the evaluated arguments alone; a bare
      // unitLit has no standalone IR value, so the no-op result is the
      // dynamic undefined a discarded call leaves.
      const result: IrExpr = dynUndefinedExpr(loc);
      return stmts.length === 0 ? result : { kind: "seqExpr", stmts, result, type: DYN, loc };
    }
  }
  // process.stdout.on("resize", cb) (and once/off/removeListener/
  // addListener, stderr too): the terminal resize event, registered on the
  // runtime's process stream object (a SIGWINCH listener that emits when a
  // TTY's size changed; it never keeps the loop alive). Statement position:
  // Node returns the stream.
  if (
    ["on", "once", "off", "removeListener", "addListener"].includes(access.name.text) &&
    ts.isPropertyAccessExpression(access.expression) &&
    call.arguments.nodes.length === 2 &&
    !call.arguments.nodes.some(ts.isSpreadElement) &&
    ts.isExpressionStatement(call.parent)
  ) {
    const stream = lowerer.stdlibGlobalMember(access.expression, "process");
    const evT = lowerer.typeOf(call.arguments.nodes[0]!);
    if (
      (stream === "stdout" || stream === "stderr") &&
      evT.isStringLiteralType() &&
      evT.value === "resize"
    ) {
      const staticResize = lowerStaticResizeRegistration(lowerer, call, access);
      if (staticResize !== null) return staticResize;
      const loc = locOf(call);
      const receiverLocal = lowerer.declareHiddenLocal("%stdioReceiver", DYN);
      const receiver = varRef(receiverLocal.id, DYN, loc);
      const method =
        access.name.text === "off"
          ? "removeListener"
          : access.name.text === "addListener"
            ? "on"
            : access.name.text;
      return {
        kind: "seqExpr",
        stmts: [
          {
            kind: "varDecl",
            localId: receiverLocal.id,
            init: {
              kind: "libCall",
              fn: "process.stdio",
              args: [numLit(stream === "stdout" ? 1 : 2, loc)],
              type: DYN,
              loc,
            },
            loc,
          },
        ],
        result: {
          kind: "dynCall",
          callee: {
            kind: "dynKeyGet",
            value: receiver,
            key: strLit(method, locOf(access.name)),
            type: DYN,
            loc,
          },
          receiver,
          calleeName: ts.getTextOfNode(access),
          args: [
            lowerer.lowerExprExpecting(call.arguments.nodes[0]!, DYN),
            lowerer.lowerExprExpecting(call.arguments.nodes[1]!, DYN),
          ],
          type: DYN,
          loc,
        },
        type: DYN,
        loc,
      };
    }
  }
  // process.stdin.on/once("data" | "end" | "error", cb): the piped-stdin
  // event slice. A 'data' listener keeps the event loop alive until EOF
  // (Node's flowing stdin); 'end'/'error' listeners alone do not. `once`
  // auto-removes after the first delivery. Listener shapes are pinned
  // per event — the runtime adapters cover exactly these.
  if (
    (access.name.text === "on" || access.name.text === "once") &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "stdin"
  ) {
    const loc = locOf(call);
    const once = access.name.text === "once";
    if (call.arguments.nodes.length !== 2) {
      lowerer.noLowering(
        `stdin.${access.name.text} with ${call.arguments.nodes.length} arguments`,
        call,
      );
    }
    const evT = lowerer.typeOf(call.arguments.nodes[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    if (
      event !== "data" &&
      event !== "end" &&
      event !== "error" &&
      event !== "readable" &&
      event !== "keypress"
    ) {
      lowerer.noLowering(
        `stdin.${access.name.text}(${event === null ? "non-literal event" : `"${event}"`}, ...)`,
        call.arguments.nodes[0]!,
        '"data", "end", "error", "readable", and "keypress" are the supported stdin events (as literals)',
      );
    }
    if (!resultIsDiscarded(call)) {
      lowerer.unsupported(
        "SC1090",
        call,
        "chaining stdin listener registration (the result is void here — register each listener as its own statement)",
      );
    }
    const eventEffect = eventArgumentEffect(lowerer, call.arguments.nodes[0]!);
    if (event === "keypress") {
      // readline.emitKeypressEvents' (str, key) events
      const listener = stdinKeypressListener(lowerer, call.arguments.nodes[1]!);
      const onceKp: IrExpr = { kind: "boolLit", value: once, type: BOOL, loc };
      return withEventEffect(
        eventEffect,
        { kind: "libCall", fn: "stdin.onKeypress", args: [listener, onceKp], type: VOID, loc },
        loc,
      );
    }
    const dataChunk =
      event === "data" ? untypedStdinDataChunk(lowerer, call.arguments.nodes[1]!) : null;
    const cb =
      dataChunk !== null
        ? lowerStdinDataListener(lowerer, call.arguments.nodes[1]!, dataChunk)
        : lowerer.lowerExpr(call.arguments.nodes[1]!);
    if (cb.type.kind !== "func" || cb.type.params.length > 1) {
      lowerer.unsupported(
        "SC1090",
        call.arguments.nodes[1]!,
        "stdin listeners with more than one parameter",
      );
    }
    // Node ignores a listener's return value: an async listener registers
    // through a void thunk that drops the promise it answers.
    const listener = voidThunkValue(lowerer, cb, loc);
    if (listener === null) {
      lowerer.unsupported(
        "SC1090",
        call.arguments.nodes[1]!,
        "stdin listeners that are not function values",
      );
    }
    const param = cb.type.params[0];
    const onceArg: IrExpr = { kind: "boolLit", value: once, type: BOOL, loc };
    if (event === "data") {
      // A string parameter receives the chunks process.stdin.setEncoding
      // decodes (pi-tui's terminal input); the runtime refuses a delivery
      // while no encoding is set, where Node would pass a Buffer.
      if (
        param !== undefined &&
        !(param.kind === "bytes" && param.elem === "u8") &&
        param.kind !== "string" &&
        param.kind !== "dyn"
      ) {
        lowerer.unsupported(
          "SC1090",
          call.arguments.nodes[1]!,
          `data listeners whose parameter is not 'Uint8Array', 'string' or a checked value (got '${lowerer.fmt(param)}')`,
        );
      }
      return withEventEffect(
        eventEffect,
        {
          kind: "libCall",
          fn: param?.kind === "dyn" ? "stdin.onDataDyn" : "stdin.onData",
          args: [listener, onceArg],
          type: VOID,
          loc,
        },
        loc,
      );
    }
    if (event === "end" || event === "readable") {
      if (param !== undefined) {
        lowerer.unsupported(
          "SC1090",
          call.arguments.nodes[1]!,
          `${event} listeners with parameters (use ())`,
        );
      }
      return withEventEffect(
        eventEffect,
        {
          kind: "libCall",
          fn: event === "end" ? "stdin.onEnd" : "stdin.onReadable",
          args: [listener, onceArg],
          type: VOID,
          loc,
        },
        loc,
      );
    }
    if (param !== undefined && !(param.kind === "object" && param.className === "%Error")) {
      lowerer.unsupported(
        "SC1090",
        call.arguments.nodes[1]!,
        `error listeners whose parameter is not 'Error' (got '${lowerer.fmt(param)}')`,
      );
    }
    return withEventEffect(
      eventEffect,
      { kind: "libCall", fn: "stdin.onError", args: [listener, onceArg], type: VOID, loc },
      loc,
    );
  }
  if (access.name.text === "write" && ts.isPropertyAccessExpression(access.expression)) {
    const stream = lowerer.stdlibGlobalMember(access.expression, "process");
    if (stream === "stdout" || stream === "stderr") {
      const loc = locOf(call);
      const args = call.arguments.nodes;
      // In a program that replaces a process stream's write, a write call is
      // what Node makes it: a call of the stream's CURRENT write property,
      // with the arguments as passed (the replacement sees byte chunks,
      // encodings and callbacks). The native method behind the slot is the
      // same synchronous write, so an unpatched stream behaves as before.
      if (programPatchesStdio(lowerer) && !args.some(ts.isSpreadElement)) {
        const handle: IrExpr = {
          kind: "libCall",
          fn: "process.stdioSlot",
          args: [numLit(stream === "stdout" ? 1 : 2, loc)],
          type: DYN,
          loc,
        };
        const invoke: IrExpr = {
          kind: "dynInvoke",
          recv: handle,
          method: "write",
          calleeName: ts.getTextOfNode(access),
          args: args.map((arg) => lowerer.lowerExprExpecting(arg, DYN)),
          type: DYN,
          loc,
        };
        // The declared boolean: a replacement returning something else
        // throws at a use that needs the boolean (types do not lie); a
        // discarded result is not converted.
        return resultIsDiscarded(call) ? invoke : lowerer.coerceToExpected(invoke, BOOL);
      }
      if (args.length < 1 || args.length > 3 || args.some(ts.isSpreadElement)) {
        lowerer.noLowering(
          `process.${stream}.write with ${args.length} arguments`,
          call,
          "the supported forms are write(data[, encoding][, callback]) with a static BufferEncoding and completion callback",
        );
      }
      const secondNode = args[1];
      const thirdNode = args[2];
      const secondUndefined = secondNode
        ? lowerStaticallyUndefinedArgument(lowerer, secondNode)
        : null;
      const thirdUndefined = thirdNode
        ? lowerStaticallyUndefinedArgument(lowerer, thirdNode)
        : null;
      const secondT =
        secondNode && !secondUndefined ? lowerer.mapTypeOf(lowerer.typeOf(secondNode)) : undefined;
      const callbackNode =
        args.length === 3 && !thirdUndefined
          ? thirdNode!
          : args.length === 2 && secondT?.kind === "func"
            ? secondNode!
            : undefined;
      const encodingNode =
        (args.length === 3 || (args.length === 2 && callbackNode === undefined)) && !secondUndefined
          ? secondNode!
          : undefined;

      // Node's BufferEncoding aliases normalize before bytes are made.
      // Preserve an effectful literal-typed expression even when its
      // spelling folds (for example a function returning `"binary"`).
      const encoding: IrExpr = ((): IrExpr => {
        const defaultEncoding = {
          kind: "strLit",
          value: "utf8",
          type: STRING,
          loc,
        } satisfies IrExpr;
        if (secondUndefined) {
          return defaultAfterUndefined(secondUndefined, defaultEncoding);
        }
        if (!encodingNode) {
          return defaultEncoding;
        }
        const aliases: Record<string, string | undefined> = {
          utf8: "utf8",
          "utf-8": "utf8",
          hex: "hex",
          base64: "base64",
          base64url: "base64url",
          latin1: "latin1",
          binary: "latin1",
          ascii: "ascii",
          utf16le: "utf16le",
          "utf-16le": "utf16le",
          ucs2: "utf16le",
          "ucs-2": "utf16le",
        };
        const t = lowerer.typeOf(encodingNode);
        const raw = t.isStringLiteralType() ? t.value : undefined;
        const canonical = raw !== undefined ? own(aliases, raw) : undefined;
        if (canonical === undefined) {
          lowerer.noLowering(
            `process.${stream}.write with this encoding`,
            encodingNode,
            'use a literal "utf8", "hex", "base64", "base64url", "latin1", "binary", "ascii", "utf16le", or "ucs2" encoding',
          );
        }
        const evaluated = lowerer.lowerExprExpecting(encodingNode, STRING);
        if (canonical === raw) return evaluated;
        const normalized: IrExpr = {
          kind: "strLit",
          value: canonical,
          type: STRING,
          loc: locOf(encodingNode),
        };
        return isSafeToDiscard(evaluated)
          ? normalized
          : {
              kind: "seqExpr",
              stmts: [{ kind: "exprStmt", expr: evaluated, loc: evaluated.loc }],
              result: normalized,
              type: STRING,
              loc: evaluated.loc,
            };
      })();

      let data = lowerer.lowerExpr(args[0]!);
      // A checked-dynamic argument in a JS file takes the validated
      // string exit (the trust-but-verify boundary: commander's
      // `writeOut: (str) => process.stdout.write(str)` — str untyped):
      // a runtime string writes; anything else throws the dynCheck's
      // honest TypeError at the call.
      if (data.type.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(call))) {
        data = { kind: "dynCheck", value: data, type: STRING, loc };
      }
      // A chunk known only at run time (`any`, or a string | Uint8Array
      // union): the runtime dispatches on the value — a string or a
      // Uint8Array/Buffer writes, null throws ERR_STREAM_NULL_VALUES, any
      // other value throws ERR_INVALID_ARG_TYPE, as Node's Writable.write
      // does before writing anything. Only the one-argument form.
      if (
        args.length === 1 &&
        (data.type.kind === "dyn" || data.type.kind === "union") &&
        (data.type.kind === "dyn" || lowerer.dynConvertible(data.type))
      ) {
        return {
          kind: "libCall",
          fn: "process.stdioWriteDyn",
          args: [numLit(stream === "stdout" ? 1 : 2, loc), lowerer.coerceToExpected(data, DYN)],
          type: BOOL,
          loc,
        };
      }
      const isBytes = data.type.kind === "bytes" && data.type.elem === "u8";
      if (!isBytes && data.type.kind !== "string") {
        lowerer.noLowering(
          `process.${stream}.write of non-string data`,
          args[0]!,
          "strings and Buffer/Uint8Array values write; narrow unions first",
        );
      }

      let callback: IrExpr | undefined;
      if (callbackNode) {
        callback = lowerer.lowerExpr(callbackNode);
        if (callback.type.kind === "dyn" && isJsSourceFile(ts.getSourceFileOfNode(call))) {
          callback = {
            kind: "dynCheck",
            value: callback,
            type: funcOf([DYN], VOID),
            loc: locOf(callbackNode),
          };
        }
        let callbackOk = callback.type.kind === "func" && callback.type.params.length <= 1;
        if (callbackOk && callback.type.kind === "func" && callback.type.params.length === 1) {
          const param = callback.type.params[0]!;
          if (param.kind !== "dyn") {
            const def = param.kind === "union" ? lowerer.unions.get(param.unionId) : undefined;
            callbackOk =
              !!def &&
              def.arms.some((a) => a.kind === "nullT") &&
              def.arms.some((a) => a.kind === "object" && a.className === "%Error") &&
              def.arms.every(
                (a) =>
                  a.kind === "nullT" ||
                  a.kind === "undefinedT" ||
                  (a.kind === "object" && a.className === "%Error"),
              );
          }
        }
        if (!callbackOk) {
          lowerer.unsupported(
            "SC1090",
            callbackNode,
            "process output completion callbacks must accept at most one Error | null parameter",
          );
        }
        callback = voidizedCallback(lowerer, callback, locOf(callbackNode));
      }

      // Encoding- or callback-bearing writes use one fixed byte ABI. For
      // strings, Buffer.from's encoder runs after data/encoding evaluation
      // and before the callback expression; only its pure allocation moves
      // earlier than Node's internal write conversion.
      if (callback || args.length > 1 || isBytes) {
        const bytes = isBytes
          ? data
          : ({
              kind: "libCall",
              fn: "buffer.fromStr",
              args: [data, encoding],
              type: BYTES_U8,
              loc,
            } satisfies IrExpr);
        const defaultRuntimeEncoding = {
          kind: "strLit",
          value: "utf8",
          type: STRING,
          loc,
        } satisfies IrExpr;
        let runtimeEncoding = isBytes ? encoding : defaultRuntimeEncoding;
        // An explicitly-undefined third argument is still evaluated after
        // data and encoding, even though it schedules no callback. Strings
        // already evaluate encoding while producing `bytes`; byte chunks
        // fold both ignored argument effects into this final ABI slot.
        if (thirdUndefined && !isSafeToDiscard(thirdUndefined)) {
          const effects = isBytes
            ? [encoding, thirdUndefined].filter((effect) => !isSafeToDiscard(effect))
            : [thirdUndefined];
          runtimeEncoding = {
            kind: "seqExpr",
            stmts: effects.map((effect) => ({ kind: "exprStmt", expr: effect, loc: effect.loc })),
            result: defaultRuntimeEncoding,
            type: STRING,
            loc: thirdUndefined.loc,
          };
        }
        if (callback) {
          return {
            kind: "libCall",
            fn: stream === "stdout" ? "process.stdoutWriteBytesCb" : "process.stderrWriteBytesCb",
            args: [bytes, runtimeEncoding, callback],
            type: BOOL,
            loc,
          };
        }
        return {
          kind: "libCall",
          fn: stream === "stdout" ? "process.stdoutWriteBytes" : "process.stderrWriteBytes",
          args: [bytes, runtimeEncoding],
          type: BOOL,
          loc,
        };
      }
      return {
        kind: "libCall",
        fn: stream === "stdout" ? "process.stdoutWrite" : "process.stderrWrite",
        args: [data],
        type: BOOL,
        loc,
      };
    }
  }
  // process.memoryUsage.rss(): the resident set alone, read on demand.
  if (
    access.name.text === "rss" &&
    !access.questionDotToken &&
    ts.isPropertyAccessExpression(access.expression) &&
    lowerer.stdlibGlobalMember(access.expression, "process") === "memoryUsage"
  ) {
    // rss() reads on demand and takes no arguments; a JS caller's extras
    // evaluate left to right and are ignored, as Node ignores them.
    const rssLoc = locOf(call);
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "libCall",
      fn: "process.rss",
      args: [],
      type: F64,
      loc: rssLoc,
    }));
  }
  const member = lowerer.stdlibGlobalMember(access, "process");
  if (member === null) return null;
  const loc = locOf(call);
  // process.dlopen(module, filename[, flags]) — load a Node-API addon. The
  // module and filename cross as checked-dynamic values because Node's own
  // loader converts any value (ToObject/ToString) before refusing it, and
  // the runtime runs that validation in Node's order with Node's errors
  // (scr_napi.c). The source argument count travels with the call so a
  // missing argument is ERR_MISSING_ARGS while an explicit undefined value
  // is the platform loader's own refusal; flags defaults to RTLD_LAZY.
  if (member === "dlopen") {
    const args = call.arguments.nodes;
    if (args.some(ts.isSpreadElement))
      lowerer.noLowering("process.dlopen with spread arguments", call);
    const staged: IrExpr[] = args.slice(0, 3).map((arg) => lowerer.lowerExprExpecting(arg, DYN));
    while (staged.length < 3) staged.push(dynUndefinedExpr(loc));
    return withIgnoredArguments(lowerer, staged, args.slice(3), (used) => ({
      kind: "libCall",
      fn: "process.dlopen",
      args: [...used, numLit(args.length, loc)],
      type: VOID,
      loc,
    }));
  }
  // process.on/once/off: the CLI event slice — named OS
  // signal handlers, the 'exit' hook and the 'beforeExit' hook. Signal
  // listeners run as macrotasks at loop turns, replace the default
  // disposition while registered (removing the last restores Ctrl-C
  // death), and never keep the loop alive; 'exit' listeners run
  // synchronously at termination (normal exit, process.exit, the exit-1
  // paths) with the exit code; 'beforeExit' listeners run each time the
  // loop runs out of ref'd work (the main thread only) with
  // process.exitCode, and scheduling more work there re-enters the loop.
  // `once` auto-removes; `off` removes by identity (bind the listener to
  // a const so both sites see the same value), and `removeListener` IS
  // `off` — Node aliases them.
  const isOff = member === "off" || member === "removeListener";
  // process.prependListener(event, cb): Node's front-of-list registration.
  // The signal, 'exit', and 'uncaughtException'/'uncaughtExceptionMonitor'
  // registries have a prepend entry; every other family registers by
  // appending only, so it refuses rather than reordering silently.
  // prependOnceListener has no runtime entry at all.
  const isPrepend = member === "prependListener";
  if (member === "prependOnceListener") {
    lowerer.noLowering(
      "process.prependOnceListener",
      access,
      "use prependListener or once (prependOnceListener has no lowering)",
    );
  }
  // process.listeners / listenerCount / removeAllListeners: the runtime's
  // process-event introspection. Node answers a fresh Function[] for the
  // first (a once registration answers its original listener), the matching
  // number for the second, and removes the event's listeners (or, without
  // an argument, every registered process listener) for the third.
  if (member === "listeners" || member === "listenerCount" || member === "removeAllListeners") {
    const args = call.arguments.nodes;
    if (member === "removeAllListeners" ? args.length > 1 : args.length !== 1) {
      lowerer.noLowering(`process.${member} with ${args.length} arguments`, call);
    }
    if (member === "removeAllListeners" && !resultIsDiscarded(call)) {
      lowerer.unsupported(
        "SC1090",
        call,
        "chaining process.removeAllListeners (it answers the process object; call it in its own statement)",
      );
    }
    if (member === "removeAllListeners" && args.length === 0) {
      return {
        kind: "libCall",
        fn: "process.removeAllListenersAll",
        args: [],
        type: VOID,
        loc,
      };
    }
    // The runtime keys listeners by a string name; a symbol event name is
    // not modeled (Node accepts one for a listener nobody could have
    // registered here anyway), so only string and checked-dynamic names
    // reach the runtime.
    const name = lowerer.coerceToExpected(lowerer.lowerExpr(args[0]!), STRING);
    if (name.type.kind !== "string" && name.type.kind !== "dyn") {
      lowerer.noLowering(`process.${member} with a non-string event name`, args[0]!);
    }
    const event: IrExpr =
      name.type.kind === "string" ? name : { kind: "dynCheck", value: name, type: STRING, loc };
    if (member === "listeners")
      return { kind: "libCall", fn: "process.listeners", args: [event], type: DYN, loc };
    if (member === "listenerCount")
      return { kind: "libCall", fn: "process.listenerCount", args: [event], type: F64, loc };
    return {
      kind: "libCall",
      fn: "process.removeAllListeners",
      args: [event],
      type: VOID,
      loc,
    };
  }
  if (member === "on" || member === "once" || isOff || isPrepend) {
    if (call.arguments.nodes.length !== 2) {
      lowerer.noLowering(`process.${member} with ${call.arguments.nodes.length} arguments`, call);
    }
    const evT = lowerer.typeOf(call.arguments.nodes[0]!);
    const event = evT.isStringLiteralType() ? evT.value : null;
    if (event === "message" || event === "disconnect") {
      if (isPrepend) {
        lowerer.noLowering(
          `process.prependListener("${event}", ...)`,
          call,
          "prependListener is supported for signals, 'exit', and 'uncaughtException' (register these families with on/once)",
        );
      }
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported(
          "SC1090",
          call,
          "chaining process IPC listener registration (register each listener as its own statement)",
        );
      }
      // off / removeListener removes the listener the program registered, by
      // the value it holds: the same compiled function value must reach both
      // calls, so a listener that is not one of this shape (an untyped value,
      // or a listener the registration itself would refuse) is refused here.
      if (isOff) {
        const listener = lowerer.lowerExpr(call.arguments.nodes[1]!);
        const params = event === "message" ? 2 : 0;
        if (listener.type.kind !== "func" || listener.type.params.length > params) {
          lowerer.unsupported(
            "SC1090",
            call.arguments.nodes[1]!,
            `process.${member}("${event}", ...) with a listener that is not a compiled function of the shape the registration accepts ` +
              `(bind the listener to a const and pass the same value to both calls)`,
          );
        }
        return {
          kind: "libCall",
          fn: event === "message" ? "process.offMessage" : "process.offDisconnect",
          args: [listener],
          type: VOID,
          loc,
        };
      }
      const callback =
        event === "message"
          ? ipcMessageListener(lowerer, call.arguments.nodes[1]!)
          : ipcDisconnectListener(lowerer, call.arguments.nodes[1]!);
      return {
        kind: "libCall",
        fn: event === "message" ? "process.onMessage" : "process.onDisconnect",
        args: [callback, boolLit(member === "once", loc)],
        type: VOID,
        loc,
      };
    }
    if (event === "worker") {
      if (isPrepend) {
        lowerer.noLowering(
          'process.prependListener("worker", ...)',
          call,
          "prependListener is supported for signals, 'exit', and 'uncaughtException' (register 'worker' with on/once)",
        );
      }
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported(
          "SC1090",
          call,
          "chaining process worker listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      const cb = lowerDiagnosticsSubscriber(lowerer, call.arguments.nodes[1]!);
      return {
        kind: "libCall",
        fn: isOff ? "process.offWorker" : "process.onWorker",
        args: isOff ? [cb] : [cb, boolLit(member === "once", loc)],
        type: VOID,
        loc,
      };
    }
    if (event === "uncaughtException" || event === "uncaughtExceptionMonitor") {
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported("SC1090", call, "chaining process exception listener registration");
      }
      const cb = lowerDiagnosticsSubscriber(lowerer, call.arguments.nodes[1]!);
      const monitor = boolLit(event === "uncaughtExceptionMonitor", loc);
      return {
        kind: "libCall",
        fn: isOff
          ? "process.offUncaughtException"
          : isPrepend
            ? "process.prependUncaughtException"
            : "process.onUncaughtException",
        args: isOff
          ? [cb, monitor]
          : isPrepend
            ? [cb, monitor]
            : [cb, boolLit(member === "once", loc), monitor],
        type: VOID,
        loc,
      };
    }
    // 'unhandledRejection': the listener crosses as a dyn function and
    // the completed-checkpoint report dispatches it (reason, promise) per
    // never-observed rejection instead of printing and exiting 1
    // (scr_async.c). `once` auto-removes after one delivery and
    // `off`/`removeListener` remove by closure identity — the warning
    // registry's story. 'rejectionHandled' is the sibling registry:
    // a handler attached after delivery fires it once, synchronously
    // with the promise. 'multipleResolves' is the third: a resolve or
    // reject that reaches an already-resolved promise delivers
    // (type, promise, value) on the tick queued at that settle.
    if (
      event === "unhandledRejection" ||
      event === "rejectionHandled" ||
      event === "multipleResolves"
    ) {
      if (isPrepend) {
        lowerer.noLowering(
          `process.prependListener("${event}", ...)`,
          call,
          "prependListener is supported for signals, 'exit', and 'uncaughtException' (register these families with on/once)",
        );
      }
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported(
          "SC1090",
          call,
          "chaining process listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      const cb = lowerDiagnosticsSubscriber(lowerer, call.arguments.nodes[1]!);
      const onceArg: IrExpr = { kind: "boolLit", value: member === "once", type: BOOL, loc };
      const fn: IrLibFn =
        event === "unhandledRejection"
          ? isOff
            ? "process.offUnhandledRejection"
            : "process.onUnhandledRejection"
          : event === "rejectionHandled"
            ? isOff
              ? "process.offRejectionHandled"
              : "process.onRejectionHandled"
            : isOff
              ? "process.offMultipleResolves"
              : "process.onMultipleResolves";
      return { kind: "libCall", fn, args: isOff ? [cb] : [cb, onceArg], type: VOID, loc };
    }
    // 'warning': the listener crosses as a dyn function; emitWarning and
    // util.deprecate dispatch on the next tick. off/removeListener remove
    // by closure identity.
    if (event === "warning" && (member === "on" || isOff)) {
      if (isPrepend) {
        lowerer.noLowering(
          'process.prependListener("warning", ...)',
          call,
          "prependListener is supported for signals, 'exit', and 'uncaughtException' (register this family with on)",
        );
      }
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported(
          "SC1090",
          call,
          "chaining process listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      const cb = lowerDiagnosticsSubscriber(lowerer, call.arguments.nodes[1]!);
      return {
        kind: "libCall",
        fn: isOff ? "process.offWarning" : "process.onWarning",
        args: [cb],
        type: VOID,
        loc,
      };
    }
    if (event === "workerMessage" && (member === "on" || member === "once" || isOff)) {
      if (isPrepend) {
        lowerer.noLowering(
          'process.prependListener("workerMessage", ...)',
          call,
          "prependListener is supported for signals, 'exit', and 'uncaughtException' (register this family with on/once)",
        );
      }
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported(
          "SC1090",
          call,
          "chaining process listener registration (the result is void here — register each listener as its own statement)",
        );
      }
      const cb = lowerDiagnosticsSubscriber(lowerer, call.arguments.nodes[1]!);
      return {
        kind: "libCall",
        fn: isOff ? "process.offWorkerMessage" : "process.onWorkerMessage",
        args: isOff ? [cb] : [cb, boolLit(member === "once", loc)],
        type: VOID,
        loc,
      };
    }
    if (event === null || event.startsWith("SIG")) {
      if (!resultIsDiscarded(call)) {
        lowerer.unsupported("SC1090", call, "chaining process signal listener registration");
      }
      const name = lowerer.coerceToExpected(lowerer.lowerExpr(call.arguments.nodes[0]!), STRING);
      if (name.type.kind !== "string" && name.type.kind !== "dyn") {
        lowerer.noLowering(
          "process signal event name that is not a string",
          call.arguments.nodes[0]!,
        );
      }
      const signal =
        name.type.kind === "string"
          ? name
          : { kind: "dynCheck" as const, value: name, type: STRING, loc };
      const cb = lowerDiagnosticsSubscriber(lowerer, call.arguments.nodes[1]!);
      return {
        kind: "libCall",
        fn: isOff ? "process.offSignal" : isPrepend ? "process.prependSignal" : "process.onSignal",
        args: isOff
          ? [signal, cb]
          : isPrepend
            ? [signal, cb]
            : [signal, cb, boolLit(member === "once", loc)],
        type: VOID,
        loc,
      };
    }
    if (event !== "exit" && event !== "beforeExit") {
      lowerer.noLowering(`process.${member}("${event}", ...)`, call.arguments.nodes[0]!);
    }
    if (!resultIsDiscarded(call)) {
      lowerer.unsupported(
        "SC1090",
        call,
        "chaining process listener registration (the result is void here — register each listener as its own statement)",
      );
    }
    refuseCallbackThis(lowerer, call.arguments.nodes[1]!, "a process listener", "'process'");
    let cb = lowerer.lowerExpr(call.arguments.nodes[1]!);
    // The checked-dynamic listener (test/common's `process.on('exit',
    // runCallChecks)` — an implicit-any JS function, func(dyn)=>dyn, or
    // a dyn VALUE that rode an untyped binding): adapt through the dyn
    // function boundary to the registry's exact shape — box (dynFrom)
    // when needed, then dynCheck into (number)=>void / ()=>void. The
    // adapter delivers the exit code as a dyn argument and releases the
    // result; a non-function dyn value throws the catchable TypeError
    // at REGISTRATION (Node's ERR_INVALID_ARG_TYPE moment).
    {
      const target = funcOf([F64], VOID);
      const exact =
        cb.type.kind === "func" &&
        cb.type.ret.kind === "void" &&
        cb.type.params.length <= 1 &&
        (cb.type.params[0] === undefined || cb.type.params[0].kind === "f64");
      if (!exact) {
        if (cb.type.kind === "dyn") {
          cb = { kind: "dynCheck", value: cb, type: target, loc };
        } else if (
          cb.type.kind === "func" &&
          canBoxFuncIntoDyn(
            cb.type,
            (id) => lowerer.shapes.get(id),
            (id) => lowerer.unions.get(id),
          )
        ) {
          cb = {
            kind: "dynCheck",
            value: { kind: "dynFrom", value: cb, type: DYN, loc },
            type: target,
            loc,
          };
        }
      }
    }
    if (cb.type.kind !== "func" || cb.type.ret.kind !== "void" || cb.type.params.length > 1) {
      lowerer.unsupported(
        "SC1090",
        call.arguments.nodes[1]!,
        "process listeners with more than one parameter or a return value",
      );
    }
    const param = cb.type.params[0];
    const onceArg: IrExpr = { kind: "boolLit", value: member === "once", type: BOOL, loc };
    if (param !== undefined && param.kind !== "f64") {
      lowerer.unsupported(
        "SC1090",
        call.arguments.nodes[1]!,
        `exit listeners whose parameter is not 'number' (got '${lowerer.fmt(param)}')`,
      );
    }
    // 'beforeExit' shares the exit adapters (its argument is the same
    // exit code double) but has its own registry: its listeners run at
    // loop exhaustion, not at termination.
    const exitFn = event === "beforeExit";
    if (isOff) {
      return {
        kind: "libCall",
        fn: exitFn ? "process.offBeforeExit" : "process.offExit",
        args: [cb],
        type: VOID,
        loc,
      };
    }
    if (isPrepend) {
      return {
        kind: "libCall",
        fn: exitFn ? "process.prependBeforeExit" : "process.prependExit",
        args: [cb],
        type: VOID,
        loc,
      };
    }
    return {
      kind: "libCall",
      fn: exitFn ? "process.onBeforeExit" : "process.onExit",
      args: [cb, onceArg],
      type: VOID,
      loc,
    };
  }
  // process.emitWarning(...): the argument vector crosses as ONE dyn
  // array and the runtime applies Node's full grammar (string or Error
  // warning; type/ctor/options second; code/ctor third — wrong kinds
  // throw ERR_INVALID_ARG_TYPE). A single SPREAD of a checked-dynamic
  // array passes that array directly (the suite's forEach-spread
  // shape: `.forEach((args) => process.emitWarning(...args))`).
  if (member === "emitWarning") {
    let argsArr: IrExpr | null = null;
    if (call.arguments.nodes.length === 1 && ts.isSpreadElement(call.arguments.nodes[0]!)) {
      const spread = lowerer.lowerExpr(call.arguments.nodes[0]!.expression);
      if (spread.type.kind === "dyn") {
        argsArr = spread;
      } else {
        lowerer.noLowering(
          "process.emitWarning with a typed spread argument",
          call.arguments.nodes[0]!,
          "spread an untyped (checked-dynamic) array, or write the arguments positionally",
        );
      }
    } else {
      argsArr = lowerTracingArguments(lowerer, call.arguments.nodes, loc);
    }
    return { kind: "libCall", fn: "process.emitWarning", args: [argsArr], type: VOID, loc };
  }
  // process.emit(event, ...args): Node's EventEmitter emit on process. The
  // runtime dispatches the exception families (whose listeners it registers
  // as checked-dynamic callbacks) and answers whether any listener existed.
  // 'error' throws instead: no 'error' listener can be registered here,
  // so Node's unhandled-error contract applies (an Error payload throws
  // itself, anything else ERR_UNHANDLED_ERROR). A custom event never has a
  // listener either (`process.on` refuses every name outside the modelled
  // families), so that emit is a plain false with its argument expressions
  // still evaluated. Every other modelled family is refused by name: the
  // typed listener closures (exit, beforeExit, signals, IPC), the warning
  // family (Node's emit prints the default report as well), and the
  // rejection families (their listeners take a promise).
  if (member === "emit") {
    const eventArg = call.arguments.nodes[0];
    // Node answers false for a missing event (`process.emit()`).
    if (eventArg === undefined) return boolLit(false, loc);
    const rest = call.arguments.nodes.slice(1);
    if (!ts.isStringLiteralLike(eventArg)) {
      lowerer.unsupported(
        "SC1090",
        eventArg,
        "process.emit with a computed event name (write the event name as a string literal, so the lowering can dispatch it)",
      );
    }
    const name = eventArg.text;
    // In a program with Node islands the exception families' listeners
    // live in Node's own process object, so a native dispatch would miss
    // them (the stance this branch kept before signals lowered). The signal
    // family dispatches the native registry the compiler owns.
    if (lowerer.nodeIslands !== null && !name.startsWith("SIG")) {
      lowerer.unsupported(
        "SC1090",
        call,
        "process.emit in a program with Node islands (the listeners belong to Node's process)",
      );
    }
    if (name === "error") {
      // Node's EventEmitter throws when 'error' is emitted and no 'error'
      // listener is registered, and `process.on("error", ...)` has no
      // lowering here, so no listener can exist. The argument vector is
      // built (its expressions still evaluate), then the runtime throws: an
      // Error payload throws itself, anything else Node's
      // ERR_UNHANDLED_ERROR.
      const { stmts, pack } = dynArgumentPack(lowerer, rest, loc, { blame: call });
      return emitThrows(
        lowerer,
        stmts,
        { kind: "libCall", fn: "process.emitError", args: [pack()], type: VOID, loc },
        loc,
      );
    }
    if (DISPATCHED_PROCESS_EVENTS.has(name)) {
      const eventValue = lowerer.coerceToExpected(lowerer.lowerExpr(eventArg), DYN);
      // The argument vector is built into a fresh array in source order
      // (dynArgumentPack): a spread contributes the values its iteration
      // yields, and the listeners never see the caller's own array.
      const { stmts, pack } = dynArgumentPack(lowerer, rest, loc, { blame: call });
      const dispatch: IrExpr = {
        kind: "libCall",
        fn: "process.emit",
        args: [eventValue, pack()],
        type: BOOL,
        loc,
      };
      return stmts.length === 0
        ? dispatch
        : { kind: "seqExpr", stmts, result: dispatch, type: BOOL, loc };
    }
    // process.emit('SIG…'): dispatch the signal's registered listeners
    // synchronously, as Node's EventEmitter emit does. A signal listener
    // takes (name, number) in this runtime and receives no emit arguments,
    // so extra arguments are refused rather than silently dropped.
    if (name.startsWith("SIG")) {
      if (rest.length > 0) {
        lowerer.unsupported(
          "SC1090",
          call,
          `process.emit('${name}', ...) (a signal listener receives no arguments)`,
        );
      }
      const signal = lowerer.coerceToExpected(lowerer.lowerExpr(eventArg), STRING);
      if (signal.type.kind !== "string" && signal.type.kind !== "dyn") {
        lowerer.noLowering("process signal event name that is not a string", eventArg);
      }
      const value =
        signal.type.kind === "string"
          ? signal
          : { kind: "dynCheck" as const, value: signal, type: STRING, loc };
      return { kind: "libCall", fn: "process.emitSignal", args: [value], type: BOOL, loc };
    }
    if (UNSUPPORTED_PROCESS_EVENTS.has(name)) {
      lowerer.unsupported(
        "SC1090",
        call,
        `process.emit('${name}') (not supported yet: this event's listeners or its default handling have no checked-dynamic dispatch)`,
      );
    }
    return withIgnoredArguments(lowerer, [], rest, () => boolLit(false, loc));
  }
  if (member === "cwd") {
    // cwd ignores arguments, but a JS caller's extras still evaluate.
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "libCall",
      fn: "process.cwd",
      args: [],
      type: STRING,
      loc,
    }));
  }
  // process.nextTick(cb, ...args): the user tick queue — callbacks
  // drain before promise jobs at every loop checkpoint (Node's tick-
  // then-microtask order; the station-time divergence for ticks
  // scheduled by station listeners is SEMANTICS.md territory). The
  // callback adapts exactly like setImmediate's: zero-param passes
  // through, boxable parameterized shapes ride the checked-dynamic
  // boundary, trailing call arguments ride the interned dyn thunk.
  if (member === "nextTick") {
    // nextTick() without a callback is Node's synchronous
    // ERR_INVALID_ARG_TYPE (the callback is undefined), not a no-op.
    if (call.arguments.nodes.length === 0) {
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
      call.arguments.nodes,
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
  // The process introspection statics — plain reads of the process's
  // own clocks and counters, Node's shapes exactly.
  if (member === "uptime" || member === "availableMemory" || member === "constrainedMemory") {
    const fn =
      member === "uptime"
        ? "process.uptime"
        : member === "availableMemory"
          ? "process.availableMemory"
          : "process.constrainedMemory";
    // These take no arguments; a JS caller's extras still evaluate.
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "libCall",
      fn,
      args: [],
      type: F64,
      loc,
    }));
  }
  // process.cpuUsage(prev?) / process.threadCpuUsage(prev?) — the
  // {user, system} microsecond records (getrusage / the thread clock).
  // The prev form validates Node-style (prevValue.user then .system,
  // the ERR_INVALID_ARG_VALUE RangeError with the received number) and
  // answers the per-field diffs; the record evaluates ONCE through an
  // interned helper (the X509Certificate precedent). A non-record prev
  // takes the checked-dynamic validation path; a record-typed one the
  // typed diffs.
  if (member === "cpuUsage" || member === "threadCpuUsage") {
    const prefix = member === "cpuUsage" ? "cpu" : "threadCpu";
    const t = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (t?.kind !== "record") lowerer.badType(call, lowerer.typeOf(call));
    const shape = lowerer.shapes.get(t.shapeId);
    if (!shape || shape.fields.length !== 2 || !shape.fields.every((f) => f.type.kind === "f64")) {
      lowerer.badType(call, lowerer.typeOf(call));
    }
    const sampleField = (name: string): IrExpr => ({
      kind: "libCall",
      fn: (name === "user" ? `process.${prefix}User` : `process.${prefix}System`) as IrLibFn,
      args: [],
      type: F64,
      loc,
    });
    if (call.arguments.nodes.length === 0) {
      return {
        kind: "recordLit",
        fields: shape.fields.map((f) => ({ name: f.name, value: sampleField(f.name) })),
        type: t,
        loc,
      };
    }
    const prev = lowerer.lowerExpr(call.arguments.nodes[0]!);
    const surplus = call.arguments.nodes.slice(1);
    const prevShape =
      prev.type.kind === "record" ? lowerer.shapes.get(prev.type.shapeId) : undefined;
    const prevOk =
      prevShape !== undefined &&
      ["user", "system"].every((n) =>
        prevShape.fields.some((f) => f.name === n && f.type.kind === "f64"),
      );
    if (prev.type.kind !== "record" || !prevOk) {
      // Node's validation runs on any truthy previous value: the object
      // and field TypeErrors, then the non-negative-finite RangeError. A
      // falsy prev (null, undefined, 0, '', NaN, 0n) skips validation.
      // The checked-dynamic runtime path validates and samples once, then
      // answers the two diffs.
      const prevDyn: IrExpr =
        prev.type.kind === "dyn"
          ? prev
          : prev.type.kind === "func"
            ? { kind: "dynFrom", value: prev, type: DYN, loc }
            : lowerer.dynConvertible(prev.type)
              ? { kind: "dynFrom", value: prev, type: DYN, loc }
              : (lowerer.noLowering(
                  `process.${member} of a '${lowerer.fmt(prev.type)}' previous value`,
                  call.arguments.nodes[0]!,
                  "the previous value converts to a checked-dynamic value",
                ) as never);
      const thread = member === "cpuUsage" ? 0 : 1;
      const key = `${prefix}usage.dyn:${thread}:${t.shapeId}`;
      let helper = lowerer.valueHelpers.get(key);
      if (!helper) {
        helper = keyedHelperName(lowerer, `%${prefix}usage.dyn`, key);
        lowerer.valueHelpers.set(key, helper);
        const pRef: IrExpr = { kind: "varRef", localId: "p.0", type: DYN, loc };
        lowerer.liftedFns.push({
          name: helper,
          params: [{ localId: "p.0", name: "p", type: DYN }],
          returnType: t,
          locals: [{ id: "p.0", name: "p", type: DYN, mutable: false }],
          body: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.cpuDynPrepare",
                args: [pRef, numLit(thread, loc)],
                type: VOID,
                loc,
              },
              loc,
            },
            {
              kind: "return",
              value: {
                kind: "recordLit",
                fields: shape.fields.map((f) => ({
                  name: f.name,
                  value: {
                    kind: "libCall",
                    fn: "process.cpuDynField",
                    args: [numLit(f.name === "user" ? 0 : 1, loc)],
                    type: F64,
                    loc,
                  } as IrExpr,
                })),
                type: t,
                loc,
              },
              loc,
            },
          ],
          loc,
        });
      }
      return withIgnoredArguments(lowerer, [prevDyn], surplus, ([staged]) => ({
        kind: "call",
        callee: helper!,
        args: [staged!],
        type: t,
        loc,
      }));
    }
    const prevT = prev.type;
    const key = `${prefix}usage.diff:${prevT.shapeId}:${t.shapeId}`;
    let helper = lowerer.valueHelpers.get(key);
    if (!helper) {
      helper = keyedHelperName(lowerer, `%${prefix}usage.diff`, key);
      lowerer.valueHelpers.set(key, helper);
      const pRef: IrExpr = { kind: "varRef", localId: "p.0", type: prevT, loc };
      const fieldOf = (name: string): IrExpr => ({
        kind: "recordGet",
        obj: pRef,
        shapeId: prevT.shapeId,
        field: name,
        type: F64,
        loc,
      });
      const diffField = (name: string): IrExpr => ({
        kind: "libCall",
        fn: (name === "user"
          ? `process.${prefix}UserDiff`
          : `process.${prefix}SystemDiff`) as IrLibFn,
        args: [fieldOf(name)],
        type: F64,
        loc,
      });
      lowerer.liftedFns.push({
        name: helper,
        params: [{ localId: "p.0", name: "p", type: prevT }],
        returnType: t,
        locals: [{ id: "p.0", name: "p", type: prevT, mutable: false }],
        body: [
          // Node validates prevValue.user THEN prevValue.system, before
          // any sampling — the RangeError order the suite pins.
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.cpuPrevValidate",
              args: [fieldOf("user"), fieldOf("system")],
              type: VOID,
              loc,
            },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "recordLit",
              fields: shape.fields.map((f) => ({ name: f.name, value: diffField(f.name) })),
              type: t,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
    }
    return withIgnoredArguments(lowerer, [prev], surplus, ([staged]) => ({
      kind: "call",
      callee: helper!,
      args: [staged!],
      type: t,
      loc,
    }));
  }
  // process.memoryUsage() — rss from the OS, heapTotal/heapUsed from the
  // runtime heap's own accounting, external and arrayBuffers 0 (byte
  // storage lives in the same heap). One sample per call: the interned
  // helper takes it, then the record reads it field by field.
  if (member === "memoryUsage") {
    // memoryUsage() takes no arguments; a JS caller's extras evaluate.
    const t = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (t?.kind !== "record") lowerer.badType(call, lowerer.typeOf(call));
    const shape = lowerer.shapes.get(t.shapeId);
    if (
      !shape ||
      !shape.fields.every((f) => MEMORY_USAGE_FIELDS.includes(f.name) && f.type.kind === "f64")
    ) {
      lowerer.badType(call, lowerer.typeOf(call));
    }
    const key = `process.memoryUsage:${t.shapeId}`;
    let helper = lowerer.valueHelpers.get(key);
    if (!helper) {
      helper = keyedHelperName(lowerer, "%process.memoryUsage", key);
      lowerer.valueHelpers.set(key, helper);
      lowerer.liftedFns.push({
        name: helper,
        params: [],
        returnType: t,
        locals: [],
        body: [
          {
            kind: "exprStmt",
            expr: { kind: "libCall", fn: "process.memoryUsageTake", args: [], type: VOID, loc },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "recordLit",
              fields: shape.fields.map((f) => ({
                name: f.name,
                value: {
                  kind: "libCall",
                  fn: "process.memoryUsageField",
                  args: [numLit(MEMORY_USAGE_FIELDS.indexOf(f.name), loc)],
                  type: F64,
                  loc,
                } as IrExpr,
              })),
              type: t,
              loc,
            },
            loc,
          },
        ],
        loc,
      });
    }
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "call",
      callee: helper!,
      args: [],
      type: t,
      loc,
    }));
  }
  // process.resourceUsage() — getrusage's 16 fields in Node's names and
  // units (CPU times in microseconds, maxRSS in kilobytes).
  if (member === "resourceUsage") {
    // resourceUsage() takes no arguments; a JS caller's extras evaluate.
    const t = lowerer.mapTypeOf(lowerer.typeOf(call));
    if (t?.kind !== "record") lowerer.badType(call, lowerer.typeOf(call));
    const shape = lowerer.shapes.get(t.shapeId);
    const RUSAGE_FIELDS = [
      "userCPUTime",
      "systemCPUTime",
      "maxRSS",
      "sharedMemorySize",
      "unsharedDataSize",
      "unsharedStackSize",
      "minorPageFault",
      "majorPageFault",
      "swappedOut",
      "fsRead",
      "fsWrite",
      "ipcSent",
      "ipcReceived",
      "signalsCount",
      "voluntaryContextSwitches",
      "involuntaryContextSwitches",
    ];
    if (
      !shape ||
      !shape.fields.every((f) => RUSAGE_FIELDS.includes(f.name) && f.type.kind === "f64")
    ) {
      lowerer.badType(call, lowerer.typeOf(call));
    }
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "recordLit",
      fields: shape.fields.map((f) => ({
        name: f.name,
        value: {
          kind: "libCall",
          fn: "process.rusage",
          args: [{ kind: "numLit", value: RUSAGE_FIELDS.indexOf(f.name), type: F64, loc }],
          type: F64,
          loc,
        } as IrExpr,
      })),
      type: t,
      loc,
    }));
  }
  // process.getActiveResourcesInfo() — the loop's own bookkeeping:
  // 'Timeout' per armed timer (a firing, uncleared one included —
  // Node's lifetime) and 'Immediate' per queued, unfired immediate.
  // DIVERGENCE (SEMANTICS.md): resources this runtime does not model
  // as loop handles (TCP wraps, FS requests) are absent from the answer.
  if (member === "getActiveResourcesInfo") {
    // getActiveResourcesInfo() takes no arguments; extras still evaluate.
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "libCall",
      fn: "process.activeResources",
      args: [],
      type: arrayOf(STRING),
      loc,
    }));
  }
  // umask(2): the no-argument form reads without setting (the frontend
  // completes it to the -1 read sentinel); umask(mask) sets and answers
  // the previous mask, Node's shape either way.
  if (member === "umask") {
    if (call.arguments.nodes.length === 0) {
      return { kind: "libCall", fn: "process.umask", args: [numLit(-1, loc)], type: F64, loc };
    }
    // Node parses the mask with parseFileMode (an octal string or a
    // number) and validateUint32 before the call; extras still evaluate.
    const mask = lowerer.lowerExpr(call.arguments.nodes[0]!);
    const surplus = call.arguments.nodes.slice(1);
    if (mask.type.kind === "f64") {
      return withIgnoredArguments(lowerer, [mask], surplus, ([staged]) => ({
        kind: "libCall",
        fn: "process.umaskChk",
        args: [staged!],
        type: F64,
        loc,
      }));
    }
    const maskDyn: IrExpr =
      mask.type.kind === "dyn"
        ? mask
        : lowerer.dynConvertible(mask.type)
          ? { kind: "dynFrom", value: mask, type: DYN, loc }
          : (lowerer.noLowering(
              `process.umask of a '${lowerer.fmt(mask.type)}' mask`,
              call.arguments.nodes[0]!,
              "the mask is a number or an octal string",
            ) as never);
    return withIgnoredArguments(lowerer, [maskDyn], surplus, ([staged]) => ({
      kind: "libCall",
      fn: "process.umaskDyn",
      args: [staged!],
      type: F64,
      loc,
    }));
  }
  // chdir(2) — throws Node's fs-shaped error on failure. Node validates
  // the directory with validateString first, and ignores extra arguments.
  if (member === "chdir") {
    // chdir() with no argument reads as undefined, which Node's
    // validateString rejects: the runtime throws ERR_INVALID_ARG_TYPE.
    const dirNode = call.arguments.nodes[0];
    const dir: IrExpr = dirNode ? lowerer.lowerExpr(dirNode) : dynUndefinedExpr(locOf(call));
    const surplus = call.arguments.nodes.slice(1);
    if (dir.type.kind === "string") {
      return withIgnoredArguments(lowerer, [dir], surplus, ([staged]) => ({
        kind: "libCall",
        fn: "process.chdir",
        args: [staged!],
        type: VOID,
        loc,
      }));
    }
    const dirDyn: IrExpr =
      dir.type.kind === "dyn"
        ? dir
        : lowerer.dynConvertible(dir.type)
          ? { kind: "dynFrom", value: dir, type: DYN, loc }
          : (lowerer.noLowering(
              `process.chdir of a '${lowerer.fmt(dir.type)}' path`,
              call.arguments.nodes[0]!,
              "the path converts to a checked-dynamic value",
            ) as never);
    return withIgnoredArguments(lowerer, [dirDyn], surplus, ([staged]) => ({
      kind: "libCall",
      fn: "process.chdirDyn",
      args: [staged!],
      type: VOID,
      loc,
    }));
  }
  // getuid(2): POSIX-only target, so the call always answers a number —
  // the plain-f64 result is honest here even though @types/node declares
  // the member optional (that optionality covers Windows). The `?.()`
  // spelling routes here through lowerProcessOptionalMethodCall.
  if (PROCESS_CREDENTIAL_FNS.has(member)) {
    // The credential readers take no arguments; extras still evaluate.
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () =>
      processCredentialCall(member, loc),
    );
  }
  // setuid(2) and friends: Node's JS wrappers validate the id in the
  // runtime (a uint32 number or a name string) and answer
  // ERR_UNKNOWN_CREDENTIAL / ErrnoException exactly.
  const credentialSetter = PROCESS_CREDENTIAL_SETTERS.get(member);
  if (credentialSetter !== undefined)
    return processCredentialSetterCall(lowerer, call, member, loc);
  // process.hasUncaughtExceptionCaptureCallback() / the setter: the
  // callback takes precedence over an uncaughtException listener, and a
  // second callback throws ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET.
  if (member === "hasUncaughtExceptionCaptureCallback") {
    // The query takes no arguments; a JS caller's extras evaluate.
    return withIgnoredArguments(lowerer, [], call.arguments.nodes, () => ({
      kind: "libCall",
      fn: "process.hasUncaughtCapture",
      args: [],
      type: BOOL,
      loc,
    }));
  }
  if (member === "setUncaughtExceptionCaptureCallback" || member === "setSourceMapsEnabled") {
    const fn: IrLibFn =
      member === "setUncaughtExceptionCaptureCallback"
        ? "process.setUncaughtCapture"
        : "process.setSourceMapsEnabled";
    const first = call.arguments.nodes[0];
    if (first !== undefined && ts.isSpreadElement(first)) {
      lowerer.noLowering(`process.${member} with spread arguments`, call);
    }
    // A missing argument reads as undefined, which Node's validation
    // rejects; arguments past the first only evaluate.
    const arg: IrExpr = first ? lowerer.lowerExprExpecting(first, DYN) : dynUndefinedExpr(loc);
    return withIgnoredArguments(lowerer, [arg], call.arguments.nodes.slice(1), ([staged]) => ({
      kind: "libCall",
      fn,
      args: [staged!],
      type: VOID,
      loc,
    }));
  }
  // process.ref(maybeRefable) / process.unref(maybeRefable): Node reads
  // the nodejs.ref / nodejs.unref symbol (else the member) and calls it
  // with the receiver. The argument is dynamic; null and undefined are a
  // no-op.
  if (member === "ref" || member === "unref") {
    if (call.arguments.nodes.length > 1 || call.arguments.nodes.some(ts.isSpreadElement)) {
      lowerer.noLowering(`process.${member} with ${call.arguments.nodes.length} arguments`, call);
    }
    const arg = call.arguments.nodes[0];
    // A timer handle is the refable protocol's member case known to the
    // compiler: Timeout and Immediate are the numeric timer id at run time,
    // so the dynamic value carries no `ref`/`unref` member to read. Their
    // own lowered methods are exactly what Node's member fallback calls
    // (a number has no symbol either), and the call's value is ignored.
    const timerKind =
      arg === undefined
        ? null
        : isTimerHandleTyped(lowerer, arg, "Timeout")
          ? "timer"
          : isTimerHandleTyped(lowerer, arg, "Immediate")
            ? "immediate"
            : null;
    if (arg !== undefined && timerKind !== null) {
      // The handle method answers the handle for chaining, which Node's
      // process.ref discards; using that value would expose it, so the
      // value position stays the ordinary void-call refusal.
      if (!resultIsDiscarded(call)) {
        lowerer.noLowering(`process.${member} of a timer handle as a value`, call);
      }
      const handle = lowerer.lowerExprExpecting(arg, F64);
      const fn: IrLibFn =
        timerKind === "immediate"
          ? member === "ref"
            ? "timers.immediateRef"
            : "timers.immediateUnref"
          : member === "ref"
            ? "timers.ref"
            : "timers.unref";
      return { kind: "libCall", fn, args: [handle], type: F64, loc };
    }
    return {
      kind: "libCall",
      fn: member === "ref" ? "process.ref" : "process.unref",
      args: [arg !== undefined ? lowerer.lowerExprExpecting(arg, DYN) : dynUndefinedExpr(loc)],
      type: VOID,
      loc,
    };
  }
  // process.kill(pid, signal?) — Node's semantics exactly: the signal is
  // a name string (the runtime resolves Node's signal table; unknown
  // names throw the ERR_UNKNOWN_SIGNAL TypeError), a number (0 probes),
  // or omitted (SIGTERM); a non-int32 pid throws Node's
  // ERR_INVALID_ARG_TYPE TypeError text, and kill(2) failures throw
  // Node's `kill ESRCH`/`kill EPERM` Error. The result is Node's
  // constant true.
  if (member === "kill") {
    const nodes = call.arguments.nodes;
    // kill() has Node's pid-undefined TypeError (the loose guard runs on
    // undefined), not a no-op.
    if (nodes.length === 0) {
      return {
        kind: "libCall",
        fn: "error.argTypeThrow",
        args: [strLit("pid", loc), strLit("of type number", loc), dynUndefinedExpr(loc)],
        type: BOOL,
        loc,
      };
    }
    const pidNode = nodes[0]!;
    const sigNode = nodes[1];
    const surplus = nodes.slice(2);
    const pidT = lowerer.mapTypeOf(lowerer.typeOf(pidNode));
    const defaultSig = (): IrExpr => ({ kind: "strLit", value: "SIGTERM", type: STRING, loc });
    // A number pid keeps the typed entries; every other value takes the
    // dynamic guard (Node's ToInt32 comparison accepts "1", [], true and
    // the empty string, and converts a non-number signal with its exact
    // TypeError texts). Extra arguments still evaluate.
    if (pidT?.kind === "f64") {
      const pid = lowerer.lowerExprExpecting(pidNode, F64);
      if (!sigNode) {
        return withIgnoredArguments(lowerer, [pid], surplus, ([staged]) => ({
          kind: "libCall",
          fn: "process.kill",
          args: [staged!, defaultSig()],
          type: BOOL,
          loc,
        }));
      }
      const sig = lowerer.lowerExpr(sigNode);
      if (sig.type.kind === "f64") {
        return withIgnoredArguments(lowerer, [pid, sig], surplus, ([p, s]) => ({
          kind: "libCall",
          fn: "process.killNum",
          args: [p!, s!],
          type: BOOL,
          loc,
        }));
      }
      if (sig.type.kind === "string") {
        return withIgnoredArguments(lowerer, [pid, sig], surplus, ([p, s]) => ({
          kind: "libCall",
          fn: "process.kill",
          args: [p!, s!],
          type: BOOL,
          loc,
        }));
      }
      const sigDyn = lowerer.lowerExprExpecting(sigNode, DYN);
      return withIgnoredArguments(lowerer, [pid, sigDyn], surplus, ([p, s]) => ({
        kind: "libCall",
        fn: "process.killSigDyn",
        args: [p!, s!],
        type: BOOL,
        loc,
      }));
    }
    const pid = lowerer.lowerExprExpecting(pidNode, DYN);
    const sig = sigNode
      ? lowerer.lowerExprExpecting(sigNode, DYN)
      : ({ kind: "dynFrom", value: defaultSig(), type: DYN, loc } satisfies IrExpr);
    return withIgnoredArguments(lowerer, [pid, sig], surplus, ([p, s]) => ({
      kind: "libCall",
      fn: "process.killDyn",
      args: [p!, s!],
      type: BOOL,
      loc,
    }));
  }
  if (member === "exit") {
    const arg = call.arguments.nodes[0];
    const surplus = call.arguments.nodes.slice(1);
    if (arg === undefined) {
      const code: IrExpr = {
        kind: "libCall",
        fn: "process.currentExitCode",
        args: [],
        type: F64,
        loc,
      };
      return { kind: "libCall", fn: "process.exit", args: [code], type: VOID, loc };
    }
    const argT = lowerer.mapTypeOf(lowerer.typeOf(arg));
    // process.exit(code) assigns process.exitCode before the 'exit'
    // listeners run. Only a program that reads the property can observe
    // that, so only such a program records the assignment.
    const tracked = programReadsExitCode(lowerer);
    if (argT?.kind === "f64") {
      const code = lowerer.lowerExprExpecting(arg, F64);
      const build = (c: IrExpr): IrExpr => {
        if (!tracked) return { kind: "libCall", fn: "process.exit", args: [c], type: VOID, loc };
        const binding = lowerer.declareHiddenLocal("%exitCode", F64);
        const staged: IrExpr = {
          kind: "seqExpr",
          stmts: [
            { kind: "varDecl", localId: binding.id, init: c, loc },
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "process.setExitCodeTracked",
                args: [varRef(binding.id, F64, loc)],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          result: varRef(binding.id, F64, loc),
          type: F64,
          loc,
        };
        return { kind: "libCall", fn: "process.exit", args: [staged], type: VOID, loc };
      };
      return withIgnoredArguments(lowerer, [code], surplus, ([staged]) => build(staged!));
    }
    // A non-number code converts through Node's exitCode setter (the
    // numeric-string form, null/undefined clearing, the TypeErrors).
    const code = lowerer.lowerExprExpecting(arg, DYN);
    return withIgnoredArguments(lowerer, [code], surplus, ([staged]) => {
      if (!tracked) {
        return { kind: "libCall", fn: "process.exitDyn", args: [staged!], type: VOID, loc };
      }
      return {
        kind: "seqExpr",
        stmts: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.setExitCodeDynTracked",
              args: [staged!],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        result: {
          kind: "libCall",
          fn: "process.exit",
          args: [{ kind: "libCall", fn: "process.currentExitCode", args: [], type: F64, loc }],
          type: VOID,
          loc,
        },
        type: VOID,
        loc,
      };
    });
  }
  return null; // process.argv(...) etc. are tsc errors before lowering
}

/** `process.getuid?.()` — the optional call of an optional process
 * method. On a POSIX target the member always exists, so the `?.` IS the
 * call (the checker's undefined arm covers Windows, which scriptc does
 * not target) and the honest result is the plain number. Intercepted
 * BEFORE the optional-chain machinery: `process.getuid` has no value
 * lowering for the chain to guard. Null when this isn't that shape. */
export function lowerProcessOptionalMethodCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
): IrExpr | null {
  // `process.send!(message)` and `process.disconnect!()`: the asserted
  // direct call of the optional member (the @types/node spelling under
  // strict null checks).
  if (
    !expr.questionDotToken &&
    ts.isNonNullExpression(expr.expression) &&
    ts.isPropertyAccessExpression(expr.expression.expression) &&
    !expr.expression.expression.questionDotToken
  ) {
    const asserted = lowerer.stdlibGlobalMember(expr.expression.expression, "process");
    if (asserted === "send") return lowerProcessIpcSend(lowerer, expr);
    if (asserted === "disconnect") return lowerProcessIpcDisconnect(lowerer, expr);
    // process.setuid!(id) and friends: the asserted direct call of an
    // optional credential setter (the @types/node Windows-optional
    // spelling).
    if (asserted !== null && PROCESS_CREDENTIAL_SETTERS.has(asserted)) {
      return processCredentialSetterCall(lowerer, expr, asserted, locOf(expr));
    }
    // process.getuid!() and friends: the asserted direct call of an
    // optional credential reader.
    if (asserted !== null && PROCESS_CREDENTIAL_FNS.has(asserted)) {
      if (expr.arguments.nodes.length !== 0) {
        lowerer.noLowering(
          `process.${asserted} with ${expr.arguments.nodes.length} arguments`,
          expr,
        );
      }
      return processCredentialCall(asserted, locOf(expr));
    }
  }
  if (!expr.questionDotToken) return null;
  if (!ts.isPropertyAccessExpression(expr.expression)) return null;
  const member = lowerer.stdlibGlobalMember(expr.expression, "process");
  if (member === "send") return lowerProcessIpcSend(lowerer, expr);
  if (member === "disconnect") return lowerProcessIpcDisconnect(lowerer, expr);
  if (member === null) return null;
  if (PROCESS_CREDENTIAL_SETTERS.has(member)) {
    return processCredentialSetterCall(lowerer, expr, member, locOf(expr));
  }
  if (!PROCESS_CREDENTIAL_FNS.has(member)) return null;
  if (expr.arguments.nodes.length !== 0) {
    lowerer.noLowering(`process.${member} with ${expr.arguments.nodes.length} arguments`, expr);
  }
  return processCredentialCall(member, locOf(expr));
}

/** process.memoryUsage()'s fields in Node's order — the runtime's
 * sample index. */
const MEMORY_USAGE_FIELDS = ["rss", "heapTotal", "heapUsed", "external", "arrayBuffers"];

/** The POSIX credential readers @types/node declares optional (Windows
 * has none): getuid(2), getgid(2), geteuid(2), getegid(2), and
 * getgroups(2). */
const PROCESS_CREDENTIAL_FNS: ReadonlyMap<string, IrLibFn> = new Map([
  ["getuid", "process.getuid"],
  ["getgid", "process.getgid"],
  ["geteuid", "process.geteuid"],
  ["getegid", "process.getegid"],
  ["getgroups", "process.getgroups"],
]);

function processCredentialCall(member: string, loc: SrcLoc): IrExpr {
  return {
    kind: "libCall",
    fn: PROCESS_CREDENTIAL_FNS.get(member)!,
    args: [],
    type: member === "getgroups" ? arrayOf(F64) : F64,
    loc,
  };
}

/** The POSIX credential setters @types/node declares optional (Windows
 * has none): setuid(2), seteuid(2), setgid(2), setegid(2), setgroups(2)
 * and initgroups(3), with the argument count each takes. */
const PROCESS_CREDENTIAL_SETTERS: ReadonlyMap<string, { fn: IrLibFn; arity: number }> = new Map([
  ["setuid", { fn: "process.setuid", arity: 1 }],
  ["seteuid", { fn: "process.seteuid", arity: 1 }],
  ["setgid", { fn: "process.setgid", arity: 1 }],
  ["setegid", { fn: "process.setegid", arity: 1 }],
  ["setgroups", { fn: "process.setgroups", arity: 1 }],
  ["initgroups", { fn: "process.initgroups", arity: 2 }],
]);

function processCredentialSetterCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  member: string,
  loc: SrcLoc,
): IrExpr {
  const setter = PROCESS_CREDENTIAL_SETTERS.get(member)!;
  const nodes = call.arguments.nodes;
  if (nodes.some(ts.isSpreadElement)) {
    lowerer.noLowering(`process.${member} with spread arguments`, call);
  }
  // Node reads the parameters it declares and ignores the rest; a missing
  // one reads as undefined, which its runtime validation rejects. The used
  // arguments are staged in source order and the ignored tail evaluates
  // after them, as JavaScript evaluates every argument before the call.
  const used: IrExpr[] = nodes
    .slice(0, setter.arity)
    .map((arg) => lowerer.lowerExprExpecting(arg, DYN));
  while (used.length < setter.arity) used.push(dynUndefinedExpr(loc));
  return withIgnoredArguments(lowerer, used, nodes.slice(setter.arity), (staged) => ({
    kind: "libCall",
    fn: setter.fn,
    args: staged,
    type: VOID,
    loc,
  }));
}

/** `process.getBuiltinModule("node:os")`: a string-literal id naming a
 * supported builtin whose call the checker types as that module's
 * namespace (@types/node's BuiltInModule map) answers the namespace value
 * `import * as ns` binds, so its members key the builtin tables at their
 * use sites. The receiver may be cast (`(process as P)`) and the call
 * optional: Node 24's process always has the member, and the cast changes
 * no runtime value. Other ids keep the dynamic loader (undefined for
 * unknown ids, Node's argument errors). */
export function lowerProcessBuiltinModuleNamespace(
  lowerer: Lowerer,
  call: ts.CallExpression,
): IrExpr | null {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "getBuiltinModule")
    return null;
  const id = call.arguments.nodes[0];
  if (call.arguments.nodes.length !== 1 || !id || !ts.isStringLiteralLike(id)) return null;
  let receiver: ts.Expression = callee.expression;
  while (
    ts.isParenthesizedExpression(receiver) ||
    ts.isAsExpression(receiver) ||
    ts.isSatisfiesExpression(receiver) ||
    ts.isNonNullExpression(receiver)
  )
    receiver = receiver.expression;
  if (!lowerer.isStdlibGlobal(receiver, "process")) return null;
  const module = canonicalBuiltinModule(id.text);
  if (module === null) return null;
  const type = lowerer.mapTypeOf(lowerer.checker.getNonNullableType(lowerer.typeOf(call)));
  if (type?.kind !== "moduleNs" || type.moduleId !== `builtin:${module}`) return null;
  return { kind: "moduleNsRef", moduleId: type.moduleId, type, loc: locOf(call) };
}
