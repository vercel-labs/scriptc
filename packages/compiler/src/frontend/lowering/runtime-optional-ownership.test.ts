import { afterAll, expect, test } from "vitest";
import * as ts from "../ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "../ts7/source-parser-node.js";
import { ArrayOwnership } from "./runtime-optional-ownership.js";

afterAll(closeSourceParser);

/** The ownership of every `const list` in `sources`, in order, and how many
 * symbols the proof resolved. Each function has its own `list`, so a
 * reference's symbol is its enclosing function's. */
function ownership(sources: readonly string[]): { owned: boolean[]; resolved: number } {
  const files = sources.map((source, i) => parseSourceFile(`m${i}.ts`, source, "ts"));
  const declarations = new Map<ts.Node, ts.VariableDeclaration>();
  const functionOf = (node: ts.Node): ts.Node => {
    let at = node;
    while (at.parent && !ts.isFunctionDeclaration(at)) at = at.parent;
    return at;
  };
  for (const file of files)
    ts.walkPreorder(file, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "list")
        declarations.set(functionOf(node), node);
      return undefined;
    });
  const symbols = new Map<ts.Node, ts.Symbol>();
  const declared = new Map<ts.Symbol, ts.Node>();
  for (const [owner, declaration] of declarations) {
    const symbol = { escapedName: "list" } as unknown as ts.Symbol;
    symbols.set(owner, symbol);
    declared.set(symbol, declaration);
  }
  let resolved = 0;
  const proof = new ArrayOwnership(files, {
    symbolOf: (node) => {
      resolved++;
      return symbols.get(functionOf(node)) ?? null;
    },
    declarationOf: (symbol) => declared.get(symbol),
    typeOf: () => null,
    instanceAssignableTo: () => true,
    isGlobal: () => false,
    isArray: () => true,
    fieldKeys: () => [],
    dynamicViewKeys: () => new Set(),
  });
  const owned = [...declarations.values()].map(
    (declaration) => proof.ownerOf(declaration.name as ts.Identifier) !== null,
  );
  return { owned, resolved };
}

test("bindings that share a name are proved by their own references", () => {
  const { owned } = ownership([
    "function a() { const list = [1]; list.push(2); return list[0]; }",
    "function b() { const list = [1]; return list; }",
    "function c() { const list = [1]; for (const x of list) use(x); }",
  ]);
  expect(owned).toEqual([true, false, true]);
});

test("the proof's work grows with the program, not with its square", () => {
  const program = (functions: number): string[] =>
    Array.from(
      { length: functions },
      (_, i) => `function f${i}() { const list = [${i}]; list.push(1); return list[0]; }`,
    );
  const small = ownership(program(20)).resolved;
  const large = ownership(program(80)).resolved;
  expect(large).toBe(small * 4);
});
