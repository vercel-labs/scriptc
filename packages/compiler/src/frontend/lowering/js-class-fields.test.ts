import { afterAll, expect, test } from "vitest";
import * as ts from "../ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "../ts7/source-parser-node.js";
import { constructionPrefix } from "./js-class-fields.js";

afterAll(closeSourceParser);

function classDecl(source: string): ts.ClassDeclaration {
  const file = parseSourceFile("classes.js", source, "js");
  let decl: ts.ClassDeclaration | undefined;
  ts.walkPreorder(file, (node) => {
    if (!decl && ts.isClassDeclaration(node)) decl = node;
  });
  if (!decl) throw new Error("fixture has no class");
  return decl;
}

/** The names a constructor assigns to `this`, which a JavaScript class
 * collects as its fields. */
function assigned(decl: ts.ClassDeclaration): Set<string> {
  const names = new Set<string>();
  ts.walkPreorder(decl, (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.expression.kind === ts.SyntaxKind.ThisKeyword
    )
      names.add(node.left.name.text);
  });
  return names;
}

/** The fixture class's construction prefix, with its constructor
 * assignments as the field names. */
function prefix(source: string, fields?: ReadonlySet<string>) {
  const decl = classDecl(source);
  const names = fields ?? assigned(decl);
  const built = constructionPrefix(decl, null, (name) => names.has(name));
  if (!built) throw new Error("fixture has no construction prefix");
  return { created: [...built.created].sort(), sealed: built.sealed };
}

const READY = `this.ready = true;`;

test("statements that assign fields create them in order", () => {
  expect(prefix(`class A { constructor() { ${READY} this.count = 1; } }`)).toEqual({
    created: ["count", "ready"],
    sealed: true,
  });
});

test("a return at the constructor's top level ends the prefix", () => {
  expect(prefix(`class A { constructor() { ${READY} return; this.count = 1; } }`)).toEqual({
    created: ["ready"],
    sealed: false,
  });
});

test("a return nested in an if, a loop, a switch or a try ends the prefix", () => {
  for (const nested of [
    `if (started) return;`,
    `if (started) { this.count = 0; return; }`,
    `for (let i = 0; i < 2; i++) { if (started) return; }`,
    `while (started) { return; }`,
    `switch (state) { case 1: return; default: break; }`,
    `try { this.load(); } catch { return; }`,
    `try { return; } finally { this.flush(); }`,
  ])
    expect(prefix(`class A { constructor() { ${READY} ${nested} this.count = 1; } }`)).toEqual({
      created: ["ready"],
      sealed: false,
    });
});

test("a field a statement assigns before returning from inside it is not created", () => {
  expect(
    prefix(`class A { constructor() { ${READY} if (started) { this.count = 1; return; } } }`),
  ).toEqual({ created: ["ready"], sealed: false });
});

test("a return inside a nested function or class does not end the prefix", () => {
  for (const nested of [
    `const stop = () => { return; }; stop();`,
    `function helper() { return 1; } helper();`,
    `const stop = function () { return; }; stop();`,
    `const stop = { stop() { return; } }.stop; stop();`,
    `const stop = { get value() { return 1; } }; stop.value;`,
    `class Helper { make() { return 1; } } new Helper();`,
    `const made = class { constructor() { return; } }; made;`,
    `const render = function* () { return; }; render;`,
  ])
    expect(prefix(`class A { constructor() { ${READY} ${nested} this.count = 1; } }`)).toEqual({
      created: ["count", "ready"],
      sealed: true,
    });
});

test("a field declaration is still created when the constructor returns early", () => {
  expect(prefix(`class A { total = 0; constructor() { ${READY} if (started) return; } }`)).toEqual({
    created: ["ready", "total"],
    sealed: false,
  });
});

test("a name that is not a field still ends the prefix", () => {
  // Both names are fields: both assignments create their field.
  expect(
    prefix(
      `class A { constructor() { ${READY} this.helper = make(); this.count = 1; } }`,
      new Set(["count", "helper", "ready"]),
    ),
  ).toEqual({ created: ["count", "helper", "ready"], sealed: true });
  // `helper` is not a field, so its assignment adds a property through the
  // prototype chain or the property bag and ends the prefix.
  expect(
    prefix(
      `class A { constructor() { ${READY} this.helper = make(); this.count = 1; } }`,
      new Set(["count", "ready"]),
    ),
  ).toEqual({ created: ["ready"], sealed: false });
});

test("a derived constructor starts after super() and stops at its own return", () => {
  const decl = classDecl(
    `class A extends B { constructor() { super(); ${READY} if (started) return; this.count = 1; } }`,
  );
  const built = constructionPrefix(decl, { created: new Set(["base"]), sealed: true }, (name) =>
    new Set(["count", "ready"]).has(name),
  );
  expect(built).not.toBeNull();
  expect([...built!.created].sort()).toEqual(["base", "ready"]);
  expect(built!.sealed).toBe(false);
});
