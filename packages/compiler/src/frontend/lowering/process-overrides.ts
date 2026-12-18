/* process.emit and process.reallyExit replacement.
 *
 * Node's process object is an EventEmitter whose `emit` a program may
 * replace (`process.emit = fn`): every later emission — the runtime's own
 * 'exit' at termination included — calls the replacement. A package such
 * as signal-exit replaces it to run its listeners before the process dies,
 * captures the previous value, and restores it later.
 *
 * The compiled runtime emits its events from C, so a replacement reaches
 * the emitted 'exit' through one native exit listener: the first assignment
 * registers a dispatcher that calls the replacement with ('exit', code).
 * The previous value a program captures is the native function below, which
 * dispatches the exception families through the runtime (the families a
 * captured emit can forward) and answers false otherwise; the program's own
 * process.on('exit') listeners still run in the native exit walk.
 *
 * globals: the replacement slots start undefined; a read answers the native
 * value until a write stores the program's. */
import {
  BOOL,
  DYN,
  F64,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { boolLit, dynUndefinedExpr, strLit, varRef } from "../../ir/build.js";
import * as ts from "../ts7/adapter.js";
import type { Lowerer } from "./lowerer.js";
import { nodeGlobalObjectOf } from "./node-value-reads.js";

export const PROCESS_EMIT = "emit";
export const PROCESS_REALLY_EXIT = "reallyExit";

const EMIT_SLOT = "%g.processEmit";
const REALLY_EXIT_SLOT = "%g.processReallyExit";
const EMIT_READY = "%g.processEmitReady";
const REALLY_EXIT_READY = "%g.processReallyExitReady";
const DISPATCHER_REGISTERED = "%g.processExitDispatcher";
const EMIT_NATIVE = "%process.emitNative";
const REALLY_EXIT_NATIVE = "%process.reallyExitNative";
const EXIT_DISPATCH = "%process.exitDispatch";

export type ProcessOverrideName = typeof PROCESS_EMIT | typeof PROCESS_REALLY_EXIT;

function globals(lowerer: Lowerer): void {
  const want = (id: string, name: string, type: IrType): void => {
    if (lowerer.globalsList.some((g) => g.id === id)) return;
    lowerer.globalsList.push({ id, name, type, mutable: true });
  };
  want(EMIT_SLOT, "process.emit replacement", DYN);
  want(REALLY_EXIT_SLOT, "process.reallyExit replacement", DYN);
  want(EMIT_READY, "process.emit replacement ready", BOOL);
  want(REALLY_EXIT_READY, "process.reallyExit replacement ready", BOOL);
  want(DISPATCHER_REGISTERED, "process exit dispatcher registered", BOOL);
}

function truthy(value: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.truthy", args: [value], type: BOOL, loc };
}

/** The function a capture of the native process.emit reads: dispatch the
 * event through the runtime's own emit (the exception families), with the
 * second argument as the argument list, as an emit(event, arg) call has. */
function nativeEmitValue(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  if (lowerer.liftedFnNamed(EMIT_NATIVE) === undefined) {
    const event: IrExpr = varRef("event", DYN, loc);
    const arg: IrExpr = varRef("arg", DYN, loc);
    const call: IrExpr = {
      kind: "libCall",
      fn: "process.emit",
      args: [event, { kind: "dynArrLit", elems: [arg], type: DYN, loc }],
      type: BOOL,
      loc,
    };
    const fn: IrFunction = {
      name: EMIT_NATIVE,
      params: [
        { localId: "event", name: "event", type: DYN },
        { localId: "arg", name: "arg", type: DYN },
      ],
      locals: [
        { id: "event", name: "event", type: DYN, mutable: false },
        { id: "arg", name: "arg", type: DYN, mutable: false },
      ],
      returnType: DYN,
      body: [{ kind: "return", value: { kind: "dynFrom", value: call, type: DYN, loc }, loc }],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(EMIT_NATIVE);
  return {
    kind: "closure",
    fnName: EMIT_NATIVE,
    captures: [],
    type: { kind: "func", params: [DYN, DYN], ret: DYN },
    loc,
  };
}

/** The function a capture of the native process.reallyExit reads: exit with
 * the code, the runtime's own reallyExit. */
function nativeReallyExitValue(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  if (lowerer.liftedFnNamed(REALLY_EXIT_NATIVE) === undefined) {
    const code: IrExpr = varRef("code", DYN, loc);
    const fn: IrFunction = {
      name: REALLY_EXIT_NATIVE,
      params: [{ localId: "code", name: "code", type: DYN }],
      locals: [{ id: "code", name: "code", type: DYN, mutable: false }],
      returnType: DYN,
      body: [
        {
          kind: "exprStmt",
          expr: { kind: "libCall", fn: "process.exitDyn", args: [code], type: VOID, loc },
          loc,
        },
        { kind: "return", value: dynUndefinedExpr(loc), loc },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(REALLY_EXIT_NATIVE);
  return {
    kind: "closure",
    fnName: REALLY_EXIT_NATIVE,
    captures: [],
    type: { kind: "func", params: [DYN], ret: DYN },
    loc,
  };
}

function nativeValue(lowerer: Lowerer, name: ProcessOverrideName, loc: SrcLoc): IrExpr {
  return name === PROCESS_EMIT
    ? nativeEmitValue(lowerer, loc)
    : nativeReallyExitValue(lowerer, loc);
}

function slot(name: ProcessOverrideName): string {
  return name === PROCESS_EMIT ? EMIT_SLOT : REALLY_EXIT_SLOT;
}

function ready(name: ProcessOverrideName): string {
  return name === PROCESS_EMIT ? EMIT_READY : REALLY_EXIT_READY;
}

/** Whether a source assigns a member of the global process -- the fact a
 * DIRECT `process.emit(...)` call needs, because the runtime dispatch
 * answers the native listeners and would bypass the replacement. The scan
 * looks for assignments to `process.emit` only; the write lowering refuses
 * the ones it cannot model. */
export function programPatchesEmit(lowerer: Lowerer): boolean {
  if (lowerer.patchesEmit !== null) return lowerer.patchesEmit;
  let found = false;
  const isProcess = (expr: ts.Expression): boolean =>
    expr.kind === ts.SyntaxKind.Identifier &&
    (expr as ts.Identifier).text === "process" &&
    lowerer.isStdlibGlobal(expr, "process");
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (found) break;
    if (sf.isDeclarationFile) continue;
    ts.walkPreorder(sf, (node) => {
      if (found) return "stop";
      if (node.kind !== ts.SyntaxKind.BinaryExpression) return undefined;
      const bin = node as ts.BinaryExpression;
      const op = bin.operatorToken.kind;
      if (
        op !== ts.SyntaxKind.EqualsToken &&
        op !== ts.SyntaxKind.PlusEqualsToken &&
        op !== ts.SyntaxKind.QuestionQuestionEqualsToken
      )
        return undefined;
      const left = bin.left;
      const target =
        left.kind === ts.SyntaxKind.PropertyAccessExpression
          ? (left as ts.PropertyAccessExpression)
          : null;
      if (target === null) return undefined;
      if (target.name.text !== "emit" || target.questionDotToken !== undefined) return undefined;
      if (!isProcess(target.expression)) return undefined;
      found = true;
      return "stop";
    });
  }
  lowerer.patchesEmit = found;
  return found;
}

/** A read of process.emit / process.reallyExit: the program's replacement
 * once it stored one, the native value before that. */
export function processOverrideRead(
  lowerer: Lowerer,
  name: ProcessOverrideName,
  loc: SrcLoc,
): IrExpr {
  globals(lowerer);
  // The slot is a checked-dynamic global, which starts as a C-level NULL:
  // gate the read on its ready flag and answer the native value until a
  // write stores the program's replacement.
  return {
    kind: "ternary",
    cond: varRef(ready(name), BOOL, loc),
    then: varRef(slot(name), DYN, loc),
    else_: { kind: "dynFrom", value: nativeValue(lowerer, name, loc), type: DYN, loc },
    type: DYN,
    loc,
  };
}

/** The dispatcher the native exit walk runs: call the program's emit
 * replacement with ('exit', code), Node's emission at termination. */
function exitDispatchValue(lowerer: Lowerer, loc: SrcLoc): IrExpr {
  if (lowerer.liftedFnNamed(EXIT_DISPATCH) === undefined) {
    const code: IrExpr = varRef("code", F64, loc);
    const replacement = (): IrExpr => varRef(EMIT_SLOT, DYN, loc);
    const fn: IrFunction = {
      name: EXIT_DISPATCH,
      params: [{ localId: "code", name: "code", type: F64 }],
      locals: [{ id: "code", name: "code", type: F64, mutable: false }],
      returnType: VOID,
      body: [
        {
          kind: "if",
          cond: {
            kind: "logical",
            op: "&&",
            left: varRef(EMIT_READY, BOOL, loc),
            right: truthy(replacement(), loc),
            type: BOOL,
            loc,
          },
          then: [
            {
              kind: "exprStmt",
              expr: {
                kind: "dynCall",
                callee: replacement(),
                calleeName: "process.emit replacement",
                args: [
                  { kind: "dynFrom", value: strLit("exit", loc), type: DYN, loc },
                  { kind: "dynFrom", value: code, type: DYN, loc },
                ],
                type: DYN,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(EXIT_DISPATCH);
  return {
    kind: "closure",
    fnName: EXIT_DISPATCH,
    captures: [],
    type: { kind: "func", params: [F64], ret: VOID },
    loc,
  };
}

/** `process.emit = v` / `process.reallyExit = v`. The first emit assignment
 * also installs the native exit dispatcher once. Null for any other
 * target. */
export function processOverrideWriteValue(
  lowerer: Lowerer,
  name: ProcessOverrideName,
  value: IrExpr,
  loc: SrcLoc,
): IrStmt {
  globals(lowerer);
  const body: IrStmt[] = [
    { kind: "assign", localId: slot(name), value, loc },
    { kind: "assign", localId: ready(name), value: boolLit(true, loc), loc },
  ];
  if (name === PROCESS_EMIT) {
    body.push({
      kind: "if",
      cond: varRef(DISPATCHER_REGISTERED, BOOL, loc),
      then: [],
      else_: [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "process.onExit",
            args: [exitDispatchValue(lowerer, loc), boolLit(false, loc)],
            type: VOID,
            loc,
          },
          loc,
        },
        {
          kind: "assign",
          localId: DISPATCHER_REGISTERED,
          value: boolLit(true, loc),
          loc,
        },
      ],
      loc,
    });
  }
  return { kind: "block", body, loc };
}

export function processOverrideWrite(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
  valueNode: ts.Expression,
  loc: SrcLoc,
): IrStmt | null {
  if (nodeGlobalObjectOf(lowerer, access.expression) !== "process") return null;
  const member = access.name.text;
  if (member !== PROCESS_EMIT && member !== PROCESS_REALLY_EXIT) return null;
  return processOverrideWriteValue(
    lowerer,
    member,
    lowerer.lowerExprExpecting(valueNode, DYN),
    loc,
  );
}
