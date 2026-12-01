import * as ts from "../../ts7/adapter.js";
import { type Lowerer } from "../lowerer.js";
import { locOf } from "../../program.js";
import { BOOL, DYN, F64, type IrExpr, STRING, type SrcLoc } from "../../../ir/ir.js";
import { dynArgumentPack } from "../call-arguments.js";
import { dynUndefinedExpr } from "../../../ir/build.js";
import { lowerOptionalArgument } from "../optional-arguments.js";

const OPERATIONS = [
  "load",
  "store",
  "exchange",
  "compareExchange",
  "add",
  "sub",
  "and",
  "or",
  "xor",
];

/** Familiar integer Atomics over fixed typed storage. Wait queues are keyed
 * by backing allocation and byte offset, so distinct views address one queue. */
export function lowerAtomicsCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  const member = lowerer.stdlibGlobalMember(access, "Atomics");
  if (member === null) return null;
  const loc = locOf(call);
  if (member === "isLockFree") {
    /* Node applies ToNumber to the first argument — a missing argument is
     * undefined — and ignores the rest. Every argument still evaluates once,
     * in source order, and a spread contributes its elements. ToNumber is
     * the checked-dynamic conversion the function-value form uses, so a
     * numeric string, a boolean, null and a valueOf object answer as they do
     * there, and a BigInt throws Node's TypeError. */
    const { stmts, pack } = dynArgumentPack(lowerer, call.arguments.nodes, loc, {});
    const sizeArg = lowerer.declareHiddenLocal("%atomicsSizeArg", DYN);
    stmts.push({
      kind: "varDecl",
      localId: sizeArg.id,
      init: {
        kind: "ternary",
        cond: {
          kind: "bin",
          op: ">",
          left: { kind: "libCall", fn: "dyn.arrLen", args: [pack()], type: F64, loc },
          right: { kind: "numLit", value: 0, type: F64, loc },
          type: BOOL,
          loc,
        },
        then: {
          kind: "libCall",
          fn: "dyn.arrAt",
          args: [pack(), { kind: "numLit", value: 0, type: F64, loc }],
          type: DYN,
          loc,
        },
        else_: dynUndefinedExpr(loc),
        type: DYN,
        loc,
      },
      loc,
    });
    const local = lowerer.declareHiddenLocal("%atomicsSize", F64);
    stmts.push({
      kind: "varDecl",
      localId: local.id,
      init: {
        kind: "libCall",
        fn: "dyn.toNumberCoerce",
        args: [{ kind: "varRef", localId: sizeArg.id, type: DYN, loc }],
        type: F64,
        loc,
      },
      loc,
    });
    const size = (): IrExpr => ({ kind: "varRef", localId: local.id, type: F64, loc });
    const eq = (value: number): IrExpr => ({
      kind: "bin",
      op: "===",
      left: size(),
      right: { kind: "numLit", value, type: F64, loc },
      type: BOOL,
      loc,
    });
    let answer = eq(1);
    for (const value of [2, 4, 8])
      answer = { kind: "logical", op: "||", left: answer, right: eq(value), type: BOOL, loc };
    return { kind: "seqExpr", stmts, result: answer, type: BOOL, loc };
  }
  const operation = OPERATIONS.indexOf(member);
  if (operation < 0 && member !== "wait" && member !== "notify") {
    lowerer.noLowering(
      `Atomics.${member}`,
      call,
      "use integer load, store, exchange, compareExchange, add, sub, and, or, xor, wait or notify",
      lowerer.checker.getSymbolAtLocation(access.name),
    );
  }
  const minimum =
    member === "wait"
      ? 3
      : member === "notify" || member === "load"
        ? 2
        : member === "compareExchange"
          ? 4
          : 3;
  const maximum = member === "wait" ? 4 : member === "notify" ? 3 : minimum;
  if (
    call.arguments.nodes.length < minimum ||
    call.arguments.nodes.length > maximum ||
    call.arguments.nodes.some(ts.isSpreadElement)
  ) {
    lowerer.noLowering(
      `Atomics.${member} arguments`,
      call,
      `use ${minimum}${maximum > minimum ? `–${maximum}` : ""} arguments`,
    );
  }
  const source = call.arguments.nodes[0]!;
  // Generic constraints can remain unions in the checker while this body
  // has a concrete typed-array binding. Validate the actual lowered storage.
  const array = lowerer.lowerExpr(source);
  const type = array.type;
  // An untyped array (a JavaScript `workerData` or field): the runtime
  // checks its kind and throws Node's TypeError for any other value.
  const dynamic = type?.kind === "dyn";
  if (
    !dynamic &&
    (type?.kind !== "bytes" ||
      !["i8", "u8", "i16", "u16", "i32", "u32"].includes(type.elem) ||
      ((member === "wait" || member === "notify") && type.elem !== "i32"))
  ) {
    lowerer.noLowering(
      `Atomics.${member} over this array`,
      source,
      member === "wait" || member === "notify"
        ? "use an Int32Array"
        : "use an 8-, 16-, or 32-bit integer typed array",
    );
  }
  const number = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
  const arg = (index: number, fallback: number): IrExpr =>
    call.arguments.nodes[index]
      ? lowerOptionalArgument(lowerer, call.arguments.nodes[index]!, F64, number(fallback))
      : number(fallback);
  const index = arg(1, 0);
  if (member === "wait")
    return {
      kind: "libCall",
      fn: dynamic ? "atomics.waitDyn" : "atomics.wait",
      args: [array, index, arg(2, 0), arg(3, Infinity)],
      type: STRING,
      loc,
    };
  if (member === "notify")
    return {
      kind: "libCall",
      fn: dynamic ? "atomics.notifyDyn" : "atomics.notify",
      args: [array, index, arg(2, Infinity)],
      type: F64,
      loc,
    };
  return {
    kind: "libCall",
    fn: dynamic ? "atomics.opDyn" : "atomics.op",
    args: [array, index, arg(2, 0), arg(3, 0), number(operation)],
    type: F64,
    loc,
  };
}

/** The Atomics members with untyped forms, as function values: each
 * argument converts with ToNumber, and a missing notify count or wait
 * timeout is Infinity, as in the call form. Null for waitAsync and pause,
 * which have no lowering. */
export function atomicsMemberValue(lowerer: Lowerer, member: string, loc: SrcLoc): IrExpr | null {
  if (member === "isLockFree") {
    const name = "%builtin.Atomics.isLockFree";
    if (lowerer.liftedFnNamed(name) === undefined) {
      /* ToNumber runs once: the argument's valueOf is observable, and the
       * comparisons below test the converted value, not a fresh conversion
       * of the argument each time. */
      const sizeLocal = { id: "size.0", name: "size", type: F64, mutable: false };
      const size = (): IrExpr => ({ kind: "varRef", localId: sizeLocal.id, type: F64, loc });
      const eq = (value: number): IrExpr => ({
        kind: "bin",
        op: "===",
        left: size(),
        right: { kind: "numLit", value, type: F64, loc },
        type: BOOL,
        loc,
      });
      let answer = eq(1);
      for (const value of [2, 4, 8])
        answer = { kind: "logical", op: "||", left: answer, right: eq(value), type: BOOL, loc };
      lowerer.liftedFns.push({
        name,
        params: [{ localId: "p.0", name: "p0", type: DYN }],
        returnType: BOOL,
        locals: [{ id: "p.0", name: "p0", type: DYN, mutable: false }, sizeLocal],
        body: [
          {
            kind: "varDecl",
            localId: sizeLocal.id,
            init: {
              kind: "libCall",
              fn: "dyn.toNumberCoerce",
              args: [{ kind: "varRef", localId: "p.0", type: DYN, loc }],
              type: F64,
              loc,
            },
            loc,
          },
          { kind: "return", value: answer, loc },
        ],
        loc,
      });
    }
    return {
      kind: "closure",
      fnName: name,
      captures: [],
      type: { kind: "func", params: [DYN], ret: BOOL },
      loc,
    };
  }
  const operation = OPERATIONS.indexOf(member);
  if (operation < 0 && member !== "wait" && member !== "notify") return null;
  // Node's length: the parameters each member declares.
  const count = member === "load" ? 2 : member === "wait" || member === "compareExchange" ? 4 : 3;
  const name = `%builtin.Atomics.${member}`;
  const params = Array.from({ length: count }, (_, index) => ({
    localId: `p.${index}`,
    name: `p${index}`,
    type: DYN,
  }));
  const ret = member === "wait" ? STRING : F64;
  if (lowerer.liftedFnNamed(name) === undefined) {
    const number = (index: number): IrExpr => ({
      kind: "libCall",
      fn: "dyn.toNumberCoerce",
      args: [{ kind: "varRef", localId: `p.${index}`, type: DYN, loc }],
      type: F64,
      loc,
    });
    const orInfinity = (index: number): IrExpr => ({
      kind: "ternary",
      cond: {
        kind: "dynTest",
        test: "undefined",
        value: { kind: "varRef", localId: `p.${index}`, type: DYN, loc },
        type: BOOL,
        loc,
      },
      then: { kind: "numLit", value: Infinity, type: F64, loc },
      else_: number(index),
      type: F64,
      loc,
    });
    const array: IrExpr = { kind: "varRef", localId: "p.0", type: DYN, loc };
    const value: IrExpr =
      member === "wait"
        ? {
            kind: "libCall",
            fn: "atomics.waitDyn",
            args: [array, number(1), number(2), orInfinity(3)],
            type: STRING,
            loc,
          }
        : member === "notify"
          ? {
              kind: "libCall",
              fn: "atomics.notifyDyn",
              args: [array, number(1), orInfinity(2)],
              type: F64,
              loc,
            }
          : {
              kind: "libCall",
              fn: "atomics.opDyn",
              args: [
                array,
                number(1),
                count > 2 ? number(2) : { kind: "numLit", value: 0, type: F64, loc },
                count > 3 ? number(3) : { kind: "numLit", value: 0, type: F64, loc },
                { kind: "numLit", value: operation, type: F64, loc },
              ],
              type: F64,
              loc,
            };
    lowerer.liftedFns.push({
      name,
      params,
      returnType: ret,
      locals: params.map((p) => ({ id: p.localId, name: p.name, type: p.type, mutable: false })),
      body: [{ kind: "return", value, loc }],
      loc,
    });
  }
  return {
    kind: "closure",
    fnName: name,
    captures: [],
    type: { kind: "func", params: params.map((p) => p.type), ret },
    loc,
  };
}
