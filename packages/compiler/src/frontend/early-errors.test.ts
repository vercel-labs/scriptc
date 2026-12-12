import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPreflight, loadProgram } from "./program-node.js";
import * as ts from "./ts7/adapter.js";
import { AstNode } from "./ts7/ast-node.js";

/** The preflight diagnostics of a CommonJS script (sloppy unless it says
 * "use strict"). */
function diagnostics(source: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-early-errors-"));
  writeFileSync(join(directory, "main.cjs"), source);
  const load = loadProgram(join(directory, "main.cjs"));
  try {
    return checkPreflight(load).map((diagnostic) => diagnostic.code);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The preflight diagnostics of an ES module (`.mjs`), the goal symbol the
 * [Await] and top-level-`using` rules differ under. `siblings` names the
 * modules it imports, written beside it. */
function moduleDiagnostics(source: string, siblings: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-early-errors-"));
  writeFileSync(join(directory, "main.mjs"), source);
  for (const [name, text] of Object.entries(siblings)) writeFileSync(join(directory, name), text);
  const load = loadProgram(join(directory, "main.mjs"));
  try {
    return checkPreflight(load).map((diagnostic) => diagnostic.code);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** How many times the preflight pass reads the source text of a string
 * literal, counted at `getStart` — the walk over the trivia in front of the
 * literal that reading it costs. The parse is done before the counter is
 * installed, so only the pass is measured. */
function stringLiteralReads(source: string): number {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-early-errors-"));
  writeFileSync(join(directory, "main.cjs"), source);
  const load = loadProgram(join(directory, "main.cjs"));
  const original = AstNode.prototype.getStart;
  let reads = 0;
  AstNode.prototype.getStart = function (
    this: AstNode,
    sourceFile?: AstNode,
    includeJsDocComment?: boolean,
  ) {
    if (this.kind === ts.SyntaxKind.StringLiteral) reads++;
    return original.call(this, sourceFile, includeJsDocComment);
  };
  try {
    checkPreflight(load);
    return reads;
  } finally {
    AstNode.prototype.getStart = original;
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

test.for([
  // A function body's top-level function declarations are var-scoped, so
  // duplicates are legal in strict code too.
  'function outer() { "use strict"; function d() {} function d() {} }\nouter();',
  "class C { static { function s() {} function s() {} } }\nnew C();",
  // Object literal methods and accessors are sloppy unless they say otherwise.
  "var o = { m() { if (true) function f() {} } };\no.m();",
  "var o = { get g() { { function h() {} function h() {} } return 1; } };\no.g;",
  // A function's own directive makes its body strict, not the code declaring it.
  'if (true) function k() { "use strict"; }',
  '{ function z() { "use strict"; } function z() {} }',
])("Node accepts: %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

test.for([
  ["function outer() { let d; function d() {} }\nouter();", "SC0006"],
  ['(() => { "use strict"; if (true) function f() {} })();', "SC0007"],
  ["class C { m() { if (true) function f() {} } }\nnew C().m();", "SC0007"],
  ['var o = { m() { "use strict"; { function h() {} function h() {} } } };\no.m();', "SC0005"],
])("Node refuses: %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});

test.for([
  // Legal destructuring assignment and for-in/of heads: a variable, a
  // property access, or a pattern of them.
  "var a, b;\n[a, b] = [1, 2];\nconsole.log(a, b);",
  "var o = {};\n({ x: o.y = 1, ...o.rest } = { x: 2 });\nconsole.log(o.y);",
  "var o = {};\n[o.a = 1, ...o.r] = [2];\nconsole.log(o.a);",
  "var a;\nfor ([a] of [[1]]) a;\nfor ({ a } of [{ a: 2 }]) a;\nconsole.log(a);",
  // A rest element and the target of a default hold a pattern as well.
  "var a, b;\n[ ...[a] ] = [[1]];\n[ [b] = [2] ] = [];\nconsole.log(a, b);",
  "var a;\n({ x: [a] = [3] } = {});\nconsole.log(a);",
  // Parentheses are transparent around a target.
  "var a;\n((a)) = 1;\nconsole.log(a);",
  "var a;\n[ ...(a) ] = [1];\nconsole.log(a);",
  // A private name is readable anywhere an enclosing class declares it.
  "class C { #x = 1; m() { return this.#x; } static s() { return new C().#x; } }\nnew C().m();",
  "class C { #x = 1; m() { class D { #x = 2; y = this.#x; } return new D().y; } }\nnew C().m();",
  "class C { #x = 1; m(o) { return #x in o; } }\nnew C().m(new C());",
])("Node accepts (early targets): %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

test.for([
  ["import('a', {}, '');", "SC0008"],
  ["import();", "SC0008"],
  ["import('a', {}, {});", "SC0008"],
  ["import('a') -= 1;", "SC0010"],
  ["var f = function () {};\nf() += 1;", "SC0010"],
  ["var a;\n++a.b();", "SC0010"],
  // A pattern never sits inside parentheses, and an object's rest target
  // takes a reference only.
  ["var a;\n[ ([a]) ] = [[1]];", "SC0010"],
  ["var a;\n({ ...[a] } = {});", "SC0010"],
  ["var C = class { m() { this.#x; } };\nnew C().m();", "SC0009"],
  ["class C { #x; }\nnew C().#y;", "SC0009"],
  // `#x in obj` is readable wherever `#x` is in scope (the accepts list
  // above), and `#x` in no class's scope is a SyntaxError.
  ["class C { #x; }\nconsole.log(#x in {});", "SC0009"],
])("Node refuses (early targets): %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});

/* `await` is a ReservedWord in the contexts whose grammar passes [Await]
 * down: an async function's body and parameters, a class static block, a
 * module's top level — and an arrow's PARAMETERS inherit that, while an
 * arrow's BODY and a class field initializer reset it. Node is the oracle
 * for every row below. */
test.for([
  // [Await] false: a plain function's parameter default, an arrow body, a
  // field initializer, and the IdentifierName slots.
  "function f(a = await) { return a; }\nconsole.log(f(2));",
  "async function f() { (() => { var await = 1; return await; })(); }\nf();",
  "async function f() { function g() { return 1; } return g(); }\nf();",
  "class C { x = await2; }\nnew C();",
  "class C { static { var o = { await: 1 }; console.log(o.await); } }\nnew C();",
  "class C { await() { return 1; } }\nconsole.log(new C().await());",
  // A member's computed name is evaluated where the member is defined, so an
  // async method's own [Await] does not reach its name.
  "function outer() { var await = 'm'; class C { async [await]() {} } return new C(); }\nconsole.log(outer());",
  "function outer() { var await = 'k'; return { async [await]() { return 1; } }; }\nconsole.log(outer());",
  // A function declaration's name takes the enclosing context, and a
  // non-async function expression's name resets [Await] on its own, so the
  // same names are ordinary identifiers where that context is not one.
  "function f() { const C = class await {}; }\nf();",
  // `let`/`const` at the top level of a script are ordinary declarations:
  // the Using bit is what SC0013 reads, and Const carries its own bit.
  "const a = 1;\nlet b = 2;\nconsole.log(a + b);",
])("Node accepts (await as an identifier): %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

/* The checker forces an external-module scope on JavaScript sources, so it
 * reports its own pass-through codes (SC0001) for some programs Node accepts;
 * those are not this rule's, and no early error may name the site. */
test.for([
  "async function f() { const g = function await() {}; }\nf();",
  "function await() {}\nconsole.log(1);",
  "class await {}\nconsole.log(1);",
  // An ordinary function or method body is not an [Await] context, so a name
  // declared there stays an identifier however async the code around it is.
  "async function f() { var o = { m() { class await {} } }; }\nf();",
  "async function f() { var o = { m() { function await() {} } }; }\nf();",
  "class C { m() { function await() {} } }\nnew C().m();",
])("Node accepts (await as a name outside an [Await] context): %s", (source) => {
  expect(diagnostics(source)).not.toContain("SC0011");
});

test.for([
  // The checker already refuses these two with its own diagnostic; the
  // early-error pass names the same site under the rule it belongs to.
  ["async function f() { var await = 1; }\nf();", "SC0011"],
  ["async function f(await) {}\nf();", "SC0011"],
  // tsc accepts these two, and Node does not.
  ["class C { static { ((x = await) => 0); } }\nnew C();", "SC0011"],
  ["async () => { (a = await) => 0; };", "SC0011"],
  // A class's or a function declaration's name is a BindingIdentifier in the
  // enclosing [Await] context, and an async function expression's name is
  // parsed with the expression's own.
  ["async function f() { function await() {} }\nf();", "SC0011"],
  ["async function f() { class await {} }\nf();", "SC0011"],
  ["const g = async function await() {};", "SC0011"],
  ["async function f() { const C = class await {}; }\nf();", "SC0011"],
  ["async function f() { async function await() {} }\nf();", "SC0011"],
  // A static block is an [Await] context of its own, and a declaration name
  // inside one inherits it.
  ["class C { static { function await() {} } }", "SC0011"],
  ["async function f() { { function await() {} } }\nf();", "SC0011"],
])("Node refuses (await as an identifier): %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});

test.for([
  // A module's top level is an [Await] context, but a destructuring rename's
  // property name is an IdentifierName there, not a binding, and so are a
  // class element's name and an object literal's key.
  "const { await: renamed } = { await: 1 };\nconsole.log(renamed);",
  "function f({ await: renamed }) { return renamed; }\nconsole.log(f({ await: 2 }));",
  "class C { await = 1; }\nconsole.log(new C().await);",
  "class C { static { var o = { await: 1 }; console.log(o.await); } }\nnew C();",
])("Node accepts (await as an IdentifierName in a module): %s", (source) => {
  expect(moduleDiagnostics(source)).toEqual([]);
});

/* The Module goal symbol reserves `await` before any [Await] parameter is
 * asked for (13.1.1), so the scopes that reset [Await] in a script do not
 * make it an identifier here: the same `var await` inside a plain function,
 * an arrow body or a class field initializer is a SyntaxError in a `.mjs`
 * file Node accepts in a `.cjs` one. */
test.for([
  ["function f() { var await = 1; }\nf();", "SC0011"],
  ["class C { m() { var await = 1; } }\nnew C();", "SC0011"],
  ["function f() { function g(await) { return await; } }\nf();", "SC0011"],
  ["const g = () => await;\ng;", "SC0011"],
  ["class C { x = await }\nnew C();", "SC0011"],
  ["class C { x = () => await }\nnew C();", "SC0011"],
  ["function f() { await: for (;;) break await; }\nf();", "SC0011"],
])("Node refuses (await in module code, where no scope resets it): %s", ([source, code]) => {
  expect(moduleDiagnostics(source!)).toContain(code);
});

test.for([
  // The script goal's answer to the same programs: the scopes reset [Await],
  // so the word stays an identifier — the module rule must not reach here.
  // The checker's own pass-through code (SC0001, see the accepts group above)
  // may name the site; no early error may.
  "function f() { var await = 1; return await; }\nconsole.log(f());",
  "var await = 1;\nconst g = () => await;\nconsole.log(g());",
  "var await = 1;\nclass C { x = await }\nnew C();",
  "function f() { await: for (;;) break await; }\nf();",
])("Node accepts (await in a script, where [Await] resets): %s", (source) => {
  expect(diagnostics(source)).not.toContain("SC0011");
});

test.for([
  // The binding side of the same pattern is a BindingIdentifier, and in a
  // module that is the reserved word.
  ["var await = 1;\nconsole.log(await);", "SC0011"],
  ["const { await } = { await: 1 };\nconsole.log(await);", "SC0011"],
])("Node refuses (await as a binding in a module): %s", ([source, code]) => {
  expect(moduleDiagnostics(source!)).toContain(code);
});

/* A specifier has two identifier slots and only the exported side is a
 * ModuleExportName: `x as await` on an export and `await as x` on an import
 * spell a name the other module sees, while the local binding, the local
 * reference, and a plain `import { await }` are Identifiers and so reserved
 * words in a module. A re-export clause moves the referenced name to the
 * other module as well. */
test.for([
  ['import { x as await } from "./m.mjs";', "SC0011"],
  ['import { await } from "./m.mjs";', "SC0011"],
  // A namespace IMPORT binds a local name (there is no exported-name side),
  // so it stays a BindingIdentifier where `export * as` spells a name.
  ['import * as await from "./m.mjs";', "SC0011"],
  ["const x = 1;\nexport { await as x };", "SC0011"],
  ["export { await };", "SC0011"],
])("Node refuses (await bound or referenced by a specifier): %s", ([source, code]) => {
  expect(moduleDiagnostics(source!, { "m.mjs": "export const x = 1;" })).toContain(code);
});

test.for([
  ['import { await as x } from "./m.mjs";\nconsole.log(x);', "export const x = 1;"],
  ["const x = 1;\nexport { x as await };", ""],
  ['export { await } from "./m.mjs";', "export const x = 1;"],
  ['export { await as x } from "./m.mjs";', "export const x = 1;"],
  // `export * as await` spells the re-exported namespace with a
  // ModuleExportName, so the name binds nothing and stays open in a module.
  ['export * as await from "./m.mjs";', "export const x = 1;"],
])("Node accepts (await as a specifier's exported name): %s", ([source, sibling]) => {
  expect(moduleDiagnostics(source!, { "m.mjs": sibling! })).not.toContain("SC0011");
});

test.for([
  // ContainsArguments stops at a function expression and never sees a
  // method's own arguments or a computed element name.
  "class C { x = function () { return arguments.length; }; }\nnew C().x();",
  "class C { m() { return arguments.length; } }\nnew C().m();",
  "class C { [arguments2] = 1; }\nnew C();",
])("Node accepts (arguments outside a field initializer): %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

test.for([
  ["class C { x = arguments; }\nnew C();", "SC0012"],
  ["class C { static x = arguments; }\nnew C();", "SC0012"],
  ["class C { x = (() => arguments); }\nnew C().x();", "SC0012"],
  ["class C { static { arguments; } }\nnew C();", "SC0012"],
])("Node refuses (arguments in a field initializer): %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});

test.for([
  // A block, a function body, and a class static block all admit `using`.
  "{ class R { [Symbol.dispose]() {} } using r = new R(); }",
  "function f() { class R { [Symbol.dispose]() {} } using r = new R(); }\nf();",
  "class C { static { class R { [Symbol.dispose]() {} } using r = new R(); } }\nnew C();",
])("Node accepts (nested using): %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

test.for([
  ["class R { [Symbol.dispose]() {} }\nusing r = new R();", "SC0013"],
  ["class R { [Symbol.dispose]() {} }\nawait using r = new R();", "SC0013"],
])("Node refuses (script-top-level using): %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});

test.for([
  // Strict mode narrows the assignment target: `eval` and `arguments` stay
  // ordinary names in sloppy code and as property names.
  "var [eval2] = [1];\nconsole.log(eval2);",
  "var o = {};\no.eval = 1;\nconsole.log(o.eval);",
])("Node accepts (sloppy eval/arguments targets): %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

test.for([
  ['"use strict";\narguments = 1;', "SC0014"],
  ['"use strict";\n([eval] = [1]);', "SC0014"],
  ['"use strict";\nfor (arguments of [1]) break;', "SC0014"],
  ["'use strict';\neval = 1;", "SC0014"],
  // A comment in front of the directive is trivia, not a statement: the
  // prologue still opens the file.
  ['/* a prologue */\n"use strict";\narguments = 1;', "SC0014"],
])("Node refuses (strict eval/arguments targets): %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});

test.for([
  // A directive prologue holds the literal as written, not the string it
  // denotes: an escape gives the same StringValue and leaves the code sloppy
  // (ECMA-262 §11.2.1), which Node agrees with. The checker's forced module
  // scope reports its own pass-through code here; this rule must not add
  // SC0014 on top of it.
  '"\\u0075se strict";\neval = 1;',
  'function f() { "\\u0075se strict";\narguments = 1; }\nf();',
  // The escape still leaves the code sloppy when a comment comes first.
  '/* a prologue */\n"\\u0075se strict";\neval = 1;',
])("Node accepts (escaped directive prologue): %s", (source) => {
  expect(diagnostics(source)).not.toContain("SC0014");
});

/* Every assignment whose target needs the strictness of its scope asks that
 * scope's prologue, and the prologue answers from the directive's text as
 * written — read through getText(), which walks back over the comment in
 * front of it. The answer is kept per statement list, so the reads must not
 * grow with the number of assignments in the file. */
test("a prologue's text is read once per statement list, not once per assignment", () => {
  const directive = `/*${"a".repeat(10_000)}*/\n"use strict";\n`;
  const reads = (assignments: number) =>
    stringLiteralReads(directive + "arguments = 1;\n".repeat(assignments));
  expect(reads(64)).toBe(reads(1));
});

test.for([
  // A `var` in the catch block is Annex B's, and a nested block is a
  // different Block.
  "try {} catch (e) { var e; }\nconsole.log(typeof e);",
  "try { throw 1; } catch (e) { { function e() {} } }",
])("Node accepts (catch block declarations): %s", (source) => {
  expect(diagnostics(source)).toEqual([]);
});

test.for([
  ["try {} catch (e) { function e() {} }", "SC0015"],
  ['"use strict";\ntry {} catch (e) { function e() {} }', "SC0015"],
  ["try {} catch ([e]) { function e() {} }", "SC0015"],
])("Node refuses (catch parameter redeclared): %s", ([source, code]) => {
  expect(diagnostics(source!)).toContain(code);
});
