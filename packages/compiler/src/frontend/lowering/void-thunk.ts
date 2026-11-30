/* A void-returning thunk over a function value.
 *
 * JavaScript ignores a listener's return value: `stream.on("data", async
 * (chunk) => …)` registers like the synchronous form, and the promise the
 * listener answers is dropped (a rejection surfaces as the program's own
 * unhandledRejection, exactly Node). A runtime callback slot typed as a
 * void function cannot hold a function whose signature returns something,
 * so the frontend wraps the value in a small lifted function that calls it
 * and discards the result. */
import { VOID, type IrExpr, type IrFunction, type IrType, type SrcLoc } from "../../ir/ir.js";
import { keyedHelperName } from "./stable-names.js";
import type { Lowerer } from "./lowerer.js";

/** `value` as a void-returning listener: the value itself when it already
 * answers void, else a thunk (a lifted function capturing it, calling it
 * with the same arguments and discarding the result). The returned
 * expression owns its value. Null when `value` is not a function value. */
export function voidThunkValue(lowerer: Lowerer, value: IrExpr, loc: SrcLoc): IrExpr | null {
  if (value.type.kind !== "func") return null;
  const fnType = value.type;
  if (fnType.ret.kind === "void") return value;
  // The thunk captures the listener: captures are boxed locals of the
  // creating function, read as values by the lifted body.
  const slot = lowerer.declareHiddenLocal("%thunk.target", fnType, true);
  slot.boxed = true;
  const fnName = keyedHelperName(
    lowerer,
    "%void.thunk",
    `${lowerer.fmt(fnType)}@${loc.file}:${loc.start}`,
  );
  const hasChunk = fnType.params.length > 0;
  const chunkType: IrType = hasChunk ? fnType.params[0]! : { kind: "dyn" };
  const chunkParam = { localId: "%thunk.chunk", name: "%thunk.chunk", type: chunkType };
  const captureParam = { localId: slot.id, name: slot.id, type: fnType };
  const call: IrExpr = {
    kind: "callValue",
    callee: { kind: "varRef", localId: slot.id, type: fnType, loc },
    args: hasChunk ? [{ kind: "varRef", localId: chunkParam.localId, type: chunkType, loc }] : [],
    type: fnType.ret,
    loc,
  };
  const lifted: IrFunction = {
    name: fnName,
    sourceName: "<void thunk>",
    params: hasChunk ? [chunkParam] : [],
    returnType: VOID,
    locals: [
      { ...captureParam, id: slot.id, boxed: true, mutable: true },
      ...(hasChunk
        ? [{ id: chunkParam.localId, name: chunkParam.name, type: chunkType, mutable: true }]
        : []),
    ],
    captures: [captureParam],
    body: [
      { kind: "exprStmt", expr: call, loc },
      { kind: "return", value: null, loc },
    ],
    loc,
  };
  // A generic instantiation lowers the same site again with the same key: a
  // listener whose signature does not mention the type parameter shares the
  // helper name, and its body is the same thunk. Register one function per
  // name, asked through the lifted-function index (not a scan of the list).
  if (lowerer.liftedFnNamed(fnName) === undefined) lowerer.liftedFns.push(lifted);
  const thunkType: IrType = { kind: "func", params: hasChunk ? [chunkType] : [], ret: VOID };
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: slot.id, init: value, loc }],
    result: { kind: "closure", fnName, captures: [slot.id], type: thunkType, loc },
    type: thunkType,
    loc,
  };
}
