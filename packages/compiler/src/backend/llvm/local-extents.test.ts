import { expect, test } from "vitest";
import { BOOL, F64, arrayOf, type IrExpr, type IrStmt, type IrType } from "../../ir/ir.js";
import {
  lastUseRead,
  movedLastUseRead,
  movedReturnRead,
  returnMoveReads,
  storedLastUseRead,
} from "./local-extents.js";

const loc = { file: "extents.ts", start: 0, end: 0 };
const cell: IrType = { kind: "object", className: "Cell" };
const cells = arrayOf(cell);
const ref = (localId: string, type: IrType = cell): IrExpr => ({
  kind: "varRef",
  localId,
  type,
  loc,
});
const decl = (localId: string, init: IrExpr): IrStmt => ({ kind: "varDecl", localId, init, loc });
const push = (arr: string, value: IrExpr): IrStmt => ({
  kind: "exprStmt",
  expr: {
    kind: "arrIntrinsic",
    method: "push",
    receiver: ref(arr, cells),
    args: [value],
    type: F64,
    loc,
  },
  loc,
});
const field = (obj: string, name: string): IrExpr => ({
  kind: "fieldGet",
  obj: ref(obj),
  className: "Cell",
  field: name,
  type: cell,
  loc,
});
const use = (value: IrExpr): IrStmt => ({
  kind: "exprStmt",
  expr: { kind: "call", callee: "use", args: [value], type: F64, loc },
  loc,
});
const fresh: IrExpr = { kind: "new", className: "Cell", args: [], type: cell, loc };

test("the only read in the last statement of a binding's extent moves", () => {
  const read = ref("row");
  const stmts = [decl("row", fresh), use(field("row", "next")), push("out", read)];
  expect(lastUseRead(stmts, 0, "row")).toBe(read);
  expect(storedLastUseRead(stmts, 0, "row")).toBe(read);
  // A call argument is a last use but not a store.
  const arg = ref("row");
  const called = [decl("row", fresh), use(arg)];
  expect(lastUseRead(called, 0, "row")).toBe(arg);
  expect(storedLastUseRead(called, 0, "row")).toBeNull();
});

test("a derived alias extends the extent past the move", () => {
  const stmts = [decl("row", fresh), decl("next", field("row", "next")), push("out", ref("row"))];
  // The alias is never mentioned later: the push is still the last use.
  expect(lastUseRead(stmts, 0, "row")).not.toBeNull();
  stmts.push(use(ref("next")));
  expect(lastUseRead(stmts, 0, "row")).toBeNull();
});

test("repeated reads, loops and try statements keep the reference", () => {
  const twice: IrStmt[] = [
    decl("row", fresh),
    {
      kind: "exprStmt",
      expr: { kind: "call", callee: "pair", args: [ref("row"), ref("row")], type: F64, loc },
      loc,
    },
  ];
  expect(lastUseRead(twice, 0, "row")).toBeNull();
  const looped: IrStmt[] = [
    decl("row", fresh),
    {
      kind: "while",
      cond: { kind: "boolLit", value: true, type: BOOL, loc },
      body: [push("out", ref("row"))],
      loc,
    },
  ];
  expect(lastUseRead(looped, 0, "row")).toBeNull();
});

const union: IrType = { kind: "union", unionId: "u" };
const wrapped = (value: IrExpr): IrExpr => ({
  kind: "unionWrap",
  unionId: "u",
  tag: 1,
  value,
  type: union,
  loc,
});
const set = (value: IrExpr): IrStmt => ({
  kind: "arraySet",
  arr: ref("out", arrayOf(union)),
  index: { kind: "numLit", value: 0, type: F64, loc },
  value,
  loc,
});

test("a store through a union wrap keeps the read countable", () => {
  // `out[0] = row!` wraps the reference into a nullable union: the wrap
  // moves the payload, so the store still moves the binding.
  const read = ref("row");
  const stmts = [decl("row", fresh), set(wrapped(read))];
  expect(storedLastUseRead(stmts, 0, "row")).toBe(read);
});

test("a store through an identity union retype keeps the read countable", () => {
  // `out[0] = row as Cell | null` retypes the same pointer in place.
  const read = ref("row", union);
  const retyped: IrExpr = {
    kind: "unionRetype",
    fromId: "u",
    unionId: "v",
    tags: [0, 1],
    value: read,
    type: union,
    loc,
  };
  const stmts = [decl("row", fresh), set(retyped)];
  expect(storedLastUseRead(stmts, 0, "row")).toBe(read);
});

test("a tag test beside the consuming read blocks the move", () => {
  const isTag = (value: IrExpr): IrExpr => ({
    kind: "unionIsTag",
    unionId: "u",
    tag: 1,
    negated: false,
    value,
    type: BOOL,
    loc,
  });
  const then = ref("row");
  const ternary = (else_: IrExpr): IrExpr => ({
    kind: "ternary",
    cond: isTag(ref("row", union)),
    then,
    else_,
    type: cell,
    loc,
  });
  const once = [decl("row", fresh), push("out", ternary(fresh))];
  // The condition's tag test and the arm's value read are two reads: the
  // test would reload the slot a move had cleared on some evaluation
  // orders, so no move is allowed.
  expect(lastUseRead(once, 0, "row")).toBeNull();
  const twice = [decl("row", fresh), push("out", ternary(ref("row")))];
  expect(lastUseRead(twice, 0, "row")).toBeNull();
});

test("a later field's tag test blocks the store move", () => {
  // `{ first: row, same: row === null }`: storing the first field moves the
  // reference, then the second field's test would reload the cleared slot.
  const isTag = (value: IrExpr): IrExpr => ({
    kind: "unionIsTag",
    unionId: "u",
    tag: 1,
    negated: false,
    value,
    type: BOOL,
    loc,
  });
  const lit: IrExpr = {
    kind: "recordLit",
    fields: [
      { name: "first", value: wrapped(ref("row")) },
      { name: "same", value: isTag(ref("row", union)) },
    ],
    type: cell,
    loc,
  };
  const stmts = [decl("row", fresh), use(lit)];
  expect(lastUseRead(stmts, 0, "row")).toBeNull();
  expect(storedLastUseRead(stmts, 0, "row")).toBeNull();
});

test("a return through an identity union retype moves the binding", () => {
  const read = ref("row", union);
  const retyped: IrExpr = {
    kind: "unionRetype",
    fromId: "u",
    unionId: "v",
    tags: [0, 1],
    value: read,
    type: union,
    loc,
  };
  const stmts = [decl("row", fresh), { kind: "return" as const, value: retyped, loc }];
  expect(movedReturnRead(stmts, 0, "row")).toBe(read);
  expect(movedLastUseRead(stmts, 0, "row")).toBe(read);
});

test("a return inside a try keeps the binding for its finally", () => {
  const read = ref("row", union);
  const stmts = [
    decl("row", fresh),
    {
      kind: "tryCatch" as const,
      tryBody: [{ kind: "return" as const, value: read, loc }],
      catchBody: null,
      catchLocalId: null,
      finallyBody: [use(ref("row"))],
      loc,
    },
  ];
  // The finally runs after the return value is evaluated and can read the
  // binding, so a return inside a try is never a move.
  expect(returnMoveReads(stmts, "row")).toEqual([]);
  expect(movedLastUseRead(stmts, 0, "row")).toBeNull();
});

test("parameters count rebound locals as derived only when asked", () => {
  // let n = head; n = n.next; this.head = head; use(n)
  const body: IrStmt[] = [
    decl("n", ref("head")),
    { kind: "assign", localId: "n", value: field("n", "next"), loc },
    push("out", ref("head")),
    use(ref("n")),
  ];
  // `n` is assigned, so the declaration alone does not derive it...
  expect(lastUseRead(body, -1, "head")).not.toBeNull();
  // ...but a walk could borrow from the parameter through it.
  expect(lastUseRead(body, -1, "head", true)).toBeNull();
});
