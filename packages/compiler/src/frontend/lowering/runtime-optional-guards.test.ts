import { afterAll, expect, test } from "vitest";
import * as ts from "../ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "../ts7/source-parser-node.js";
import { presentAtUse, reassignedBindings } from "./runtime-optional-guards.js";

afterAll(closeSourceParser);

/** The bindings `reassignedBindings` reports for `source`, sorted. Each
 * binding name appears once in a test body, so a symbol is its name. */
function writtenNames(source: string): string[] {
  const file = parseSourceFile("reassigned.ts", source, "ts");
  const symbols = new Map<string, ts.Symbol>();
  const symbolFor = (name: string): ts.Symbol => {
    let symbol = symbols.get(name);
    if (!symbol) {
      symbol = { escapedName: name, declarations: [] } as unknown as ts.Symbol;
      symbols.set(name, symbol);
    }
    return symbol;
  };
  const reassigned = reassignedBindings(
    [file],
    (node) => (ts.isIdentifier(node) ? symbolFor(node.text) : null),
    () => false,
  );
  return [...symbols.entries()]
    .filter(([, symbol]) => reassigned.has(symbol))
    .map(([name]) => name)
    .sort();
}

/** Every `use(x)` argument in `body`, in source order, with whether a
 * presence proof holds for it. Bindings are matched by name. */
function proofs(body: string, neverReturns?: (call: ts.CallExpression) => boolean): boolean[] {
  const file = parseSourceFile(
    "guards.ts",
    `declare function use(value: unknown): void;\n${body}`,
    "ts",
  );
  const results: boolean[] = [];
  ts.walkPreorder(file, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "use"
    ) {
      const arg = node.arguments.nodes[0];
      if (arg && ts.isIdentifier(arg))
        results.push(
          presentAtUse(arg, {
            sameBinding: (other) => other.text === arg.text,
            isUndefined: (other) => other.text === "undefined",
            ...(neverReturns === undefined ? {} : { neverReturns }),
          }),
        );
    }
    return undefined;
  });
  return results;
}

test("an enclosing condition proves presence in the branch it guards", () => {
  expect(
    proofs(`function f(x: string) {
      if (x !== undefined) use(x);
      if (x === undefined) {} else use(x);
      if (x) use(x);
      if (!x) use(x);
      if (typeof x === "string") use(x);
      if (typeof x !== "undefined") use(x);
      if (x != null) use(x);
      if (x !== null) use(x);
      if (x === "a" || x === "b") use(x);
      if (x instanceof Object) use(x);
    }`),
  ).toEqual([true, true, true, false, true, true, true, false, true, true]);
});

test("short-circuit and conditional operands see their guard", () => {
  expect(
    proofs(`function f(x: string, y: boolean) {
      x !== undefined && use(x);
      x === undefined || use(x);
      x ?? use(x);
      x !== undefined ? use(x) : use(x);
      y && use(x);
    }`),
  ).toEqual([true, true, false, true, false, false]);
});

test("an earlier exit or dereference in an enclosing statement list proves presence", () => {
  expect(
    proofs(`function f(x: { k: number }, items: number[]) {
      if (x === undefined) return;
      use(x);
    }
    function g(x: { k: number }) {
      const k = x.k;
      use(x);
    }
    function h(x: { k: number }) {
      if (x === undefined) { log(); }
      use(x);
    }
    function i(x: { k: number }) {
      for (const n of [1]) {
        if (!x) continue;
        use(x);
      }
      use(x);
    }
    declare function log(): void;`),
  ).toEqual([true, true, false, true, false]);
});

test("optional chains, assignment targets and later arguments do not dereference first", () => {
  expect(
    proofs(`function f(x: { k: number }, o: { k: number }) {
      const a = x?.k;
      use(x);
    }
    function g(x: { k: number }, o: { k: number }) {
      o.k = (use(x), 1);
      x.k = 2;
    }
    function h(x: { k: number }) {
      x.k(use(x));
    }`),
  ).toEqual([false, false, true]);
});

test("a hoisted function declaration cannot rely on earlier statements", () => {
  expect(
    proofs(`function f(x: { k: number }) {
      if (x === undefined) return inner();
      function inner() { use(x); }
      const later = () => use(x);
      return later;
    }`),
  ).toEqual([false, true]);
});

test("a call that never returns exits like a throw", () => {
  // `fail` and `this.fail` are declared to return never; `log` returns.
  const neverReturns = (call: ts.CallExpression): boolean => {
    const callee = call.expression;
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : "";
    return name === "fail";
  };
  const body = `function f(x: string) {
      if (x === undefined) fail("missing");
      use(x);
    }
    function g(x: string) {
      if (x === undefined) { this.fail("missing"); }
      use(x);
    }
    function h(x: string) {
      if (x === undefined) log("missing");
      use(x);
    }`;
  expect(proofs(body, neverReturns)).toEqual([true, true, false]);
  // Without the checker's answer a call is an ordinary statement.
  expect(proofs(body)).toEqual([false, false, false]);
});

test("a call in an optional chain does not exit, whatever its type", () => {
  // Every call named `fail` has type never; `?.` skips the call when its
  // receiver or callee is missing, so the statement completes.
  const neverReturns = (call: ts.CallExpression): boolean => {
    const callee = call.expression;
    const name = ts.isIdentifier(callee)
      ? callee.text
      : ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : "";
    return name === "fail";
  };
  const body = `function f(x: string, maybe: { fail(m: string): never }) {
      if (x === undefined) maybe?.fail("missing");
      use(x);
    }
    function g(x: string) {
      if (x === undefined) { this.helper?.fail("missing"); }
      use(x);
    }
    function h(x: string, fail: (m: string) => never) {
      if (x === undefined) fail?.("missing");
      use(x);
    }
    function i(x: string, maybe: { fail(m: string): never }) {
      if (x === undefined) maybe!.fail("missing");
      use(x);
    }`;
  expect(proofs(body, neverReturns)).toEqual([false, false, false, true]);
});

test("a for-of or for-in head writes the binding it declares or assigns", () => {
  // `var` in a for-in/for-of head is one function-scoped binding the loop
  // writes on every iteration. The expression targets and the destructuring
  // pattern write their bindings the same way.
  expect(
    writtenNames(`declare function use(...values: unknown[]): void;
    function f(
      items: (string | undefined)[],
      table: Record<string, number>,
      pairs: [string, number][],
    ) {
      for (var ofValue of items) use(ofValue);
      for (var inKey in table) use(inKey);
      for (var [firstName, firstCount] of pairs) use(firstName, firstCount);
      for (var inFirstName in table) use(inFirstName);
      for (ofTarget of items) use(ofTarget);
      for (inTarget in table) use(inTarget);
      for ([targetFirst, targetSecond] of pairs) use(targetFirst, targetSecond);
    }`),
  ).toEqual([
    "firstCount",
    "firstName",
    "inFirstName",
    "inKey",
    "inTarget",
    "ofTarget",
    "ofValue",
    "targetFirst",
    "targetSecond",
  ]);
});

test("a per-iteration let or const head keeps its binding", () => {
  // A `let`/`const` head binds a fresh binding per iteration: the closure a
  // guard proved a value for keeps that value, so no proof is withdrawn.
  expect(
    writtenNames(`declare function use(...values: unknown[]): void;
    function f(items: string[], table: Record<string, number>) {
      for (const constant of items) use(constant);
      for (let mutable of items) use(mutable);
      for (const constantKey in table) use(constantKey);
      for (let mutableKey in table) use(mutableKey);
    }`),
  ).toEqual([]);
});

test("the other write forms still count as reassignment", () => {
  expect(
    writtenNames(`declare function use(...values: unknown[]): void;
    function f(items: string[]) {
      var assigned = items[0];
      assigned = items[1];
      var compounded = 0;
      compounded += 1;
      var incremented = 0;
      incremented++;
      var destructured = items[0];
      [destructured] = items;
      var [first, second] = items;
      var redeclared = items[0];
      var redeclared = items[1];
      var untouched = items[0];
      const fixed = items[0];
      use(assigned, compounded, incremented, destructured, first, second, redeclared, untouched, fixed);
    }`),
  ).toEqual(["assigned", "compounded", "destructured", "incremented", "redeclared"]);
});
