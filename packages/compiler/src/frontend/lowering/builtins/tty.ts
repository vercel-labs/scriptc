/* tty.WriteStream(fd), called without `new` (terminal-size's devTty).
 *
 * Node's WriteStream validates the descriptor (an int32, non-negative;
 * ERR_INVALID_FD otherwise), initializes a TTY over it (ERR_TTY_INIT_FAILED
 * for a descriptor that is not a terminal), then snapshots columns/rows from
 * the window size. The compiled stream value is the runtime's per-fd process
 * stream handle: its isTTY, columns and rows reads go through the same
 * descriptor the constructor did, so a /dev/tty descriptor (usually fd 3+)
 * answers its own geometry rather than stdout's; `.fd` stays undefined, as
 * Node's WriteStream leaves it.
 *
 * The initialization failure is a plain Error carrying ERR_TTY_INIT_FAILED
 * and Node's message; Node's own is a SystemError with errno/syscall/info,
 * which would need a runtime export the ABI keeps closed until launch.
 * Packages catch this error (terminal-size swallows it) or branch on isTTY
 * before constructing. */
import * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { numLit, strLit, varRef } from "../../../ir/build.js";
import {
  BOOL,
  DYN,
  F64,
  type IrExpr,
  type IrStmt,
  STRING,
  type SrcLoc,
  VOID,
} from "../../../ir/ir.js";

const INT32_MAX = 2147483647;

/** A string expression for `prefix + value` over an f64. */
function numberMessage(prefix: string, value: IrExpr, loc: SrcLoc): IrExpr {
  return {
    kind: "strConcat",
    left: strLit(prefix, loc),
    right: {
      kind: "libCall",
      fn: "num.toStringRadixF64",
      args: [value, numLit(10, loc)],
      type: STRING,
      loc,
    },
    type: STRING,
    loc,
  };
}

function throwNodeError(
  lowerer: Lowerer,
  kind: number,
  code: string,
  message: IrExpr,
  loc: SrcLoc,
): IrStmt {
  return {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "error.nodeThrow",
      args: [numLit(kind, loc), strLit(code, loc), message],
      type: VOID,
      loc,
    },
    loc,
  };
}

/** `tty.WriteStream(fd)` in a JavaScript source. */
export function lowerTtyWriteStreamCall(
  lowerer: Lowerer,
  expr: ts.CallExpression,
  loc: SrcLoc,
): IrExpr {
  const args = expr.arguments.nodes;
  if (args.length !== 1 || ts.isSpreadElement(args[0]!)) {
    lowerer.noLowering(
      `tty.WriteStream with ${args.length} arguments`,
      expr,
      "pass one descriptor: tty.WriteStream(fd)",
    );
  }
  const lowered = lowerer.lowerExpr(args[0]!);
  const fdArg: IrExpr =
    lowered.type.kind === "dyn"
      ? { kind: "dynCheck", value: lowered, type: F64, loc }
      : lowerer.coerceInto(args[0]!, lowered, F64);
  const fdLocal = lowerer.declareHiddenLocal("%ttyFd", F64);
  const fd = (): IrExpr => varRef(fdLocal.id, F64, loc);

  // fd >> 0 === fd in Node: an integer in the signed 32-bit range.
  const isInteger = (): IrExpr => ({
    kind: "libCall",
    fn: "number.isInteger",
    args: [fd()],
    type: BOOL,
    loc,
  });
  const atLeastZero: IrExpr = {
    kind: "bin",
    op: ">=",
    left: fd(),
    right: numLit(0, loc),
    type: BOOL,
    loc,
  };
  const atMostMax: IrExpr = {
    kind: "bin",
    op: "<=",
    left: fd(),
    right: numLit(INT32_MAX, loc),
    type: BOOL,
    loc,
  };
  const valid: IrExpr = {
    kind: "logical",
    op: "&&",
    left: isInteger(),
    right: { kind: "logical", op: "&&", left: atLeastZero, right: atMostMax, type: BOOL, loc },
    type: BOOL,
    loc,
  };

  const stmts: IrStmt[] = [
    { kind: "varDecl", localId: fdLocal.id, init: fdArg, loc },
    {
      kind: "if",
      cond: { kind: "unary", op: "!", operand: valid, type: BOOL, loc },
      then: [
        throwNodeError(
          lowerer,
          2, // RangeError
          "ERR_INVALID_FD",
          numberMessage('"fd" must be a positive integer: ', fd(), loc),
          loc,
        ),
      ],
      else_: null,
      loc,
    },
    {
      kind: "if",
      cond: {
        kind: "unary",
        op: "!",
        operand: {
          kind: "libCall",
          fn: "process.isTTY",
          args: [fd()],
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      },
      then: [
        throwNodeError(
          lowerer,
          0, // Error
          "ERR_TTY_INIT_FAILED",
          strLit("TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)", loc),
          loc,
        ),
      ],
      else_: null,
      loc,
    },
  ];
  return {
    kind: "seqExpr",
    stmts,
    result: { kind: "libCall", fn: "process.stdio", args: [fd()], type: DYN, loc },
    type: DYN,
    loc: locOf(expr),
  };
}
