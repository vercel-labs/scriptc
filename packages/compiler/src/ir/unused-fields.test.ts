import { expect, test } from "vitest";
import {
  F64,
  VOID,
  type IrClassDef,
  type IrExpr,
  type IrFunction,
  type IrModule,
  type IrStmt,
} from "./ir.js";
import { dropUnusedClassFields } from "./unused-fields.js";

const loc = { file: "unused-fields.ts", start: 0, end: 0 };
const num = (value: number): IrExpr => ({ loc, kind: "numLit", value, type: F64 });
const ref = (localId: string): IrExpr => ({ loc, kind: "varRef", localId, type: F64 });
const set = (field: string, value: IrExpr): IrStmt => ({
  loc,
  kind: "fieldSet",
  obj: ref("this.0"),
  className: "%C",
  field,
  value,
});
const get = (field: string): IrExpr => ({
  loc,
  kind: "fieldGet",
  obj: ref("this.0"),
  className: "%C",
  field,
  type: F64,
});
const fn = (body: IrStmt[]): IrFunction => ({
  loc,
  name: "f",
  params: [],
  locals: [],
  returnType: VOID,
  body,
});
const cls = (fields: string[]): IrClassDef => ({
  name: "%C",
  fields: fields.map((name) => ({ name, type: F64 })),
  loc,
});
const mod = (def: IrClassDef, body: IrStmt[]): IrModule => ({
  irVersion: 17,
  sourceFile: "unused-fields.ts",
  entry: "%main",
  functions: [fn(body)],
  classes: [def],
  records: [],
  unions: [],
});

test("an unread field and its store are dropped", () => {
  const input = mod(cls(["x", "y"]), [
    set("x", num(1)),
    set("y", num(2)),
    { loc, kind: "exprStmt", expr: get("x") },
  ]);
  const out = dropUnusedClassFields(input);
  expect(out.classes?.[0]?.fields.map((field) => field.name)).toEqual(["x"]);
  expect(out.functions[0]!.body.map((stmt) => stmt.kind)).toEqual([
    "fieldSet",
    "block",
    "exprStmt",
  ]);
});

test("a read keeps its field", () => {
  const input = mod(cls(["x", "y"]), [
    set("x", num(1)),
    set("y", num(2)),
    { loc, kind: "exprStmt", expr: get("x") },
  ]);
  expect(dropUnusedClassFields(input).classes?.[0]?.fields.map((f) => f.name)).toEqual(["x"]);
});

test("an impure store keeps its field", () => {
  const call: IrExpr = { loc, kind: "call", callee: "f", args: [], type: F64 };
  const input = mod(cls(["x"]), [set("x", call)]);
  expect(dropUnusedClassFields(input)).toBe(input);
});

test("a private field is dropped without an enumeration escape", () => {
  const input = mod(cls(["#secret"]), [set("#secret", num(1))]);
  expect(dropUnusedClassFields(input).classes?.[0]?.fields).toEqual([]);
});

test("the class environment a method captures stays a field", () => {
  // A method reads its class environment through its classCaptures list, which
  // the emitter turns into a GEP of its own: no IR fieldGet ever names the
  // slot, so this scan cannot see the reader.
  const input = mod(cls(["length", "%classEnvironment:%C"]), [
    set("%classEnvironment:%C", num(1)),
    { loc, kind: "exprStmt", expr: get("length") },
  ]);
  expect(dropUnusedClassFields(input).classes?.[0]?.fields.map((field) => field.name)).toEqual([
    "length",
    "%classEnvironment:%C",
  ]);
});

test("Object.keys over the hierarchy keeps a public field", () => {
  const keys: IrStmt = {
    loc,
    kind: "exprStmt",
    expr: {
      loc,
      kind: "libCall",
      fn: "object.keys",
      args: [{ loc, kind: "varRef", localId: "o", type: { kind: "object", className: "%C" } }],
      type: VOID,
    },
  };
  const input = mod(cls(["x"]), [set("x", num(1)), keys]);
  expect(dropUnusedClassFields(input)).toBe(input);
});

test("a class with a toJSON keeps every field", () => {
  const input = mod({ ...cls(["secret", "shown"]), methods: ["toJSON"] }, [
    set("secret", num(1)),
    set("shown", num(2)),
  ]);
  expect(dropUnusedClassFields(input)).toBe(input);
});

test("a stringify replacer observes every class", () => {
  const stringify: IrStmt = {
    loc,
    kind: "exprStmt",
    expr: {
      loc,
      kind: "libCall",
      fn: "json.stringifyReplacer",
      args: [{ loc, kind: "varRef", localId: "o", type: { kind: "dyn" } }],
      type: VOID,
    },
  };
  const input = mod(cls(["secret", "shown"]), [
    set("secret", num(1)),
    set("shown", num(2)),
    stringify,
  ]);
  expect(dropUnusedClassFields(input)).toBe(input);
});

test("a structured clone of a container keeps the fields it copies", () => {
  const clone: IrStmt = {
    loc,
    kind: "exprStmt",
    expr: {
      loc,
      kind: "libCall",
      fn: "dyn.structuredClone",
      args: [
        {
          loc,
          kind: "dynFrom",
          value: {
            loc,
            kind: "dynArrLit",
            elems: [
              { loc, kind: "varRef", localId: "o", type: { kind: "object", className: "%C" } },
            ],
            type: { kind: "array", elem: { kind: "object", className: "%C" } },
          },
          type: { kind: "dyn" },
        },
        {
          loc,
          kind: "dynFrom",
          value: { loc, kind: "unitLit", unit: "undefined", type: { kind: "undefinedT" } },
          type: { kind: "dyn" },
        },
      ],
      type: { kind: "dyn" },
    },
  };
  const input = mod(cls(["shown", "copyOnly"]), [
    set("shown", num(1)),
    set("copyOnly", num(2)),
    { loc, kind: "exprStmt", expr: get("shown") },
    clone,
  ]);
  expect(dropUnusedClassFields(input)).toBe(input);
});

test("a class no function references keeps its layout", () => {
  const out = dropUnusedClassFields(mod(cls(["x", "y"]), []));
  expect(out.classes?.[0]?.fields.map((field) => field.name)).toEqual(["x", "y"]);
});

test("an orphaned record type is pruned", () => {
  const input: IrModule = {
    ...mod({ ...cls(["x"]), fields: [{ name: "x", type: { kind: "record", shapeId: "r0" } }] }, [
      set("x", num(1)),
    ]),
    records: [{ id: "r0", fields: [{ name: "a", type: F64 }] }],
  };
  const out = dropUnusedClassFields(input);
  expect(out.classes?.[0]?.fields).toEqual([]);
  expect(out.records).toEqual([]);
});

test("an expression-position increment keeps its field", () => {
  const increment: IrExpr = {
    loc,
    kind: "fieldIncDec",
    op: "+",
    prefix: false,
    obj: ref("this.0"),
    className: "%C",
    field: "count",
    fieldDyn: false,
    type: F64,
  };
  const input = mod(cls(["count"]), [
    { loc, kind: "exprStmt", expr: increment },
    { loc, kind: "exprStmt", expr: increment },
  ]);
  expect(dropUnusedClassFields(input).classes?.[0]?.fields.map((f) => f.name)).toEqual(["count"]);
});

test("a record that lives only in an expression survives pruning", () => {
  const literal: IrExpr = {
    loc,
    kind: "recordLit",
    fields: [{ name: "alpha", value: num(1) }],
    type: { kind: "record", shapeId: "r0" },
  };
  const input: IrModule = {
    ...mod(cls(["unused"]), [set("unused", num(1)), { loc, kind: "exprStmt", expr: literal }]),
    records: [{ id: "r0", fields: [{ name: "alpha", type: F64 }] }],
  };
  const out = dropUnusedClassFields(input);
  expect(out.classes?.[0]?.fields).toEqual([]);
  expect(out.records?.map((record) => record.id)).toEqual(["r0"]);
});

test("a field read through a shared-field union projection is kept", () => {
  const other: IrClassDef = { ...cls(["kind"]), name: "%D" };
  const disc: IrExpr = {
    loc,
    kind: "unionDisc",
    unionId: "u0",
    field: "kind",
    value: { loc, kind: "varRef", localId: "u.0", type: { kind: "union", unionId: "u0" } },
    type: F64,
  };
  const input: IrModule = mod(cls(["kind"]), []);
  input.classes = [cls(["kind"]), other];
  input.unions = [
    {
      id: "u0",
      arms: [
        { kind: "object", className: "%C" },
        { kind: "object", className: "%D" },
      ],
    },
  ];
  input.functions = [fn([{ loc, kind: "exprStmt", expr: disc }])];
  const out = dropUnusedClassFields(input);
  expect(out.classes?.[0]?.fields.map((f) => f.name)).toEqual(["kind"]);
  expect(out.classes?.[1]?.fields.map((f) => f.name)).toEqual(["kind"]);
});

test("a type named only by a record's index value survives pruning", () => {
  const mapRef: IrExpr = {
    loc,
    kind: "varRef",
    localId: "m.0",
    type: { kind: "record", shapeId: "r0" },
  };
  const input: IrModule = {
    ...mod(cls(["unused"]), [set("unused", num(1)), { loc, kind: "exprStmt", expr: mapRef }]),
    records: [
      { id: "r0", fields: [], indexValue: { kind: "record", shapeId: "r1" } },
      { id: "r1", fields: [{ name: "deep", type: F64 }] },
    ],
  };
  const out = dropUnusedClassFields(input);
  expect(out.records?.map((record) => record.id).sort()).toEqual(["r0", "r1"]);
});

test("a metadata-retained type keeps its dependent definitions", () => {
  const input: IrModule = {
    ...mod(cls(["unused"]), [set("unused", num(1))]),
    records: [
      { id: "r0", fields: [{ name: "inner", type: { kind: "record", shapeId: "r1" } }] },
      { id: "r1", fields: [{ name: "x", type: F64 }] },
    ],
    recordSourcesFolded: ["r0"],
  };
  const out = dropUnusedClassFields(input);
  expect(out.records?.map((record) => record.id).sort()).toEqual(["r0", "r1"]);
});
