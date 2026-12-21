import { expect, test } from "vitest";
import {
  BOOL,
  F64,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrLocal,
  type IrStmt,
  type IrType,
} from "../../ir/ir.js";
import { analyzeIntegerRangeFacts } from "../../ir/integer-ranges.js";
import { findLoopInt32Locals } from "./int32-locals.js";

const loc = { file: "locals.ts", start: 0, end: 0 };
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
const local = (id: string, type: IrType, mutable = false): IrLocal => ({
  id,
  name: id,
  type,
  mutable,
});

/** for (let i = 0; i < 64; i++) { const v = src[i]; const y = v % 10; const at = y * 2 + i; table[at] = v } */
function kernel(): { fn: IrFunction; loop: IrStmt & { kind: "for" } } {
  const loop: IrStmt & { kind: "for" } = {
    kind: "for",
    init: { kind: "varDecl", localId: "i", init: num(0), loc },
    cond: { kind: "bin", op: "<", left: ref("i"), right: num(64), type: BOOL, loc },
    update: { kind: "assign", localId: "i", value: bin("+", ref("i"), num(1)), loc },
    body: [
      { kind: "varDecl", localId: "v", init: get(ref("src", u8s), ref("i")), loc },
      { kind: "varDecl", localId: "y", init: bin("%", ref("v"), num(10)), loc },
      { kind: "varDecl", localId: "at", init: bin("+", bin("*", ref("y"), num(2)), ref("i")), loc },
      set(ref("table", u8s), ref("at"), ref("v")),
    ],
    loc,
  };
  const fn: IrFunction = {
    name: "kernel",
    params: [
      { localId: "src", name: "src", type: u8s },
      { localId: "table", name: "table", type: u8s },
    ],
    returnType: VOID,
    locals: [
      local("src", u8s),
      local("table", u8s),
      local("i", F64, true),
      local("v", F64),
      local("y", F64),
      local("at", F64),
    ],
    body: [loop],
    loc,
  };
  return { fn, loop };
}

test("loop-private locals whose writes are proven int32 qualify", () => {
  const { fn, loop } = kernel();
  const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges;
  const found = findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  // The read is in bounds, so `v`, `y` and `at` are all proven integers.
  expect([...found.locals.keys()].sort()).toEqual(["at", "v", "y"]);
  expect([...found.locals.values()].every((l) => l.signed)).toBe(true);
  // The loop header's counter is not private to the copy.
  expect(found.locals.has("i")).toBe(false);
});

test("a local whose writes the ranges do not prove does not qualify", () => {
  const { fn, loop } = kernel();
  const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = new Map(analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges);
  const write = loop.body[1] as IrStmt & { kind: "varDecl" };
  ranges.delete(write.init as IrExpr);
  const found = findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  expect(found.locals.has("y")).toBe(false);
  expect(found.locals.has("v")).toBe(true);
});

test("a write nested in a branch rejects the local it writes", () => {
  // A divisor starts from a constant the ranges prove, then a branch assigns
  // a value they cannot bound (a call's answer). The scan has to reach the
  // nested assignment: missing it would keep the local in an i32 slot and the
  // loop would divide by the unchecked truncation.
  // The analysis has no range for a call's answer, which is the shape a
  // divisor's reassignment takes in a loop the guard does not cover.
  const unknown: IrExpr = {
    kind: "libCall",
    fn: "Math.random",
    args: [],
    type: F64,
    loc,
  } as IrExpr;
  const loop: IrStmt & { kind: "for" } = {
    kind: "for",
    init: { kind: "varDecl", localId: "i", init: num(0), loc },
    cond: { kind: "bin", op: "<", left: ref("i"), right: num(64), type: BOOL, loc },
    update: { kind: "assign", localId: "i", value: bin("+", ref("i"), num(1)), loc },
    body: [
      { kind: "varDecl", localId: "d", init: num(7), loc },
      {
        kind: "if",
        cond: { kind: "bin", op: ">", left: ref("i"), right: num(8), type: BOOL, loc },
        then: [{ kind: "assign", localId: "d", value: unknown, loc }],
        else_: null,
        loc,
      },
      { kind: "varDecl", localId: "q", init: num(3), loc },
    ],
    loc,
  };
  const fn: IrFunction = {
    name: "nested",
    params: [],
    returnType: VOID,
    locals: [local("i", F64, true), local("d", F64, true), local("q", F64)],
    body: [loop],
    loc,
  };
  const ranges = new Map(analyzeIntegerRangeFacts(fn, {}, undefined, undefined).ranges);
  ranges.delete(unknown);
  const found = findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  expect(found.locals.has("d")).toBe(false);
  // The untouched local still qualifies, and the set of allowed writes holds
  // only values a range proves.
  expect(found.locals.has("q")).toBe(true);
  expect([...found.values].some((value) => value === unknown)).toBe(false);
});
