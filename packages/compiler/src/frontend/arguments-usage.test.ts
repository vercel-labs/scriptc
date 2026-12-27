import { afterAll, expect, test } from "vitest";
import { argumentsAliasingUnobservable, bodyReadsArguments } from "./arguments-usage.js";
import * as ts from "./ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "./ts7/source-parser-node.js";

afterAll(closeSourceParser);

function firstFunction(source: string): ts.FunctionDeclaration {
  const file = parseSourceFile("scan.js", source, "js");
  const fn = file.statements.nodes.find(ts.isFunctionDeclaration);
  if (fn === undefined) throw new Error("no function declaration");
  return fn;
}

function unobservable(source: string): boolean {
  return argumentsAliasingUnobservable(firstFunction(source));
}

function readsArguments(source: string): boolean {
  return bodyReadsArguments(firstFunction(source));
}

test("a parameter default initializer reads the function's own arguments", () => {
  expect(readsArguments("function f(a, b = arguments.length) { return b; }")).toBe(true);
  expect(readsArguments("function f(a, b = arguments[0]) { return b; }")).toBe(true);
  expect(readsArguments("function f(a = 1) { return a; }")).toBe(false);
});

test("a nested plain function's defaults and body keep their own arguments", () => {
  expect(
    readsArguments("function f() { return function (a = arguments.length) { return a; }; }"),
  ).toBe(false);
  expect(readsArguments("function f() { return { m() { return arguments.length; } }; }")).toBe(
    false,
  );
  expect(readsArguments("function f() { return () => arguments.length; }")).toBe(true);
});

test("a computed property name of a nested function-like reads the enclosing arguments", () => {
  expect(readsArguments("function f() { return { [arguments.length]() { return 1; } }; }")).toBe(
    true,
  );
  expect(readsArguments("function f() { return { get [arguments[0]]() { return 1; } }; }")).toBe(
    true,
  );
  expect(
    readsArguments("function f() { class C { [arguments[0]]() { return 1; } } return C; }"),
  ).toBe(true);
  expect(
    readsArguments("function f() { return { [arguments.length]: function () { return 1; } }; }"),
  ).toBe(true);
  expect(readsArguments("function f() { return { m() { return 1; } }; }")).toBe(false);
});

test("a wide literal of computed method names is scanned in order to its last name", () => {
  const methods = (last: string): string =>
    Array.from({ length: 5000 }, (_, i) => `[k${i}]() { return arguments.length; },`).join("") +
    `[${last}]() { return 1; }`;
  expect(readsArguments(`function f() { return { ${methods("arguments[0]")} }; }`)).toBe(true);
  expect(readsArguments(`function f() { return { ${methods("k")} }; }`)).toBe(false);
});

test("element reads stay unobservable while nothing writes a parameter", () => {
  expect(unobservable("function f(a, b) { return arguments[0] + arguments.length; }")).toBe(true);
  expect(unobservable("function f(a) { var a; return arguments[0]; }")).toBe(true);
  expect(unobservable("function f(a) { var b = 1; return arguments[0] + b; }")).toBe(true);
});

/** The same scan with the standard-apply exemption call-signatures passes:
 * `arguments` as the second argument of a `x.apply(thisArg, arguments)`
 * call. */
function applyForwardingUnobservable(source: string): boolean {
  return argumentsAliasingUnobservable(firstFunction(source), (id) => {
    const call = id.parent;
    return (
      ts.isCallExpression(call) &&
      call.arguments.nodes.length === 2 &&
      call.arguments.nodes[1] === id &&
      ts.isPropertyAccessExpression(call.expression) &&
      call.expression.name.text === "apply"
    );
  });
}

test("apply forwarding reads the elements, so a written parameter keeps it observable", () => {
  // No parameter write: the forwarded list matches the copy, so the wrapper
  // compiles.
  expect(applyForwardingUnobservable("function f(a) { return g.apply(this, arguments); }")).toBe(
    true,
  );
  // A parameter rewritten before the forward would reach the callee through
  // Node's mapped arguments but not through the copy: the refusal stays.
  expect(
    applyForwardingUnobservable(
      "function f(a) { a = sanitize(a); return g.apply(this, arguments); }",
    ),
  ).toBe(false);
});

test("a parameter written by assignment or by a declaration makes element reads observable", () => {
  for (const body of [
    "a = 5;",
    "a++;",
    "var a = 5;",
    "for (var a in o);",
    "for (var a of o);",
    "var { a } = o;",
    "var [a] = o;",
    "function a() {}",
  ]) {
    expect(unobservable(`function f(a, o) { ${body} return arguments[0]; }`), body).toBe(false);
  }
});

test("a computed property name of a nested function-like sees the enclosing arguments", () => {
  // The name is evaluated in the outer scope, so a use there escapes the
  // object or reads its elements like any other use in that scope.
  expect(unobservable("function f(a) { return { [h(arguments)]() { return 1; } }; }")).toBe(false);
  expect(
    unobservable("function f(a) { class C { [h(arguments)]() { return 1; } } return C; }"),
  ).toBe(false);
  expect(unobservable("function f(a) { return { [arguments[0]]() { return 1; } }; }")).toBe(true);
  expect(unobservable("function f(a) { a = 2; return { [arguments[0]]() { return 1; } }; }")).toBe(
    false,
  );
  // The nested method's own body still owns its `arguments`.
  expect(unobservable("function f(a) { return { m() { return arguments[0]; } }; }")).toBe(true);
});
