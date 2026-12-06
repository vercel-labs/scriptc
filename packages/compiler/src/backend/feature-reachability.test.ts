import { expect, test } from "vitest";
import {
  DYN,
  STRING,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrModule,
  type IrStmt,
} from "../ir/ir.js";
import { featureReachability, type FeatureProbe } from "./feature-reachability.js";

const loc = { file: "app.ts", start: 0, end: 0 };
const CANVAS: FeatureProbe = { family: "canvas", names: ["getContext", "ImageData", "Path2D"] };
const IDB: FeatureProbe = { family: "idb", names: ["indexedDB", "IDBKeyRange"] };
const NET: FeatureProbe = { family: "net", names: ["WebSocket", "EventSource", "XMLHttpRequest"] };
const PROBES = [CANVAS, IDB, NET];

const fn = (name: string, body: IrStmt[], file = "app.ts"): IrFunction => ({
  loc: { ...loc, file },
  name,
  params: [],
  locals: [],
  returnType: VOID,
  body,
});
const mod = (functions: IrFunction[]): IrModule => ({
  irVersion: 17,
  sourceFile: "app.ts",
  entry: "%main",
  functions,
  classes: [],
  records: [],
  unions: [],
  globals: [],
});
const exprStmt = (expr: IrExpr): IrStmt => ({ loc, kind: "exprStmt", expr });
const ret: IrStmt = { loc, kind: "return", value: null };

test("a direct call to a probe's spelling is reached", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "call",
    callee: "%%m1.Document.getContext",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), PROBES)).toEqual({
    canvas: "reached",
    idb: "absent",
    net: "absent",
  });
});

test("an alias call (dynCall with a callee name) is dynamic", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "dynCall",
    callee: { loc, kind: "varRef", localId: "get", type: DYN },
    calleeName: "source.getContext",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), PROBES).canvas).toBe("dynamic");
});

test("a dyn prototype dispatch names the method", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "dynInvoke",
    recv: { loc, kind: "varRef", localId: "recv", type: DYN },
    method: "getContext",
    calleeName: "recv.getContext",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), PROBES).canvas).toBe("dynamic");
});

test("a global value reference reaches its family", () => {
  const read: IrStmt = exprStmt({
    loc,
    kind: "varRef",
    localId: "%g.m1.indexedDB",
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [read])]), PROBES).idb).toBe("reached");
});

test("a new of a probe class reaches its family", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "call",
    callee: "%%m1.WebSocket",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), PROBES).net).toBe("reached");
});

test("a string literal alone is not a use", () => {
  const lit: IrStmt = exprStmt({ loc, kind: "strLit", value: "getContext", type: STRING });
  expect(featureReachability(mod([fn("%main", [lit])]), PROBES).canvas).toBe("absent");
});

test("a computed member key that can spell the name is dynamic", () => {
  const read: IrStmt = exprStmt({
    loc,
    kind: "dynKeyGet",
    key: { loc, kind: "varRef", localId: "key", type: STRING },
    value: { loc, kind: "varRef", localId: "window", type: DYN },
    type: DYN,
  });
  const spelling: IrStmt = exprStmt({ loc, kind: "strLit", value: "indexedDB", type: STRING });
  expect(featureReachability(mod([fn("%main", [read, spelling])]), PROBES).idb).toBe("dynamic");
});

test("call sites in an excluded file do not count", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "call",
    callee: "%%m1.WebSocket",
    args: [],
    type: DYN,
  });
  const runtime = fn("%m1.boot", [call], "runtime/boot.ts");
  const answer = featureReachability(mod([fn("%main", [ret]), runtime]), PROBES, {
    includeFile: (file) => !file.startsWith("runtime/"),
  });
  expect(answer.net).toBe("absent");
});

test("generated class plumbing does not name a family", () => {
  const plumbing: IrStmt = exprStmt({
    loc,
    kind: "varRef",
    localId: "%g.%prototype.data.%m1.HTMLMediaElement",
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [plumbing])]), PROBES).net).toBe("absent");
});

test("a statement after a return is not a use", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "call",
    callee: "%%m1.Document.getContext",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [ret, call])]), PROBES).canvas).toBe("absent");
});

test("a computed key supplied at run time keeps every family", () => {
  const key: IrExpr = {
    loc,
    kind: "call",
    callee: "%%m1.keyName",
    args: [],
    type: STRING,
  };
  const read: IrStmt = exprStmt({
    loc,
    kind: "dynKeyGet",
    key,
    value: { loc, kind: "varRef", localId: "window", type: DYN },
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [read])]), PROBES)).toEqual({
    canvas: "dynamic",
    idb: "dynamic",
    net: "dynamic",
  });
});

test("a direct construction reaches its family", () => {
  const construct: IrStmt = exprStmt({
    loc,
    kind: "new",
    className: "%%m1.WebSocket",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [construct])]), PROBES).net).toBe("reached");
});

test("a module-qualified call counts as a program spelling", () => {
  const fetchProbe: FeatureProbe = { family: "fetch", names: ["fetch"] };
  const call: IrStmt = exprStmt({
    loc,
    kind: "call",
    callee: "%m12.fetch",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), [fetchProbe]).fetch).toBe("reached");
});

test("a typed alias reference keeps its family", () => {
  const closure: IrExpr = {
    loc,
    kind: "closure",
    fnName: "%%m1.WebSocket",
    captures: [],
    type: DYN,
  };
  const call: IrStmt = exprStmt({
    loc,
    kind: "callValue",
    callee: closure,
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), PROBES).net).toBe("dynamic");
});

test("an aliased constructor reaches its family", () => {
  const classRef: IrExpr = { loc, kind: "classRef", className: "%%m1.WebSocket", type: DYN };
  const construct: IrStmt = exprStmt({
    loc,
    kind: "newValue",
    callee: classRef,
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [construct])]), PROBES).net).toBe("reached");
});

test("a virtual method call reaches its family", () => {
  const call: IrStmt = exprStmt({
    loc,
    kind: "virtualCall",
    className: "%%m1.HTMLCanvasElement",
    method: "getContext",
    args: [],
    type: DYN,
  });
  expect(featureReachability(mod([fn("%main", [call])]), PROBES).canvas).toBe("dynamic");
});
