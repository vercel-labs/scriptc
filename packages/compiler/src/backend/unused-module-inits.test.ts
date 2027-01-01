import { expect, test } from "vitest";
import {
  BOOL,
  F64,
  STRING,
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

test("a module whose top level is only its loads is dropped and its loads splice", () => {
  const mod = unusedModule();
  // The unread module's body holds nothing but the loads of its imports.
  mod.functions[3] = init(2, "unused.ts", [3], []);
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).not.toContain("%init.2");
  expect(out.globals?.map((g) => g.id)).not.toContain("%g.m2.%loaded");
  // The barrel's load of the dropped module becomes the module's own load,
  // so the dependency still runs where the module did.
  const barrel = out.functions.find((f) => f.name === "%init.1")!;
  const calls = barrel.body
    .filter((s) => s.kind === "exprStmt")
    .map((s) => (s as { expr: IrExpr }).expr);
  expect(calls).toContainEqual(expect.objectContaining({ kind: "call", callee: "%init.3" }));
});

test("an effectful initializer keeps its effect and loses the computations nothing reads", () => {
  const mod = unusedModule();
  const log: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "console.log",
      args: [num(1, "unused.ts")],
      type: VOID,
      loc: at("unused.ts"),
    },
    loc: at("unused.ts"),
  };
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      // A table built through a module-local helper...
      assign("%g.m2.table", call("%m2.build", "unused.ts"), "unused.ts"),
      // ...whose only other reader is this inert store...
      assign("%g.m2.size", ref("%g.m2.table", "unused.ts"), "unused.ts"),
      // ...and an effect that must still run, in its place.
      log,
    ],
  );
  mod.functions.push(
    fn(
      "%m2.build",
      "unused.ts",
      [{ kind: "return", value: num(3, "unused.ts"), loc: at("unused.ts") }],
      F64,
    ),
  );
  mod.globals?.push(global("%g.m2.table", "unused.ts"), global("%g.m2.size", "unused.ts"));
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut).toBeDefined();
  // The effect remains, and only it.
  expect(initOut!.body).toContainEqual(log);
  expect(initOut!.body).not.toContainEqual(expect.objectContaining({ localId: "%g.m2.table" }));
  expect(out.functions.map((f) => f.name)).not.toContain("%m2.build");
  expect(out.globals?.map((g) => g.id)).not.toContain("%g.m2.table");
  expect(out.globals?.map((g) => g.id)).not.toContain("%g.m2.size");
});

test("a mutation of a global aliased from another module stays", () => {
  const mod = unusedModule();
  const bytes: IrType = { kind: "bytes", elem: "u8" };
  // `const buf = imported.shared; buf.fill(42)` — the module-local name is
  // not private storage: it aliases the other module's buffer.
  const fill: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "bytesIntrinsic",
      method: "fillElem",
      receiver: ref("%g.m2.buf", "unused.ts", bytes),
      args: [num(42, "unused.ts")],
      type: bytes,
      loc: at("unused.ts"),
    },
    loc: at("unused.ts"),
  };
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      assign("%g.m2.buf", ref("%g.m1.shared", "unused.ts", bytes), "unused.ts"),
      fill,
      {
        kind: "exprStmt",
        expr: {
          kind: "intrinsic",
          name: "console.log",
          args: [{ kind: "strLit", value: "kept", type: { kind: "string" }, loc: at("unused.ts") }],
          type: VOID,
          loc: at("unused.ts"),
        },
        loc: at("unused.ts"),
      },
    ],
  );
  mod.globals?.push(
    global("%g.m2.buf", "unused.ts", bytes),
    global("%g.m1.shared", "barrel.ts", bytes),
  );
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut).toBeDefined();
  expect(initOut!.body).toContainEqual(fill);
});

test("a registered handler keeps the state it reads later", () => {
  const mod = unusedModule();
  const log: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "intrinsic",
      name: "console.log",
      args: [{ kind: "strLit", value: "kept", type: { kind: "string" }, loc: at("unused.ts") }],
      type: VOID,
      loc: at("unused.ts"),
    },
    loc: at("unused.ts"),
  };
  const register: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: "%m2.register",
      args: [
        {
          kind: "closure",
          fnName: "%m2.handler",
          captures: [],
          type: { kind: "func", params: [], ret: F64 },
          loc: at("unused.ts"),
        },
      ],
      type: VOID,
      loc: at("unused.ts"),
    },
    loc: at("unused.ts"),
  };
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [assign("%g.m2.data", num(3, "unused.ts"), "unused.ts"), register, log],
  );
  // The handler runs after module evaluation and reads the array.
  mod.functions.push(
    fn(
      "%m2.handler",
      "unused.ts",
      [{ kind: "return", value: ref("%g.m2.data", "unused.ts"), loc: at("unused.ts") }],
      F64,
    ),
  );
  mod.globals?.push(global("%g.m2.data", "unused.ts"));
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut).toBeDefined();
  expect(initOut!.body).toContainEqual(expect.objectContaining({ localId: "%g.m2.data" }));
  expect(out.functions.map((f) => f.name)).toContain("%m2.handler");
});

test("a helper that sets a flag a kept handler reads keeps its call", () => {
  const mod = unusedModule();
  const register: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: "%m2.register",
      args: [
        {
          kind: "closure",
          fnName: "%m2.handler",
          captures: [],
          type: { kind: "func", params: [], ret: F64 },
          loc: at("unused.ts"),
        },
      ],
      type: VOID,
      loc: at("unused.ts"),
    },
    loc: at("unused.ts"),
  };
  // The flag is set by a helper, not inline: dropping the call would leave the
  // kept handler reading the uninitialized value.
  mod.functions[3] = init(2, "unused.ts", [], [run("%m2.setFlag", "unused.ts"), register]);
  mod.functions.push(
    fn("%m2.setFlag", "unused.ts", [assign("%g.m2.flag", num(1, "unused.ts"), "unused.ts")], VOID),
  );
  mod.functions.push(
    fn(
      "%m2.handler",
      "unused.ts",
      [{ kind: "return", value: ref("%g.m2.flag", "unused.ts"), loc: at("unused.ts") }],
      F64,
    ),
  );
  mod.globals?.push(global("%g.m2.flag", "unused.ts"));
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut).toBeDefined();
  expect(JSON.stringify(initOut!.body)).toContain("%m2.setFlag");
});

test("an initializer whose body is only its guard is dropped with its globals", () => {
  const mod = unusedModule();
  mod.functions[3] = init(2, "unused.ts", [], []);
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).not.toContain("%init.2");
  expect(out.globals?.map((g) => g.id)).not.toContain("%g.m2.%loaded");
  expect(out.globals?.map((g) => g.id)).not.toContain("%g.m2.state");
});

test("an initializer left with only an empty block is dropped", () => {
  const mod = unusedModule();
  mod.functions[3] = init(2, "unused.ts", [], [{ kind: "block", body: [], loc: at("unused.ts") }]);
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).not.toContain("%init.2");
  expect(out.globals?.map((g) => g.id)).not.toContain("%g.m2.%loaded");
});

test("an initializer that only loads an initialized module is dropped", () => {
  const log: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "intrinsic",
      name: "console.log",
      args: [{ kind: "strLit", value: "a", type: { kind: "string" }, loc: at("a.ts") }],
      type: VOID,
      loc: at("a.ts"),
    },
    loc: at("a.ts"),
  };
  const module = (functions: IrFunction[], globals: IrGlobal[]): IrModule => ({
    irVersion: 17,
    sourceFile: "entry.ts",
    entry: "%main",
    functions,
    globals,
  });
  const shared = (): IrModule =>
    module(
      [
        main([run("%init.0", "entry.ts")]),
        fn("%init.0", "entry.ts", [run("%init.1", "entry.ts"), run("%init.2", "entry.ts")]),
        init(1, "a.ts", [], [log]),
        init(2, "b.ts", [1], []),
      ],
      [global(loaded(1), null, BOOL), global(loaded(2), null, BOOL)],
    );
  // a.ts runs first, so b.ts's load of it is a no-op: both the redundant
  // load and b.ts's now-empty initializer go.
  const out = dropUnusedModuleInitializers(shared());
  expect(out.functions.map((f) => f.name)).not.toContain("%init.2");
  expect(out.functions.map((f) => f.name)).toContain("%init.1");
  // The other order: a.ts is initialized BY b.ts, so the load is real and
  // b.ts's initializer stays.
  const ordered = shared();
  ordered.functions[1] = fn("%init.0", "entry.ts", [
    run("%init.2", "entry.ts"),
    run("%init.1", "entry.ts"),
  ]);
  const kept = dropUnusedModuleInitializers(ordered);
  expect(kept.functions.map((f) => f.name)).toContain("%init.2");
});

test("a dependency of a retained cycle member stays", () => {
  const module = (): IrModule => ({
    irVersion: 17,
    sourceFile: "entry.ts",
    entry: "%main",
    functions: [
      main([
        run("%init.0", "entry.ts"),
        { kind: "exprStmt", expr: call("%m.b.used", "entry.ts"), loc: at("entry.ts") },
      ]),
      // The entry loads a barrel, the barrel loads a; a and b import each
      // other; a also reads d's global.
      fn("%init.0", "entry.ts", [run("%init.4", "entry.ts")]),
      init(4, "barrel.ts", [1], []),
      init(1, "a.ts", [2, 3], [assign("%g.a.av", ref("%g.d.K", "a.ts"), "a.ts")]),
      init(2, "b.ts", [1], []),
      fn("%m.b.used", "b.ts", [{ kind: "return", value: num(7, "b.ts"), loc: at("b.ts") }], F64),
      init(3, "d.ts", [], [assign("%g.d.K", num(3, "d.ts"), "d.ts")]),
    ],
    globals: [
      global(loaded(1), null, BOOL),
      global(loaded(2), null, BOOL),
      global(loaded(3), null, BOOL),
      global(loaded(4), null, BOOL),
      global("%g.a.av", "a.ts"),
      global("%g.d.K", "d.ts"),
    ],
  });
  const out = dropUnusedModuleInitializers(module());
  // b is used, so the cycle keeps a; a reads d, so d stays with it.
  expect(out.functions.map((f) => f.name)).toContain("%init.1");
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
  expect(out.functions.map((f) => f.name)).toContain("%init.3");
  expect(out.globals?.map((g) => g.id)).toContain("%g.d.K");
});

test("an assignment in expression position breaks a global's privacy", () => {
  const mod = unusedModule();
  const bytes: IrType = { kind: "bytes", elem: "u8" };
  const fill: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "bytesIntrinsic",
      method: "fillElem",
      receiver: ref("%g.m2.buf", "unused.ts", bytes),
      args: [num(42, "unused.ts")],
      type: bytes,
      loc: at("unused.ts"),
    },
    loc: at("unused.ts"),
  };
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      assign(
        "%g.m2.buf",
        {
          kind: "bytesNew",
          source: {
            kind: "strIntrinsic",
            method: "length",
            receiver: ref("%g.m2.s", "unused.ts", STRING),
            args: [],
            type: F64,
            loc: at("unused.ts"),
          },
          type: bytes,
          loc: at("unused.ts"),
        },
        "unused.ts",
      ),
      fill,
    ],
  );
  // A function swaps the buffer for another module's in expression position.
  mod.functions.push(
    fn("%m2.swap", "unused.ts", [
      {
        kind: "exprStmt",
        expr: {
          kind: "assignExpr",
          localId: "%g.m2.buf",
          value: ref("%g.m1.shared", "unused.ts", bytes),
          type: bytes,
          loc: at("unused.ts"),
        },
        loc: at("unused.ts"),
      },
    ]),
  );
  mod.globals?.push(
    global("%g.m2.s", "unused.ts", STRING),
    global("%g.m2.buf", "unused.ts", bytes),
    global("%g.m1.shared", "barrel.ts", bytes),
  );
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut).toBeDefined();
  expect(initOut!.body).toContainEqual(fill);
});

test("a kept reader blocks stripping an effectful initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      assign("%g.m2.table", call("%m2.build", "unused.ts"), "unused.ts"),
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
  mod.functions.push(
    fn(
      "%m2.build",
      "unused.ts",
      [{ kind: "return", value: num(3, "unused.ts"), loc: at("unused.ts") }],
      F64,
    ),
  );
  mod.globals?.push(global("%g.m2.table", "unused.ts"));
  // The entry reads the table, so the module is used and nothing may go.
  mod.functions[0] = main([
    run("%init.0", "entry.ts"),
    { kind: "exprStmt", expr: call("%m3.read", "entry.ts"), loc: at("entry.ts") },
  ]);
  mod.functions.push(
    fn(
      "%m3.read",
      "entry.ts",
      [{ kind: "return", value: ref("%g.m2.table", "entry.ts"), loc: at("entry.ts") }],
      F64,
    ),
  );
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut!.body).toContainEqual(expect.objectContaining({ localId: "%g.m2.table" }));
  expect(out.functions.map((f) => f.name)).toContain("%m2.build");
});

test("a namespace reference blocks stripping an effectful initializer", () => {
  const mod = unusedModule();
  mod.functions[3] = init(
    2,
    "unused.ts",
    [],
    [
      assign("%g.m2.table", call("%m2.build", "unused.ts"), "unused.ts"),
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
  mod.functions.push(
    fn(
      "%m2.build",
      "unused.ts",
      [{ kind: "return", value: num(3, "unused.ts"), loc: at("unused.ts") }],
      F64,
    ),
  );
  // The module's namespace object is reachable, so every export may be read.
  mod.globals?.push({
    id: "%ns.unused",
    name: "unusedNs",
    type: { kind: "moduleNs", moduleId: "file:unused.ts" },
    mutable: false,
  });
  const out = dropUnusedModuleInitializers(mod);
  const initOut = out.functions.find((f) => f.name === "%init.2");
  expect(initOut!.body).toContainEqual(expect.objectContaining({ localId: "%g.m2.table" }));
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

test("a pure module on a cycle through a retained initializer stays", () => {
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: "entry.ts",
    entry: "%main",
    functions: [
      main([run("%init.0", "entry.ts")]),
      fn("%init.0", "entry.ts", [run("%init.1", "entry.ts")]),
      init(1, "barrel.ts", [2], []),
      // A is pure and unused, but its cycle reaches the retained R.
      init(2, "a.ts", [3, 4], [assign("%g.m2.state", num(1, "a.ts"), "a.ts")]),
      init(
        3,
        "r.ts",
        [2],
        [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "console.log",
              args: [num(1, "r.ts")],
              type: VOID,
              loc: at("r.ts"),
            },
            loc: at("r.ts"),
          },
        ],
      ),
      init(
        4,
        "side.ts",
        [],
        [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "console.log",
              args: [num(2, "side.ts")],
              type: VOID,
              loc: at("side.ts"),
            },
            loc: at("side.ts"),
          },
        ],
      ),
    ],
    globals: [
      global(loaded(1), null, BOOL),
      global(loaded(2), null, BOOL),
      global(loaded(3), null, BOOL),
      global(loaded(4), null, BOOL),
      global("%g.m2.state", "a.ts"),
    ],
  };
  const out = dropUnusedModuleInitializers(mod);
  expect(out.functions.map((f) => f.name)).toContain("%init.2");
  expect(out.functions.map((f) => f.name)).toContain("%init.3");
  expect(out.functions.map((f) => f.name)).toContain("%init.4");
});

test("a diamond of shared imports is spliced once per module", () => {
  // Two modules per level, every module loading both modules of the next
  // level: 2^levels import paths over 2*levels modules. The splice must expand
  // each module once, not once per path.
  const levels = 18;
  const functions: IrFunction[] = [];
  const globals: IrGlobal[] = [];
  const entryLoads: IrStmt[] = [];
  for (let level = 0; level < levels; level++) {
    for (const offset of [0, 1]) {
      const n = 200 + level * 2 + offset;
      const file = `mod${n}.ts`;
      const deps = level + 1 < levels ? [200 + (level + 1) * 2, 201 + (level + 1) * 2] : [];
      const own: IrStmt[] = [assign(`%g.m${n}.state`, num(level, file), file)];
      // The deepest level prints, so it stays and every expansion carries its
      // load statement; a path-wise expansion copies it once per path.
      if (level === levels - 1)
        own.push({
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "console.log",
            args: [num(level, file)],
            type: VOID,
            loc: at(file),
          },
          loc: at(file),
        });
      functions.push(init(n, file, deps, own));
      globals.push(global(loaded(n), null, BOOL), global(`%g.m${n}.state`, file));
      if (level === 0) entryLoads.push(run(`%init.${n}`, "entry.ts"));
    }
  }
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: "entry.ts",
    entry: "%main",
    functions: [
      main([run("%init.0", "entry.ts")]),
      fn("%init.0", "entry.ts", entryLoads),
      ...functions,
    ],
    globals,
  };
  const out = dropUnusedModuleInitializers(mod);
  // The entry module's initializer is never a candidate; the first level is
  // loaded from it, so the level-0 initializers stay and the level-1 ones drop.
  expect(out.functions.map((f) => f.name)).not.toContain("%init.202");
  expect(out.functions.map((f) => f.name)).toContain("%init.200");
  // The two printing modules of the deepest level stay.
  expect(out.functions.map((f) => f.name)).toContain(`%init.${234}`);
  const kept = out.functions.find((f) => f.name === "%init.200")!;
  const calls = kept.body.filter((stmt) => stmt.kind === "exprStmt").length;
  // Two level-1 loads, each reaching the two printing modules once; a
  // path-wise expansion copies them 2^(levels-2) times.
  expect(calls).toBe(4);
  expect(calls).toBeLessThan(4 * levels);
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
