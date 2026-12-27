import { expect, test } from "vitest";
import {
  BOOL,
  F64,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "reads.ts", start: 0, end: 0 };
const u8s: IrType = { kind: "bytes", elem: "u8" };
const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
const ref = (localId: string, type: IrType = F64): IrExpr => ({
  kind: "varRef",
  localId,
  type,
  loc,
});
const bin = (op: string, left: IrExpr, right: IrExpr): IrExpr =>
  ({ kind: "bin", op, left, right, type: F64, loc }) as IrExpr;
const get = (receiver: IrExpr, index: IrExpr): IrExpr => ({
  kind: "bytesIntrinsic",
  method: "get",
  receiver,
  args: [index],
  invalidNaN: true,
  type: F64,
  loc,
});
const set = (arr: IrExpr, index: IrExpr, value: IrExpr): IrStmt => ({
  kind: "bytesSet",
  arr,
  index,
  value,
  loc,
});
const length = (receiver: IrExpr): IrExpr => ({
  kind: "bytesIntrinsic",
  method: "length",
  receiver,
  args: [],
  type: F64,
  loc,
});
const local = (id: string, type: IrType, mutable = false): IrLocal => ({
  id,
  name: id,
  type,
  mutable,
});

function fn(body: IrStmt[]): IrFunction {
  return {
    name: "kernel",
    params: [
      { localId: "out", name: "out", type: u8s },
      { localId: "src", name: "src", type: u8s },
      { localId: "k", name: "k", type: F64 },
    ],
    returnType: VOID,
    locals: [
      local("out", u8s),
      local("src", u8s),
      local("k", F64),
      local("i", F64, true),
      local("v", F64),
    ],
    body,
    loc,
  };
}

/** `for (let i = 0; i < src.length; i++) { const v = src[index]; out[i] = v % 16 }` */
function scanLoop(index: IrExpr): IrStmt & { kind: "for" } {
  return {
    kind: "for",
    init: { kind: "varDecl", localId: "i", init: num(0), loc },
    cond: { kind: "bin", op: "<", left: ref("i"), right: length(ref("src", u8s)), type: BOOL, loc },
    update: { kind: "assign", localId: "i", value: bin("+", ref("i"), num(1)), loc },
    body: [
      { kind: "varDecl", localId: "v", init: get(ref("src", u8s), index), loc },
      set(ref("out", u8s), ref("i"), bin("%", ref("v"), num(16))),
    ],
    loc,
  };
}

function body(kernel: IrFunction): string {
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      kernel,
    ],
  };
  return /^define internal [^\n]*@sc_bf_kernel[^]*?^}/m.exec(emitLlvmModule(mod))![0];
}

test("a statically in-bounds scan read stays an integer", () => {
  const emitted = body(fn([scanLoop(ref("i"))]));
  // The read returns its u8 as an integer view and its index takes no
  // bounds branch, so nothing freezes a double back into an integer.
  expect(emitted).not.toContain("freeze");
  expect(emitted).not.toContain("fcmp oeq");
});

test("an unproven read keeps its NaN arm", () => {
  const emitted = body(fn([scanLoop(bin("+", ref("i"), ref("k")))]));
  // `i + k` may leave the array: the read keeps the invalid block and the
  // NaN select that makes it undefined's number.
  expect(emitted).toContain("bytes.read.invalid");
  expect(emitted).toMatch(/select i1 %\S+, double %\S+, double 0x7FF8000000000000/);
});
