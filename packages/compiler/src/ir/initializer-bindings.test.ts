import { expect, test } from "vitest";
import { removeUnreachableInitializerResets } from "../backend/may-throw.js";
import {
  conditionalLoopWrites,
  findInitializerBindings,
  initializerLocalCandidates,
  withInitializerBindings,
  withInitializerLocals,
} from "./initializer-bindings.js";
import {
  BOOL,
  F64,
  VOID,
  type IrFunction,
  type IrGlobal,
  type IrModule,
  type IrStmt,
} from "./ir.js";
import { analyzeIntegerRanges } from "./integer-ranges.js";

const loc = { file: "test.ts", start: 0, end: 1 };
const assign = (id: string, value: number): IrStmt => ({
  kind: "assign",
  localId: id,
  value: { kind: "numLit", value, type: F64, loc },
  loc,
});
function fixture(): IrModule {
  const fn: IrFunction = {
    name: "init",
    params: [],
    locals: [],
    returnType: VOID,
    loc,
    body: [
      {
        kind: "if",
        cond: { kind: "varRef", localId: "guard", type: BOOL, loc },
        then: [{ kind: "return", value: null, loc }],
        else_: null,
        loc,
      },
      {
        kind: "assign",
        localId: "guard",
        value: { kind: "boolLit", value: true, type: BOOL, loc },
        loc,
      },
      assign("value", 17),
      { kind: "exprStmt", expr: { kind: "varRef", localId: "value", type: F64, loc }, loc },
    ],
  };
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: fn.name,
    functions: [fn],
    globals: [
      { id: "guard", name: "guard", type: BOOL, mutable: true },
      { id: "value", name: "value", type: F64, mutable: true },
    ],
  };
}

function retryFixture(): IrModule {
  const mod = fixture();
  const fn = mod.functions[0]!;
  fn.locals.push({ id: "error", name: "error", type: { kind: "caught" }, mutable: true });
  fn.body = [
    ...fn.body.slice(0, 2),
    {
      kind: "tryCatch",
      tryBody: fn.body.slice(2),
      catchBody: [
        {
          kind: "assign",
          localId: "guard",
          value: { kind: "boolLit", value: false, type: BOOL, loc },
          loc,
        },
        { kind: "rethrow", localId: "error", loc },
      ],
      catchLocalId: "error",
      finallyBody: null,
      loc,
    },
  ];
  return mod;
}

function retryRegion(mod: IrModule): Extract<IrStmt, { kind: "tryCatch" }> {
  const region = mod.functions[0]!.body[2]!;
  if (region.kind !== "tryCatch") throw new Error("fixture");
  return region;
}

test.each(["returns", "throws", "recurses"] as const)(
  "the CommonJS retry handler follows a callee that %s",
  (outcome) => {
    const mod = retryFixture();
    const init = mod.functions[0]!;
    mod.entry = init.name = "%init.0";
    init.locals[0]!.name = "%moduleError";
    const region = retryRegion(mod);
    const call = (callee: string): IrStmt => ({
      kind: "exprStmt",
      expr: { kind: "call", callee, args: [], type: VOID, loc },
      loc,
    });
    const body: IrStmt[] = outcome === "recurses" ? [call(init.name)] : [];
    if (outcome === "throws")
      body.push({ kind: "throw", value: { kind: "numLit", value: 1, type: F64, loc }, loc });
    mod.functions.push({ name: "callee", params: [], returnType: VOID, locals: [], body, loc });
    region.tryBody.push(call("callee"));
    removeUnreachableInitializerResets(mod);
    const rewritten = mod.functions[0]!;
    if (outcome === "returns") {
      expect(rewritten.body).toEqual([...init.body.slice(0, 2), ...region.tryBody]);
      expect(rewritten.locals).toEqual([]);
    } else {
      expect(rewritten).toBe(init);
    }
  },
);

test("retrying initializer bindings retain numeric facts and overwritten local slots", () => {
  for (const metadata of [false, true]) {
    const mod = retryFixture();
    const fn = mod.functions[0]!;
    const region = retryRegion(mod);
    if (metadata)
      region.catchBody!.unshift({
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "module.fail",
          args: [{ kind: "numLit", value: 0, type: F64, loc }],
          type: VOID,
          loc,
        },
        loc,
      });
    const bindings = findInitializerBindings(mod).get(fn.name)!;
    expect(bindings.map((g) => g.id)).toEqual(["value"]);
    expect(initializerLocalCandidates(fn, bindings)).toEqual(bindings);
    const read = region.tryBody[1]!;
    if (read.kind !== "exprStmt") throw new Error("fixture");
    expect(analyzeIntegerRanges(withInitializerBindings(fn, bindings)).get(read.expr)).toEqual({
      min: 17,
      max: 17,
    });
  }
});

test("retry admission requires an isolated reset followed immediately by the same rethrow", () => {
  for (const change of [
    "finally",
    "continuation",
    "after-reset",
    "wrong-rethrow",
    "wrong-reset",
    "early-reset",
    "foreign-reset",
    "foreign-read",
    "capture",
    "async",
    "generator",
    "library",
  ] as const) {
    const mod = retryFixture();
    const fn = mod.functions[0]!;
    const region = retryRegion(mod);
    const reset = region.catchBody![0]!;
    const read = region.tryBody[1]!;
    if (change === "finally") region.finallyBody = [];
    if (change === "continuation") fn.body.push(read);
    if (change === "after-reset") region.catchBody!.splice(1, 0, read);
    if (change === "wrong-rethrow") region.catchBody![1] = { kind: "return", value: null, loc };
    if (change === "wrong-reset") region.catchBody![0] = fn.body[1]!;
    if (change === "early-reset") region.tryBody.unshift(reset);
    if (change === "foreign-reset") mod.functions.push({ ...fn, name: "reset", body: [reset] });
    if (change === "foreign-read") mod.functions.push({ ...fn, name: "read", body: [read] });
    if (change === "capture") fn.captures = [{ localId: "value", name: "value", type: F64 }];
    if (change === "async") fn.async = true;
    if (change === "generator")
      fn.generator = { yieldT: F64, nextT: VOID, resultType: { kind: "record", shapeId: "r0" } };
    if (change === "library")
      mod.lib = {
        profileName: "test",
        prefix: "test",
        initSymbol: "test_init",
        sinkRegisterSymbol: "test_sink",
        collectSymbol: null,
        resultResetSymbol: null,
        threadInstances: false,
        exports: [],
        trapOverlays: [],
      };
    expect(findInitializerBindings(mod).size, change).toBe(0);
  }
});

test("retry locals cannot read a value left by a failed activation", () => {
  for (const change of [
    "before-store",
    "self-rhs",
    "increment",
    "conditional",
    "zero-loop",
    "labeled",
    "short-circuit",
    "throwing-rhs-catch",
    "throwing-rhs-finally",
    "outer-catch",
  ] as const) {
    const mod = retryFixture();
    const fn = mod.functions[0]!;
    const region = retryRegion(mod);
    const store = region.tryBody[0]!;
    const read = region.tryBody[1]!;
    if (store.kind !== "assign" || read.kind !== "exprStmt") throw new Error("fixture");
    const yes = { kind: "boolLit", value: true, type: BOOL, loc } as const;
    if (change === "before-store") region.tryBody.unshift(read);
    if (change === "self-rhs") store.value = read.expr;
    if (change === "increment")
      region.tryBody.unshift({
        kind: "exprStmt",
        expr: { kind: "incDec", localId: "value", op: "+", prefix: true, type: F64, loc },
        loc,
      });
    if (change === "conditional")
      region.tryBody[0] = { kind: "if", cond: yes, then: [store], else_: null, loc };
    if (change === "zero-loop")
      region.tryBody[0] = { kind: "while", cond: { ...yes, value: false }, body: [store], loc };
    if (change === "labeled")
      region.tryBody[0] = {
        kind: "block",
        labels: ["skip"],
        body: [{ kind: "break", label: "skip", loc }, store],
        loc,
      };
    if (change === "short-circuit")
      region.tryBody[0] = {
        kind: "exprStmt",
        expr: {
          kind: "logical",
          op: "&&",
          left: { kind: "numLit", value: 0, type: F64, loc },
          right: { kind: "assignExpr", localId: "value", value: store.value, type: F64, loc },
          type: F64,
          loc,
        },
        loc,
      };
    if (change === "throwing-rhs-catch" || change === "throwing-rhs-finally") {
      store.value = { kind: "call", callee: "mayThrow", args: [], type: F64, loc };
      region.tryBody = [
        {
          kind: "tryCatch",
          tryBody: [store],
          catchLocalId: null,
          catchBody: change === "throwing-rhs-catch" ? [read] : null,
          finallyBody: change === "throwing-rhs-finally" ? [read] : null,
          loc,
        },
      ];
    }
    if (change === "outer-catch")
      region.catchBody!.unshift({
        kind: "exprStmt",
        expr: { kind: "libCall", fn: "module.fail", args: [read.expr], type: VOID, loc },
        loc,
      });
    const bindings = findInitializerBindings(mod).get(fn.name)!;
    expect(
      bindings.map((g) => g.id),
      change,
    ).toEqual(["value"]);
    expect(initializerLocalCandidates(fn, bindings), change).toEqual([]);
    if (change === "before-store")
      expect(analyzeIntegerRanges(withInitializerBindings(fn, bindings)).get(read.expr)).toBeNull();
  }
});

test("unconditional block stores reset retry locals of any numeric value", () => {
  for (const value of [0, -1, 2 ** 31, 0.5, -0, NaN]) {
    const mod = retryFixture();
    const fn = mod.functions[0]!;
    const region = retryRegion(mod);
    region.tryBody[0] = {
      kind: "block",
      body: [assign("value", value)],
      loc,
    };
    const bindings = findInitializerBindings(mod).get(fn.name)!;
    expect(initializerLocalCandidates(fn, bindings)).toEqual(bindings);
  }
});

test("private initializer bindings supply numeric facts without rewriting storage or ABI", () => {
  const mod = fixture(),
    fn = mod.functions[0]!;
  const bindings = findInitializerBindings(mod).get(fn.name)!;
  expect(bindings.map((g) => g.id)).toEqual(["value"]);
  const numeric = withInitializerBindings(fn, bindings);
  const read = fn.body[3]!;
  if (read.kind !== "exprStmt") throw new Error("fixture");
  expect(analyzeIntegerRanges(fn).get(read.expr)).toBeNull();
  expect(analyzeIntegerRanges(numeric).get(read.expr)).toEqual({ min: 17, max: 17 });
  expect(numeric.body).toBe(fn.body);
  expect(fn.locals).toEqual([]);
  expect(fn.params).toEqual([]);
  expect(mod.globals!.length).toBe(2);
  expect(withInitializerBindings(fn, [])).toBe(fn);
});

test("cross-function reads, writes and closure captures exclude a global", () => {
  for (const operation of ["read", "write", "capture"] as const) {
    const mod = fixture(),
      fn = mod.functions[0]!;
    const other: IrFunction = {
      ...fn,
      name: "other",
      body: operation === "write" ? [assign("value", 0.5)] : [fn.body[3]!],
    };
    if (operation === "capture")
      other.body = [
        {
          kind: "exprStmt",
          loc,
          expr: {
            kind: "closure",
            fnName: fn.name,
            captures: ["value"],
            type: { kind: "func", params: [], ret: VOID },
            loc,
          },
        },
      ];
    mod.functions.push(other);
    expect(findInitializerBindings(mod).size, operation).toBe(0);
  }
});

test("guards must return immediately and have exactly one write", () => {
  for (const change of [
    "unguarded",
    "late",
    "reset",
    "foreign-reset",
    "async",
    "generator",
    "tdz",
  ] as const) {
    const mod = fixture(),
      fn = mod.functions[0]!;
    if (change === "unguarded") fn.body.shift();
    if (change === "late") fn.body.unshift(assign("value", 1));
    if (change === "reset") fn.body.push(fn.body[1]!);
    if (change === "foreign-reset")
      mod.functions.push({ ...fn, name: "reset", body: [fn.body[1]!] });
    if (change === "async") fn.async = true;
    if (change === "generator")
      fn.generator = { yieldT: F64, nextT: VOID, resultType: { kind: "record", shapeId: "r0" } };
    if (change === "tdz") mod.globals![1]!.tdz = true;
    expect(findInitializerBindings(mod).size, change).toBe(0);
  }
});

test("number bindings without an import-cycle flag may move into a local", () => {
  const mod = fixture(),
    fn = mod.functions[0]!;
  const bindings = findInitializerBindings(mod).get(fn.name)!;
  const flagged: IrGlobal = { id: "cyc", name: "cyc", type: F64, mutable: true, initFlag: "flag" };
  const bytes: IrGlobal = {
    id: "b",
    name: "b",
    type: { kind: "bytes", elem: "u8" },
    mutable: true,
  };
  const candidates = initializerLocalCandidates(fn, [...bindings, flagged, bytes]);
  expect(candidates.map((g) => g.id)).toEqual(["value"]);
  // The view lists them as plain locals; parameters and body are unchanged.
  const view = withInitializerLocals(fn, candidates);
  expect(view.locals.map((l) => l.id)).toEqual(["value"]);
  expect(view.params).toBe(fn.params);
  expect(view.body).toBe(fn.body);
  expect(withInitializerLocals(fn, [])).toBe(fn);
});

test("conditional loop writes are those an iteration may skip", () => {
  const t = { kind: "boolLit", value: true, type: BOOL, loc } as const;
  const inc = (id: string): IrStmt => ({
    kind: "exprStmt",
    expr: { kind: "incDec", localId: id, op: "+", prefix: true, type: F64, loc },
    loc,
  });
  const body: IrStmt[] = [
    // Outside any loop, a conditional write is irrelevant.
    { kind: "if", cond: t, then: [assign("outside", 1)], else_: null, loc },
    {
      kind: "while",
      cond: t,
      body: [
        assign("always", 1),
        { kind: "if", cond: t, then: [inc("sometimes")], else_: null, loc },
        // An inner loop's own body writes unconditionally for that loop.
        { kind: "while", cond: t, body: [assign("inner", 2)], loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "logical",
            op: "&&",
            left: t,
            right: { kind: "assignExpr", localId: "shortCircuit", value: t, type: BOOL, loc },
            type: BOOL,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
  ];
  expect([...conditionalLoopWrites(body)].sort()).toEqual(["shortCircuit", "sometimes"]);
});
