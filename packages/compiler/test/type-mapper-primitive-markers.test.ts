import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { loadProgram } from "../src/frontend/program-node.js";
import * as ts from "../src/frontend/ts7/adapter.js";
import {
  mapType,
  ShapeRegistry,
  UnionRegistry,
  type TypeMapperCtx,
} from "../src/frontend/type-mapper.js";

// A primitive holds no properties, so the object part of `primitive & { ... }`
// exists only in the type: the value is stored exactly as the bare primitive,
// whatever the markers hold, and so is every slot built from it.

let directory: string;
let load: ReturnType<typeof loadProgram>;
const aliases = new Map<string, ts.Type>();

beforeAll(() => {
  directory = mkdtempSync(
    join(process.platform === "win32" ? tmpdir() : "/tmp", "scriptc-mapper-markers-"),
  );
  const entry = join(directory, "input.ts");
  writeFileSync(
    entry,
    `
    declare const formatParams: unique symbol;
    class AccountBrand { private readonly account = true; }
    type Brand<B> = string & { brand: B };
    type Metadata<T> = string & { metadata?: T };
    export type LiteralBrand = string & { readonly brand: "id" };
    export type WideBrand = Brand<number>;
    export type ObjectBrand = Brand<{ kind: string; parts: number[] }>;
    export type OptionalMetadata = Metadata<string[]>;
    export type FunctionMetadata = Metadata<(value: string) => boolean>;
    export type SymbolKeyMetadata = string & { readonly [formatParams]?: { pattern: string } };
    export type ClassBrand = string & AccountBrand;
    export type NumberField = number & { value: number };
    export type BigIntField = bigint & { source: string };
    export type SymbolField = symbol & { description2: string };
    export type InArray = WideBrand[];
    export type InMap = Map<WideBrand, OptionalMetadata>;
    export type InSet = Set<ClassBrand>;
    export type InPromise = Promise<NumberField>;
    export type Accessor = number & { get value(): number };
    export type Constructable = number & { new (): object };
    export type Callable = string & { (): void };
    export type Indexed = string & { [key: string]: number };
  `,
  );
  load = loadProgram(entry);
  ts.walkPreorder(load.entry, (node) => {
    if (ts.isTypeAliasDeclaration(node))
      aliases.set(node.name.text, load.program.getTypeChecker().getTypeAtLocation(node.type));
  });
});
afterAll(() => {
  load?.dispose();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

function context(): TypeMapperCtx {
  return {
    checker: load.program.getTypeChecker(),
    shapes: new ShapeRegistry(),
    unions: new UnionRegistry(),
    classNamer: (decl) => decl.name?.text ?? "anonymous",
    typeMemo: new Map(),
    isStdlibFile: (sf) => load.program.isSourceFileDefaultLibrary(sf),
    isNpmFile: () => false,
    isExternalTypeFile: () => false,
    isProgramFile: (sf) => load.moduleOrder.includes(sf),
  };
}
const map = (name: string) => mapType(aliases.get(name)!, context());

describe("primitive markers are stored as the bare primitive", () => {
  test.each([
    ["LiteralBrand", { kind: "string" }],
    ["WideBrand", { kind: "string" }],
    ["ObjectBrand", { kind: "string" }],
    ["OptionalMetadata", { kind: "string" }],
    ["FunctionMetadata", { kind: "string" }],
    ["SymbolKeyMetadata", { kind: "string" }],
    ["ClassBrand", { kind: "string" }],
    ["NumberField", { kind: "f64" }],
    ["BigIntField", { kind: "bigint" }],
    ["SymbolField", { kind: "symbol" }],
    ["Accessor", { kind: "f64" }],
    ["Indexed", { kind: "string" }],
  ])("%s", (name, expected) => {
    expect(map(name)).toEqual(expected);
  });

  test("slots built from a marked primitive hold the bare primitive", () => {
    expect(map("InMap")).toEqual({
      kind: "map",
      key: { kind: "string" },
      value: { kind: "string" },
    });
    expect(map("InSet")).toEqual({ kind: "set", elem: { kind: "string" } });
    expect(map("InPromise")).toEqual({ kind: "promise", inner: { kind: "f64" } });
    expect(map("InArray")).toEqual({ kind: "array", elem: { kind: "string" } });
  });

  // A call or construct signature describes a callable value, so it keeps no
  // primitive representation: the construct signature stays unmapped (SC2008)
  // and the call signature is a dynamic value.
  test("call and construct signatures are not markers", () => {
    expect(map("Constructable")).toBeNull();
    expect(map("Callable")).toEqual({ kind: "dyn" });
  });
});
