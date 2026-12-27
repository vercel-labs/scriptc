import { expect, test } from "vitest";
import { F64, VOID, type IrStmt } from "./ir.js";
import type { IrFunction, IrModule } from "./ir.js";
import { dropUnusedConstantGlobals } from "./unused-constants.js";

const loc = { file: "unused-constants.ts", start: 0, end: 0 };
const num = (value: number) => ({ loc, kind: "numLit" as const, value, type: F64 });
const ref = (localId: string) => ({ loc, kind: "varRef" as const, localId, type: F64 });
const assign = (localId: string, value: ReturnType<typeof num>): IrStmt => ({
  loc,
  kind: "assign",
  localId,
  value,
});
const emptyBlock: IrStmt = { loc, kind: "block", body: [] };
const guard: IrStmt = {
  loc,
  kind: "if",
  cond: { loc, kind: "varRef", localId: "%g.loaded", type: { kind: "bool" } },
  then: [{ loc, kind: "return", value: null }],
  else_: null,
};
const setGuard: IrStmt = {
  loc,
  kind: "assign",
  localId: "%g.loaded",
  value: { loc, kind: "boolLit", value: true, type: { kind: "bool" } },
};
const fn = (name: string, body: IrStmt[]): IrFunction => ({
  loc,
  name,
  params: [],
  locals: [],
  returnType: VOID,
  body,
});
const global = (id: string) => ({
  id,
  name: id,
  type: F64,
  mutable: false,
  source: { loc, scope: loc },
});
const base = (functions: IrFunction[], globals: NonNullable<IrModule["globals"]>): IrModule => ({
  irVersion: 17,
  sourceFile: "unused-constants.ts",
  entry: "%main",
  functions,
  classes: [],
  records: [],
  unions: [],
  globals,
});

test("an unread primitive const global and its store are dropped", () => {
  const mod = base(
    [
      fn("%init.0", [guard, setGuard, assign("%g.UNUSED", num(42)), emptyBlock]),
      fn("%main", [
        {
          loc,
          kind: "exprStmt",
          expr: { loc, kind: "call", callee: "%init.0", args: [], type: VOID },
        },
      ]),
    ],
    [
      global("%g.UNUSED"),
      { id: "%g.loaded", name: "%loaded", type: { kind: "bool" }, mutable: true },
    ],
  );
  const dropped = dropUnusedConstantGlobals(mod);
  expect(dropped.globals).toEqual([]);
  expect(dropped.functions.map((f) => f.name)).toEqual(["%main"]);
  expect(dropped.functions[0]!.body[0]!.kind).toBe("block");
});

test("a read keeps the global and the initializer", () => {
  const read: IrStmt = { loc, kind: "exprStmt", expr: ref("%g.USED") };
  const mod = base(
    [
      fn("%init.0", [guard, setGuard, assign("%g.USED", num(42))]),
      fn("%main", [
        {
          loc,
          kind: "exprStmt",
          expr: { loc, kind: "call", callee: "%init.0", args: [], type: VOID },
        },
        read,
      ]),
    ],
    [
      global("%g.USED"),
      { id: "%g.loaded", name: "%loaded", type: { kind: "bool" }, mutable: true },
    ],
  );
  expect(dropUnusedConstantGlobals(mod)).toBe(mod);
});

test("a global named by a class symbol field stays", () => {
  const mod = base(
    [fn("%init.0", [guard, setGuard, assign("%g.KEY", num(1))]), fn("%main", [])],
    [global("%g.KEY"), { id: "%g.loaded", name: "%loaded", type: { kind: "bool" }, mutable: true }],
  );
  mod.classes = [
    {
      name: "C",
      fields: [],
      symbolFields: [{ field: "sym", globalId: "%g.KEY" }],
      loc,
    },
  ];
  expect(dropUnusedConstantGlobals(mod)).toBe(mod);
});

test("a store whose value can run keeps the global", () => {
  const call: IrStmt = {
    loc,
    kind: "assign",
    localId: "%g.CALLED",
    value: { loc, kind: "call", callee: "f", args: [], type: F64 },
  };
  const mod = base(
    [fn("%init.0", [guard, setGuard, call]), fn("%main", [])],
    [
      global("%g.CALLED"),
      { id: "%g.loaded", name: "%loaded", type: { kind: "bool" }, mutable: true },
    ],
  );
  const result = dropUnusedConstantGlobals(mod);
  expect(result.globals?.map((g) => g.id)).toContain("%g.CALLED");
});
