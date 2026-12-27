import { expect, test } from "vitest";
import {
  DYN,
  F64,
  JSVAL,
  VOID,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrModule,
  type IrStmt,
  type IrType,
} from "./ir.js";
import { promoteJsvalFields } from "./jsval-fields.js";
import { validateModule } from "./validate.js";

const loc = { file: "jsval-fields.ts", start: 0, end: 0 };
const POINT: IrType = { kind: "object", className: "Point" };
const ref = (id: string, type: IrType = DYN): IrExpr => ({
  kind: "varRef",
  localId: id,
  type,
  loc,
});
const js = (fn: string, args: IrExpr[], type: IrType = JSVAL): IrExpr => ({
  kind: "libCall",
  fn: fn as Extract<IrExpr, { kind: "libCall" }>["fn"],
  args,
  type,
  loc,
});
const get = (field: string, obj = ref("this", POINT)): IrExpr => ({
  kind: "fieldGet",
  obj,
  className: "Point",
  field,
  type: DYN,
  loc,
});
const set = (field: string, value: IrExpr): IrStmt => ({
  kind: "fieldSet",
  obj: ref("this", POINT),
  className: "Point",
  field,
  value,
  loc,
});
const loop = (body: IrStmt[]): IrStmt => ({
  kind: "while",
  cond: { kind: "boolLit", value: true, type: { kind: "bool" }, loc },
  body: [...body, { kind: "break", loc }],
  loc,
});

/** `this.<field> += n`, as promoteJsvals leaves it. */
const bump = (field: string): IrStmt =>
  set(
    field,
    js(
      "js.toDyn",
      [js("js.add", [js("js.fromDyn", [get(field)]), js("js.fromDyn", [ref("n")])])],
      DYN,
    ),
  );

function method(name: string, body: IrStmt[], tier: "dynamic" | undefined = "dynamic"): IrFunction {
  const fn: IrFunction = {
    name,
    params: [
      { localId: "this", name: "this", type: POINT },
      { localId: "n", name: "n", type: DYN },
    ],
    returnType: VOID,
    locals: [
      { id: "this", name: "this", type: POINT, mutable: false },
      { id: "n", name: "n", type: DYN, mutable: false },
      { id: "t", name: "t", type: DYN, mutable: true },
    ],
    body,
    loc,
  };
  if (tier !== undefined) fn.tier = tier;
  return fn;
}

function moduleOf(...functions: IrFunction[]): { mod: IrModule; point: IrClassDef } {
  const point: IrClassDef = {
    name: "Point",
    fields: [
      { name: "x", type: DYN },
      { name: "y", type: DYN },
    ],
    loc,
  };
  const main: IrFunction = {
    name: "%main",
    params: [],
    returnType: VOID,
    locals: [],
    body: [],
    loc,
  };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: "jsval-fields.ts",
    functions: [main, ...functions],
    classes: [point],
    entry: "%main",
  };
  return { mod, point };
}

/** The js.* calls of a body, in source order. */
function jsCalls(body: IrStmt[]): string[] {
  const out: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value !== null && typeof value === "object") {
      const node = value as { kind?: string; fn?: string };
      if (node.kind === "libCall" && node.fn?.startsWith("js.")) out.push(node.fn);
      Object.values(value).forEach(visit);
    }
  };
  visit(body);
  return out;
}

test("a field that dynamic code updates with numbers takes a jsval slot", () => {
  // The loop's writes save more boxes than the static read adds.
  const step = method("%Point.step", [loop([bump("x")])]);
  // A static constructor stores its argument under the cell tag.
  const ctor = method("%Point.constructor", [set("x", ref("n"))], undefined);
  // A static read boxes the word back into a cell.
  const read = method("%Point.read", [{ kind: "exprStmt", expr: get("x"), loc }], undefined);
  const { mod, point } = moduleOf(step, ctor, read);
  expect(promoteJsvalFields(mod)).toBe(1);
  expect(point.fields.map((f) => f.type.kind)).toEqual(["jsval", "dyn"]);
  expect(jsCalls(step.body)).toEqual(["js.add", "js.fromDyn"]);
  expect(jsCalls(ctor.body)).toEqual(["js.fromDyn"]);
  expect(jsCalls(read.body)).toEqual(["js.toDyn"]);
  expect(validateModule(mod)).toEqual([]);
});

test("a compound assignment's hidden locals hold jsvals with the field", () => {
  // t = js.toDyn(js.add(js.fromDyn(this.x), js.fromDyn(n))); this.x = t
  const step = method("%Point.step", [
    {
      kind: "varDecl",
      localId: "t",
      init: js(
        "js.toDyn",
        [js("js.add", [js("js.fromDyn", [get("x")]), js("js.fromDyn", [ref("n")])])],
        DYN,
      ),
      loc,
    },
    set("x", ref("t")),
  ]);
  const { mod, point } = moduleOf(step);
  expect(promoteJsvalFields(mod)).toBe(1);
  expect(point.fields[0]!.type).toEqual(JSVAL);
  expect(step.locals.find((l) => l.id === "t")!.type).toEqual(JSVAL);
  expect(jsCalls(step.body)).toEqual(["js.add", "js.fromDyn"]);
  expect(validateModule(mod)).toEqual([]);
});

test("reads that box in loops outweigh the writes they save", () => {
  const step = method("%Point.step", [bump("x")]);
  const scan = method("%Point.scan", [loop([{ kind: "exprStmt", expr: get("x"), loc }])]);
  const { mod, point } = moduleOf(step, scan);
  expect(promoteJsvalFields(mod)).toBe(0);
  expect(point.fields[0]!.type).toEqual(DYN);
  expect(jsCalls(scan.body)).toEqual([]);
});

test("a field updated in place or written by a static number keeps its rules", () => {
  const inc: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "fieldIncDec",
      op: "+",
      prefix: true,
      obj: ref("this", POINT),
      className: "Point",
      field: "x",
      fieldDyn: true,
      type: F64,
      loc,
    },
    loc,
  };
  const step = method("%Point.step", [bump("x"), inc]);
  // A static number written into y is an immediate: the write saves a box.
  const reset = method("%Point.reset", [
    set("y", {
      kind: "dynFrom",
      value: { kind: "numLit", value: 0, type: F64, loc },
      type: DYN,
      loc,
    }),
  ]);
  const { mod, point } = moduleOf(step, reset);
  expect(promoteJsvalFields(mod)).toBe(1);
  expect(point.fields.map((f) => f.type.kind)).toEqual(["dyn", "jsval"]);
  expect(jsCalls(reset.body)).toEqual(["js.fromF64"]);
});

test("library builds keep every field", () => {
  const { mod, point } = moduleOf(method("%Point.step", [bump("x")]));
  mod.lib = { exports: [] } as unknown as NonNullable<IrModule["lib"]>;
  expect(promoteJsvalFields(mod)).toBe(0);
  expect(point.fields[0]!.type).toEqual(DYN);
});
