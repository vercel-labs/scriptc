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

/** A loop whose divisor is a loop-private local the guard proves, updated in
 * expression position: `let d = (v % 15) + 1; const previous = --d;` or the
 * same with `d--`. The update yields the old value and stores the shifted one
 * (postfix), or yields and stores the shifted one (prefix). */
function updatedDivisor(prefix: boolean) {
  const loop: IrStmt & { kind: "for" } = {
    kind: "for",
    init: { kind: "varDecl", localId: "i", init: num(0), loc },
    cond: { kind: "bin", op: "<", left: ref("i"), right: num(64), type: BOOL, loc },
    update: { kind: "assign", localId: "i", value: bin("+", ref("i"), num(1)), loc },
    body: [
      { kind: "varDecl", localId: "v", init: get(ref("src", u8s), ref("i")), loc },
      { kind: "varDecl", localId: "d", init: bin("+", bin("%", ref("v"), num(15)), num(1)), loc },
      {
        kind: "varDecl",
        localId: "previous",
        init: { kind: "incDec", op: "-", prefix, localId: "d", type: F64, loc },
        loc,
      },
      {
        kind: "varDecl",
        localId: "q",
        init: bin("%", num(1000), ref("d")),
        loc,
      },
    ],
    loc,
  };
  const fn: IrFunction = {
    name: "divisor",
    params: [{ localId: "src", name: "src", type: u8s }],
    returnType: VOID,
    locals: [
      local("src", u8s),
      local("i", F64, true),
      local("v", F64),
      local("d", F64, true),
      local("previous", F64),
      local("q", F64),
    ],
    body: [loop],
    loc,
  };
  const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges;
  return findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
}

test("a postfix update proves the value it stores, not the one it yields", () => {
  // `const previous = d--` hands back d but stores d - 1, so d can be zero
  // after it: a range that kept the yielded [1,15] would tell the remainder
  // its divisor is never zero and divide unchecked (x % 0 is NaN in Node).
  expect(updatedDivisor(false).locals.get("d")?.range).toEqual({ min: 0, max: 15 });
});

test("a prefix update stores the range it yields", () => {
  // `--d` yields and stores d - 1, so the range needs no second shift: one
  // taken off it again would claim the local holds -1.
  expect(updatedDivisor(true).locals.get("d")?.range).toEqual({ min: 0, max: 15 });
});

test("a postfix update that leaves the signed window promotes the local as unsigned", () => {
  // The local holds only 2^31 - 1, but `d++` stores 2^31: a signed i32 slot
  // cannot hold every value the write produces, whatever the update yields.
  const loop: IrStmt & { kind: "for" } = {
    kind: "for",
    init: { kind: "varDecl", localId: "i", init: num(0), loc },
    cond: { kind: "bin", op: "<", left: ref("i"), right: num(64), type: BOOL, loc },
    update: { kind: "assign", localId: "i", value: bin("+", ref("i"), num(1)), loc },
    body: [
      { kind: "varDecl", localId: "d", init: num(2147483647), loc },
      {
        kind: "varDecl",
        localId: "previous",
        init: { kind: "incDec", op: "+", prefix: false, localId: "d", type: F64, loc },
        loc,
      },
    ],
    loc,
  };
  const fn: IrFunction = {
    name: "window",
    params: [],
    returnType: VOID,
    locals: [local("i", F64, true), local("d", F64, true), local("previous", F64)],
    body: [loop],
    loc,
  };
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, undefined).ranges;
  const found = findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  // 2^31 fits a uint32 slot, so the local keeps one, but never the signed
  // int32 slot whose range stops at 2^31 - 1.
  expect(found.locals.get("d")).toEqual({
    signed: false,
    range: { min: 2147483647, max: 2147483648 },
  });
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

/** Ways the rest of the function reaches a binding a loop body declares, each
 * an expression outside the loop: the fast copy keeps the value in an i32 slot
 * of its own, so the double the rest of the function reads would never be
 * written. `outside` scans the whole function for exactly these reads. */
function outsideReads(): { name: string; statement: IrStmt; extraLocals: IrLocal[] }[] {
  const cond: IrExpr = { kind: "boolLit", value: true, type: BOOL, loc };
  return [
    {
      name: "ternary",
      extraLocals: [],
      statement: {
        kind: "exprStmt",
        expr: { kind: "ternary", cond, then: ref("v"), else_: num(0), type: F64, loc } as IrExpr,
        loc,
      },
    },
    {
      name: "comma expression",
      extraLocals: [],
      statement: {
        kind: "exprStmt",
        expr: { kind: "seqExpr", stmts: [], result: ref("v"), type: F64, loc } as IrExpr,
        loc,
      },
    },
    {
      name: "logical operand",
      extraLocals: [],
      statement: {
        kind: "exprStmt",
        expr: { kind: "logical", op: "||", left: ref("v"), right: num(0), type: F64, loc },
        loc,
      },
    },
    {
      name: "switch case",
      extraLocals: [],
      statement: {
        kind: "switch",
        disc: num(0),
        cases: [{ test: null, body: [{ kind: "exprStmt", expr: ref("v"), loc }] }],
        loc,
      } as IrStmt,
    },
    {
      name: "catch body",
      extraLocals: [local("caughtValue", F64)],
      statement: {
        kind: "tryCatch",
        tryBody: [],
        catchLocalId: "caughtValue",
        catchBody: [{ kind: "exprStmt", expr: ref("v"), loc }],
        finallyBody: null,
        loc,
      } as IrStmt,
    },
    {
      name: "default parameter",
      extraLocals: [local("param", F64, true)],
      statement: {
        kind: "if",
        cond: { kind: "bin", op: "===", left: ref("param"), right: num(0), type: BOOL, loc },
        then: [{ kind: "assign", localId: "param", value: ref("v"), loc }],
        else_: null,
        loc,
      },
    },
    {
      name: "do-while condition",
      extraLocals: [],
      statement: { kind: "doWhile", body: [], cond: ref("v"), loc },
    },
  ];
}

for (const { name, statement, extraLocals } of outsideReads())
  test(`a loop binding read in an outside ${name} keeps its double`, () => {
    const { fn, loop } = kernel();
    fn.body.push(statement);
    for (const extra of extraLocals) fn.locals.push(extra);
    const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
    const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges;
    const found = findLoopInt32Locals(
      loop,
      fn.body,
      new Map(fn.locals.map((l) => [l.id, l])),
      ranges,
      new Set(),
    );
    expect(found.locals.has("v")).toBe(false);
  });

test("a read before the loop, on a path that skips the body, keeps the double", () => {
  // `let d; if (flag) d = 1; for (…) { d = … }` shape: the statement above the
  // loop reads the binding, so the fast copy's slot would leave that read
  // with a double nothing wrote.
  const { fn, loop } = kernel();
  const before: IrStmt = {
    kind: "if",
    cond: { kind: "boolLit", value: true, type: BOOL, loc },
    then: [{ kind: "exprStmt", expr: ref("v"), loc }],
    else_: null,
    loc,
  };
  fn.body.unshift(before);
  const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges;
  const found = findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  expect(found.locals.has("v")).toBe(false);
});

test("a closure capture keeps the binding's double", () => {
  // A capture is boxed, which the promotion already rejects: the box holds the
  // value the rest of the function reads, not the fast copy's slot.
  const { fn, loop } = kernel();
  const v = fn.locals.find((l) => l.id === "v")!;
  fn.locals[fn.locals.indexOf(v)] = { ...v, boxed: true };
  const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges;
  const found = findLoopInt32Locals(
    loop,
    fn.body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  expect(found.locals.has("v")).toBe(false);
});

test("a later loop reusing the name does not touch the first loop's binding", () => {
  const { fn, loop } = kernel();
  const later: IrStmt & { kind: "for" } = {
    kind: "for",
    init: { kind: "varDecl", localId: "j", init: num(0), loc },
    cond: { kind: "bin", op: "<", left: ref("j"), right: num(8), type: BOOL, loc },
    update: { kind: "assign", localId: "j", value: bin("+", ref("j"), num(1)), loc },
    body: [{ kind: "varDecl", localId: "v2", init: num(3), loc }],
    loc,
  };
  fn.body.push(later);
  fn.locals.push(local("j", F64, true), { ...local("v2", F64), name: "v" });
  const read = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([read])).ranges;
  const locals = new Map(fn.locals.map((l) => [l.id, l]));
  const found = findLoopInt32Locals(loop, fn.body, locals, ranges, new Set());
  expect(found.locals.has("v")).toBe(true);
  const second = findLoopInt32Locals(later, fn.body, locals, ranges, new Set());
  expect(second.locals.has("v2")).toBe(true);
});

test("a read after a loop in a nested block keeps its local out of the fast copy", () => {
  // { for (let i = 0; i < 64; i++) { const v = src[i]; … } use(v); }
  // The scan must skip the target loop's own subtree and keep walking the
  // block's later statements: returning false at the loop aborted the walk,
  // so `v` looked loop-private and a read answered the unwritten double slot.
  const { fn, loop } = kernel();
  const body: IrStmt[] = [
    { kind: "block", body: [loop, { kind: "exprStmt", expr: ref("v"), loc }], loc },
  ];
  const fact = (loop.body[0] as IrStmt & { kind: "varDecl" }).init!;
  const ranges = analyzeIntegerRangeFacts(fn, {}, undefined, new Set([fact])).ranges;
  const found = findLoopInt32Locals(
    loop,
    body,
    new Map(fn.locals.map((l) => [l.id, l])),
    ranges,
    new Set(),
  );
  expect(found.locals.has("v")).toBe(false);
  // The siblings after the loop are still scanned, so the loop's other
  // proven locals stay eligible.
  expect(found.locals.has("y")).toBe(true);
});
