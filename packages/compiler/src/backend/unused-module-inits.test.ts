import { expect, test } from "vitest";
import {
  BOOL,
  F64,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../ir/ir.js";
import { dropUnusedModuleInitializers } from "./unused-module-inits.js";

const at = (file: string) => ({ file, start: 0, end: 1 });
const num = (value: number, file = "program.ts"): IrExpr => ({
  kind: "numLit",
  value,
  type: F64,
  loc: at(file),
});
const ref = (localId: string, file = "program.ts", type: IrType = F64): IrExpr => ({
  kind: "varRef",
  localId,
  type,
  loc: at(file),
});
const assign = (localId: string, value: IrExpr, file = "program.ts"): IrStmt => ({
  kind: "assign",
  localId,
  value,
  loc: at(file),
});
const call = (callee: string, file = "program.ts"): IrExpr => ({
  kind: "call",
  callee,
  args: [],
  type: VOID,
  loc: at(file),
});
const run = (callee: string, file = "program.ts"): IrStmt => ({
  kind: "exprStmt",
  expr: call(callee, file),
  loc: at(file),
});
const when = (cond: IrExpr, then: IrStmt[]): IrStmt => ({
  kind: "if",
  cond,
  then,
  else_: null,
  loc: at("program.ts"),
});
const fn = (name: string, file: string, body: IrStmt[], ret: IrType = VOID): IrFunction => ({
  name,
  params: [],
  returnType: ret,
  locals: [],
  body,
  loc: at(file),
});
const global = (id: string, file: string | null, type: IrType = F64): IrGlobal => ({
  id,
  name: id.slice(id.lastIndexOf(".") + 1),
  type,
  mutable: true,
  ...(file === null ? {} : { source: { loc: at(file), scope: at(file) } }),
});
const loaded = (n: number): string => `%g.m${n}.%loaded`;
const init = (n: number, file: string, deps: number[], body: IrStmt[]): IrFunction =>
  fn(`%init.${n}`, file, [
    when(ref(loaded(n), file, BOOL), [{ kind: "return", value: null, loc: at(file) }]),
    assign(loaded(n), { kind: "boolLit", value: true, type: BOOL, loc: at(file) }, file),
    ...deps.map((dep) => run(`%init.${dep}`, file)),
    ...body,
  ]);
const main = (body: IrStmt[]): IrFunction => fn("%main", "entry.ts", body);

const unusedModule = (): IrModule => ({
  irVersion: 17,
  sourceFile: "entry.ts",
  entry: "%main",
  functions: [
    main([
      run("%init.0", "entry.ts"),
      {
        kind: "exprStmt",
        expr: call("%m3.used", "entry.ts"),
        loc: at("entry.ts"),
      },
    ]),
    fn("%init.0", "entry.ts", [run("%init.1", "entry.ts")]),
    init(1, "barrel.ts", [2, 3], []),
    init(2, "unused.ts", [], [assign("%g.m2.state", num(3, "unused.ts"), "unused.ts")]),
    init(3, "used.ts", [], []),
    fn(
      "%m3.used",
      "used.ts",
      [{ kind: "return", value: num(7, "used.ts"), loc: at("used.ts") }],
      F64,
    ),
  ],
  globals: [
    global(loaded(1), null, BOOL),
    global(loaded(2), null, BOOL),
    global(loaded(3), null, BOOL),
    global("%g.m2.state", "unused.ts"),
    global("%g.m3.value", "used.ts"),
  ],
});

test("an unread module initializer is dropped with its guard and globals", () => {
  const mod = dropUnusedModuleInitializers(unusedModule());
  expect(mod.functions.map((f) => f.name)).not.toContain("%init.2");
  expect(mod.functions.map((f) => f.name)).toContain("%init.3");
  expect(mod.globals?.map((g) => g.id)).not.toContain("%g.m2.%loaded");
  expect(mod.globals?.map((g) => g.id)).not.toContain("%g.m2.state");
  expect(mod.globals?.map((g) => g.id)).toContain("%g.m3.%loaded");
  // The barrel's load of the dropped module becomes the dropped module's
  // own loads, in place: none here.
  const barrel = mod.functions.find((f) => f.name === "%init.1")!;
  expect(
    barrel.body.filter((s) => s.kind === "exprStmt").map((s) => (s as { expr: IrExpr }).expr),
  ).toMatchObject([{ kind: "call", callee: "%init.3" }]);
});

test("a module another module reads keeps its initializer", () => {
  const mod = unusedModule();
  mod.functions.push(
    fn("%m1.read", "barrel.ts", [
      { kind: "return", value: ref("%g.m2.state", "barrel.ts"), loc: at("barrel.ts") },
    ]),
  );
  mod.functions[2] = init(1, "barrel.ts", [2, 3], [run("%m1.read", "barrel.ts")]);
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
  expect(out.globals?.map((g) => g.id)).toContain("%g.m2.state");
});

test("a module whose top level calls out keeps its initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "console.log",
          args: [num(1, "unused.ts")],
          type: VOID,
          loc: at("unused.ts"),
        },
        loc: at("unused.ts"),
      },
    ],
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("a module whose top level writes another module's global keeps its initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [assign("%g.m3.value", num(9, "unused.ts"), "unused.ts")],
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("a write through a foreign object keeps the initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      {
        kind: "recordSet",
        obj: ref("%g.m3.value", "unused.ts"),
        shapeId: "r1",
        field: "x",
        value: num(1, "unused.ts"),
        loc: at("unused.ts"),
      },
    ],
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("an arrIntrinsic mutation of a foreign array keeps the initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      {
        kind: "exprStmt",
        expr: {
          kind: "arrIntrinsic",
          method: "push",
          receiver: ref("%g.m3.value", "unused.ts"),
          args: [num(1, "unused.ts")],
          type: VOID,
          loc: at("unused.ts"),
        },
        loc: at("unused.ts"),
      },
    ],
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("a module that declares a class keeps its initializer", () => {
  const mod = unusedModule();
  mod.classes = [{ name: "%m2.C", fields: [], loc: at("unused.ts") }];
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("a closure whose body calls out keeps the initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      assign(
        "%g.m2.state",
        {
          kind: "closure",
          fnName: "%m2.make",
          captures: [],
          type: { kind: "func", params: [], ret: F64 },
          loc: at("unused.ts"),
        },
        "unused.ts",
      ),
    ],
  );
  mod.functions.push(
    fn(
      "%m2.make",
      "unused.ts",
      [{ kind: "return", value: call("%m2.effect", "unused.ts"), loc: at("unused.ts") }],
      F64,
    ),
    fn(
      "%m2.effect",
      "unused.ts",
      [
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "console.log",
            args: [num(1, "unused.ts")],
            type: VOID,
            loc: at("unused.ts"),
          },
          loc: at("unused.ts"),
        },
        { kind: "return", value: num(2, "unused.ts"), loc: at("unused.ts") },
      ],
      F64,
    ),
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("a regex match on a foreign regex keeps the initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      assign(
        "%g.m2.state",
        {
          kind: "regexIntrinsic",
          method: "test",
          receiver: ref("%g.m3.value", "unused.ts"),
          args: [{ kind: "strLit", value: "a", type: { kind: "string" }, loc: at("unused.ts") }],
          type: BOOL,
          loc: at("unused.ts"),
        },
        "unused.ts",
      ),
    ],
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("dropped loads are spliced through to the retained callers", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [4],
    [assign("%g.m2.state", num(3, "unused.ts"), "unused.ts")],
  );
  mod.functions.push(init(4, "leaf.ts", [], []));
  mod.globals?.push(global(loaded(4), null, BOOL));
  mod.functions.push(fn("%m4.used", "leaf.ts", [], VOID));
  mod.functions[0] = main([
    run("%init.0", "entry.ts"),
    { kind: "exprStmt", expr: call("%m3.used", "entry.ts"), loc: at("entry.ts") },
    { kind: "exprStmt", expr: call("%m4.used", "entry.ts"), loc: at("entry.ts") },
  ]);
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).not.toContain("%init.2");
  const barrel = out.functions.find((f) => f.name === "%init.1")!;
  expect(
    barrel.body.filter((s) => s.kind === "exprStmt").map((s) => (s as { expr: IrExpr }).expr),
  ).toMatchObject([
    { kind: "call", callee: "%init.4" },
    { kind: "call", callee: "%init.3" },
  ]);
});

test("a module a function loads implicitly keeps its initializer", () => {
  const mod = unusedModule();
  mod.functions.push(
    fn("%m1.load", "barrel.ts", [
      { kind: "return", value: call("%init.2", "barrel.ts"), loc: at("barrel.ts") },
    ]),
  );
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("an initializer on an import cycle keeps its place", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [3],
    [assign("%g.m2.state", num(3, "unused.ts"), "unused.ts")],
  );
  mod.functions[4] = init(3, "used.ts", [2], [assign("%g.m3.value", num(4, "used.ts"), "used.ts")]);
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
});

test("nothing changes when every module is used", () => {
  const mod = unusedModule();
  // The entry reads the middle module's state too, and calls the last
  // module's function, so both of their initializers are needed.
  mod.functions[0] = main([
    run("%init.0", "entry.ts"),
    { kind: "exprStmt", expr: call("%m1.read", "entry.ts"), loc: at("entry.ts") },
    { kind: "exprStmt", expr: call("%m3.used", "entry.ts"), loc: at("entry.ts") },
  ]);
  mod.functions.push(
    fn("%m1.read", "barrel.ts", [
      { kind: "return", value: ref("%g.m2.state", "barrel.ts"), loc: at("barrel.ts") },
    ]),
  );
  expect(dropUnusedModuleInitializers(mod)).toBe(mod);
});
