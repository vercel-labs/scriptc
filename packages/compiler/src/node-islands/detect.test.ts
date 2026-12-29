import { afterAll, describe, expect, test } from "vitest";
import { closeSourceParser, parseSourceFile } from "../frontend/ts7/source-parser-node.js";
import { scanModule, scanModuleFacts } from "./detect.js";

afterAll(() => closeSourceParser());

let serial = 0;
/** The markers of one JavaScript module as `rule reason` strings. */
function markers(source: string, ext = "cjs"): string[] {
  const sf = parseSourceFile(`/virtual/m${serial++}.${ext}`, source, "js");
  return scanModule(sf).map((m) => `${m.rule} ${m.reason}`);
}

describe("R1 runtime markers", () => {
  test("R1.1 code from strings", () => {
    // A bare eval() is also a sloppy-mode construct (R2.4 direct-eval).
    expect(markers("eval(code);")).toEqual(["R1.1 code-from-string", "R2.4 direct-eval"]);
    expect(markers("(0, eval)(code);")).toEqual(["R1.1 code-from-string"]);
    expect(markers("const f = new Function('a', 'return a');")).toEqual(["R1.1 code-from-string"]);
    expect(markers("const f = Function('a', body);")).toEqual(["R1.1 code-from-string"]);
    expect(markers("const vm = require('node:vm');")).toEqual(["R1.1 vm"]);
    expect(markers("import vm from 'vm';", "mjs")).toEqual(["R1.1 vm"]);
  });

  test("R1.1 exceptions: the global-object idiom and a capability probe in try", () => {
    expect(markers("const g = Function('return this')();")).toEqual([]);
    expect(markers("let ok; try { new Function(''); ok = true; } catch { ok = false; }")).toEqual(
      [],
    );
  });

  test("R1.2 dynamic module loading", () => {
    expect(markers("require(name);")).toEqual(["R1.2 dynamic-require"]);
    expect(markers("import(`./${x}.js`);", "mjs")).toEqual(["R1.2 dynamic-import"]);
    expect(markers("const r = createRequire(import.meta.url); r(spec);", "mjs")).toEqual([
      "R1.2 dynamic-require",
    ]);
    expect(markers("require('./a' + '.js'); require.resolve(name); import('./b.js');")).toEqual([]);
  });

  test("R1.3 native addons", () => {
    expect(markers("require('./build/addon.node');")).toEqual(["R1.3 native-addon"]);
    expect(markers("const b = require('bindings')('addon');")).toEqual(["R1.3 native-addon"]);
    // process.dlopen lowers to the runtime's Node-API loader, so it is not
    // a marker; a static .node require still is.
    expect(markers("process.dlopen(module, path);")).toEqual([]);
  });

  test("R1.4 loader and require hooks", () => {
    expect(markers("require.extensions['.coffee'] = compile;")).toEqual(["R1.4 loader-hook"]);
    expect(markers("delete require.cache[key];")).toEqual(["R1.4 loader-hook"]);
    expect(markers("const Module = require('module'); Module._load = load;")).toEqual([
      "R1.4 loader-hook",
    ]);
    expect(markers("const m = require('node:module'); m.registerHooks({});")).toEqual([
      "R1.4 loader-hook",
    ]);
    expect(markers("require('require-in-the-middle');")).toEqual(["R1.4 loader-hook"]);
  });

  test("R1.5 engine internals", () => {
    expect(markers("process.binding('fs');")).toEqual(["R1.5 engine-internal"]);
    expect(markers("const v8 = require('v8'); v8.setFlagsFromString('--x');")).toEqual([
      "R1.5 engine-internal",
    ]);
    expect(markers("global.gc();")).toEqual(["R1.5 engine-internal"]);
  });

  test("R1.6 runtime-only globals", () => {
    expect(markers("const r = new WeakRef(o);")).toEqual([]);
    expect(markers("const cb = () => {}; const f = new FinalizationRegistry(cb);")).toEqual([]);
    expect(markers("if (typeof WeakRef !== 'undefined') {}")).toEqual([]);
    expect(markers("const o = { WeakRef: 1 }; o.WeakRef;")).toEqual([]);
  });
});

describe("R2 object-model markers", () => {
  test("R2.1 constructor functions lower to the object model", () => {
    // A constructor function is an ordinary object: `new F()` builds an
    // instance whose prototype is `F.prototype`, a write reaches that
    // prototype's property table, `util.inherits` retargets it, and
    // `A.call(this, …)` runs the base constructor on the new object. The
    // pre-scan marks none of them; the lowering's refusals decide what a
    // constructor shape costs.
    expect(markers("function F() {} const f = new F();")).toEqual([]);
    expect(markers("function F() {} F.prototype.m = function () {};")).toEqual([]);
    expect(markers("function F() {} F.prototype = { m() {} };")).toEqual([]);
    expect(markers("const util = require('util'); util.inherits(A, B);")).toEqual([]);
    // `this` in a plain function keeps the conservative sloppy-this marker
    // (decision S2): the file cannot see a call site in another module.
    expect(markers("function Child() { Parent.call(this, 1); }")).toEqual(["R2.4 sloppy-this"]);
    expect(markers("class C {} const c = new C();")).toEqual([]);
    // Constructing a bound function is the one constructor shape left: the
    // runtime constructs the function it was handed, not the target Node
    // constructs with the bound arguments.
    expect(markers("function F() {} const f = new (F.bind(null))(1);")).toEqual([
      "R2.1 constructor-function",
    ]);
    expect(
      markers("function wrap(fn) { return function () { return fn.apply(this, arguments); }; }"),
    ).toEqual(["R2.4 sloppy-this"]);
  });

  test("R2.2 prototype mutation", () => {
    // The call forms lower in the dynamic object model; only the
    // `__proto__` write forms island.
    expect(markers("Object.setPrototypeOf(a, b);")).toEqual([]);
    expect(markers("o.__proto__ = p;")).toEqual(["R2.2 prototype-write"]);
    expect(markers("const o = { __proto__: base };")).toEqual(["R2.2 prototype-write"]);
    // The transpiled-Error idiom and null-prototype dictionaries stay.
    expect(
      markers(
        "class E extends Error { constructor() { super(); Object.setPrototypeOf(this, E.prototype); } }",
      ),
    ).toEqual([]);
    expect(markers("const d = { __proto__: null };")).toEqual([]);
    // A target rooted at a builtin mutates the runtime's own objects: that
    // patch must behave the way the island answers.
    expect(markers("Object.setPrototypeOf(Array.prototype, x);")).toEqual([
      "R2.2 prototype-write",
    ]);
    expect(markers("Object.setPrototypeOf(Array, x);")).toEqual(["R2.2 prototype-write"]);
  });

  test("R2.3 shape mutation outside the checker's view", () => {
    // An object the program builds keeps a definition in its own property
    // table (a literal passed here becomes a checked-dynamic object, and an
    // instance keeps it in its property bag).
    expect(markers("Object.defineProperty(o, 'k', { get() { return 1; } });")).toEqual([]);
    expect(markers("Object.defineProperties(o, { k: { get() { return 1; } } });")).toEqual([]);
    expect(markers("const o = {}; o.__defineGetter__('g', f);")).toEqual(["R2.3 define-property"]);
    // A class in a scanned module is a dynamic object with a live
    // prototype: a write or a definition there lands in its property table.
    expect(markers("class C {} C.prototype.extra = 1;")).toEqual([]);
    expect(
      markers("class C {} Object.defineProperty(C.prototype, k, { get() { return 1; } });"),
    ).toEqual([]);
    expect(markers("class C {} delete C.prototype.m;")).toEqual([]);
    // A definition on a builtin patches the builtin every module shares.
    expect(markers("Object.defineProperty(Array.prototype, 'last', { value: f });")).toEqual([
      "R2.3 define-property",
    ]);
    expect(markers("Object.defineProperty(Math, 'trunc2', { value: f });")).toEqual([
      "R2.3 define-property",
    ]);
    // Module objects and interop helpers build module records.
    expect(markers("Object.defineProperty(exports, '__esModule', { value: true });")).toEqual([]);
    expect(
      markers(
        "var __createBinding = function (o, m, k) { Object.defineProperty(o, k, { enumerable: true, get: function () { return m[k]; } }); };",
      ),
    ).toEqual([]);
  });

  test("R2.4 sloppy-mode semantics", () => {
    expect(markers("with (o) { x; }")).toEqual(["R2.4 with"]);
    expect(markers("function f(a) { arguments[0] = 1; return a; }")).toEqual([
      "R2.4 sloppy-arguments",
    ]);
    expect(markers("function f(a) { a = 2; return arguments[0]; }")).toEqual([
      "R2.4 sloppy-arguments",
    ]);
    expect(markers("function f() { return arguments.callee; }")).toEqual(["R2.4 sloppy-arguments"]);
    expect(markers("var n = 010;")).toEqual(["R2.4 sloppy-mode"]);
    expect(markers("var x = 1; delete x;")).toEqual(["R2.4 sloppy-mode"]);
    // Strict code: a prologue, an ES module, a class body.
    expect(markers("'use strict'; function f(a) { a = 2; return arguments[0]; }")).toEqual([]);
    expect(markers("export function f(a) { a = 2; return arguments[0]; }", "mjs")).toEqual([]);
    expect(markers("class C { m(a) { a = 2; return arguments[0]; } }")).toEqual([]);
  });

  test("R2.4 direct eval in sloppy mode", () => {
    expect(markers("eval(code);")).toEqual(["R1.1 code-from-string", "R2.4 direct-eval"]);
    expect(markers("function f() { return eval('x'); }")).toEqual([
      "R1.1 code-from-string",
      "R2.4 direct-eval",
    ]);
    // Indirect, aliased and builtin-object calls read no local scope.
    expect(markers("(0, eval)(code);")).toEqual(["R1.1 code-from-string"]);
    // An aliased eval is not a call the scan recognizes as code-from-string.
    expect(markers("const e = eval; e(code);")).toEqual([]);
    expect(markers("globalThis.eval(code);")).toEqual(["R1.1 code-from-string"]);
    expect(markers("function eval(code) { return code; } eval('x');")).toEqual([]);
    // Strict code's direct eval cannot see the caller's scope: no marker.
    expect(markers("'use strict'; eval(code);")).toEqual(["R1.1 code-from-string"]);
    expect(markers("export function f() { return eval('x'); }", "mjs")).toEqual([
      "R1.1 code-from-string",
    ]);
  });

  test("R2.4 Annex B block functions in sloppy mode", () => {
    // A block-level function declaration also creates a var-like binding in
    // the enclosing function (Annex B.3.2).
    expect(markers("if (x) { function f() {} f(); }")).toEqual(["R2.4 annexb-block-function"]);
    expect(markers("{ function f() {} }")).toEqual(["R2.4 annexb-block-function"]);
    expect(markers("function g() { { function f() {} } }")).toEqual(["R2.4 annexb-block-function"]);
    // A declaration in a function body or at the top level is ordinary, and
    // a strict block declaration is block-scoped.
    expect(markers("function f() {}")).toEqual([]);
    expect(markers("function g() { function f() {} }")).toEqual([]);
    expect(markers("'use strict'; if (x) { function f() {} }")).toEqual([]);
    expect(markers("export function g() { if (x) { function f() {} } }", "mjs")).toEqual([]);
  });

  test("R2.4 'this' in a plain sloppy call (decision S2)", () => {
    // A plain call's `this` is the global object in sloppy mode and
    // undefined in strict mode: the file cannot see its call sites, so any
    // plain function's `this` marks the module.
    expect(markers("function f() { return this; }")).toEqual(["R2.4 sloppy-this"]);
    expect(markers("const f = function () { return this; };")).toEqual(["R2.4 sloppy-this"]);
    expect(markers("function f() { const g = () => this; return g(); }")).toEqual([
      "R2.4 sloppy-this",
    ]);
    expect(markers("function f() { return { m() { return this; } }; }")).toEqual([]);
    // A receiver-carrying call, a class body, a class member initializer,
    // top-level `this` (the exports object) and strict code carry no marker.
    expect(markers("const o = { m() { return this; } }; o.m();")).toEqual([]);
    // A property-assigned function expression is indistinguishable from a
    // bare-call site in another module: conservative marking (S2).
    expect(markers("const o = { m: function () { return this; } };")).toEqual(["R2.4 sloppy-this"]);
    expect(markers("class C { m() { return this; } static s = this; }")).toEqual([]);
    expect(markers("this.x = 1;")).toEqual([]);
    expect(markers("'use strict'; function f() { return this; }")).toEqual([]);
    expect(markers("export function f() { return this; }", "mjs")).toEqual([]);
  });

  test("R2.4 receiver-proven functions stay native (decision S5)", () => {
    const sloppy = (source: string) => markers(source).filter((m) => m.startsWith("R2.4"));
    // Native passes the receiver for both shapes: `new X()` and a
    // `X.prototype.name` method. Marking them would move native passes.
    expect(sloppy("function Ctor() { this.x = 1; } new Ctor();")).toEqual([]);
    expect(sloppy("const Ctor = function () { this.x = 1; }; new Ctor();")).toEqual([]);
    expect(sloppy("function M() {} M.prototype.m = function () { return this; };")).toEqual([]);
    // The name is also called plainly, so the receiver is not proven.
    expect(sloppy("function Ctor() { return this; } new Ctor(); Ctor();")).toEqual([
      "R2.4 sloppy-this",
    ]);
    // A callback's receiver belongs to its callee, which the file cannot
    // see: conservative marking (S2).
    expect(sloppy("function f() { return this; } [1].map(f);")).toEqual(["R2.4 sloppy-this"]);
  });

  test("R2.5 builtin and global patching", () => {
    expect(markers("Array.prototype.last = function () {};")).toEqual(["R2.5 builtin-write"]);
    expect(markers("Promise = Bluebird;")).toEqual(["R2.5 builtin-write"]);
    expect(markers("globalThis.fetch = f;")).toEqual(["R2.5 builtin-write"]);
    // A write rooted at the global object that names no builtin extends the
    // program's own namespace: modules compiled together share the one
    // global object, so the write reads back exactly what was written.
    expect(markers("globalThis.myNamespacedKey = v;")).toEqual([]);
    expect(markers('globalThis["@effect/Fiber/current"] = v;')).toEqual([]);
    expect(markers("globalThis[computedKey] = v;")).toEqual([]);
    expect(markers('globalThis["Array"] = v;')).toEqual(["R2.5 builtin-write"]);
    // The root spelling decides even where a local declaration shadows the
    // builtin's name: globalThis.Array reads the real one.
    expect(markers("const Array = X; globalThis.Array = v;")).toEqual(["R2.5 builtin-write"]);
    expect(markers("const fs = require('fs'); fs.close = patched;")).toEqual([
      "R2.5 builtin-patch",
    ]);
    expect(markers("const p = new Proxy(t, h);")).toEqual([]);
    // Modeled process state and tuning knobs stay; so do redeclared names.
    expect(
      markers(
        "process.exitCode = 1; process.env.X = 'y'; Error.stackTraceLimit = 50; Error.prepareStackTrace = void 0;",
      ),
    ).toEqual([]);
    expect(markers("var Promise = require('bluebird'); Promise.config = {};")).toEqual([]);
  });
});

describe("R2.5 builtin patches (H3.1)", () => {
  /** The markers and the member each builtin patch names. */
  function patches(source: string, ext = "cjs"): string[] {
    const sf = parseSourceFile(`/virtual/p${serial++}.${ext}`, source, "js");
    return scanModuleFacts(sf).markers.map(
      (m) => `${m.reason} ${m.member === undefined ? "-" : m.member}`,
    );
  }

  test("a write through the CommonJS object is a builtin patch", () => {
    expect(patches("const fs = require('fs'); fs.readFileSync = f;")).toEqual([
      "builtin-patch fs.readFileSync",
    ]);
  });

  test("createRequire(), casts and aliases resolve to the same object", () => {
    expect(
      patches(
        "const r = createRequire(import.meta.url); const fs = r('node:fs') as typeof import('fs'); (fs as { readFileSync: unknown }).readFileSync = f;",
        "mjs",
      ),
    ).toEqual(["builtin-patch fs.readFileSync"]);
    expect(
      patches(
        "const r = createRequire(import.meta.url); const fs = r('node:fs') as typeof import('fs'); const m = fs as { readFileSync: unknown }; m.readFileSync = f;",
        "mjs",
      ),
    ).toEqual(["builtin-patch fs.readFileSync"]);
  });

  test("a default import is the CommonJS object", () => {
    expect(patches("import fs from 'node:fs'; fs.writeFileSync = f;", "mjs")).toEqual([
      "builtin-patch fs.writeFileSync",
    ]);
  });

  test("defineProperty, Object.assign, delete and bind are patches too", () => {
    expect(
      patches("const fs = require('fs'); Object.defineProperty(fs, 'readFileSync', { value: f });"),
    ).toEqual(["builtin-patch fs.readFileSync"]);
    expect(patches("const fs = require('fs'); Object.assign(fs, { readFileSync: f });")).toEqual([
      "builtin-patch fs.readFileSync",
    ]);
    expect(patches("const fs = require('fs'); Object.assign(fs, source);")).toEqual([
      "builtin-patch fs.*",
    ]);
    expect(patches("const fs = require('fs'); delete fs.readFileSync;")).toEqual([
      "builtin-patch fs.readFileSync",
    ]);
    expect(
      patches("const fs = require('fs'); fs.readFileSync = fs.readFileSync.bind(fs);"),
    ).toEqual(["builtin-patch fs.readFileSync"]);
  });

  test("writes Node itself refuses are not patches", () => {
    // A namespace import is not the CommonJS object: Node throws on the
    // write, and the module stays as it is today.
    expect(patches("import * as fs from 'node:fs'; fs.x = 1;", "mjs")).toEqual(["builtin-write -"]);
    expect(patches("import { readFileSync } from 'node:fs'; readFileSync(p);", "mjs")).toEqual([]);
    expect(patches("const fs = { readFileSync: 1 }; fs.readFileSync = 2;")).toEqual([]);
    expect(patches("process.exitCode = 1;")).toEqual([]);
  });
});

describe("builtin aliases follow lexical bindings (#2919)", () => {
  /** The markers and the member each names, as `reason member` strings. */
  function facts(source: string, ext = "cjs"): { patches: string[]; reads: string[] } {
    const sf = parseSourceFile(`/virtual/b${serial++}.${ext}`, source, "js");
    const scanned = scanModuleFacts(sf);
    return {
      patches: scanned.markers.map((m) => `${m.reason} ${m.member === undefined ? "-" : m.member}`),
      reads: scanned.cjsReads.map((read) => read.member),
    };
  }

  test("a parameter that reuses an alias name is the argument", () => {
    // The Sentry SDK shape: `data` inside annotate is the call's argument,
    // while the module-level alias is still patched by the outer write.
    expect(
      facts(
        "const data = require('node:path'); function annotate(data) { data.sdkProcessingMetadata = 1; return data.sdkProcessingMetadata; } data.sdkProcessingMetadata = 1;",
      ).patches,
    ).toEqual(["builtin-patch path.sdkProcessingMetadata"]);
  });

  test("a block-local declaration masks the alias inside its block only", () => {
    expect(
      facts(
        "const fs = require('fs'); { const fs = require('node:path'); fs.join = f; } fs.readFileSync = f;",
      ).patches,
    ).toEqual(["builtin-patch path.join", "builtin-patch fs.readFileSync"]);
  });

  test("a hoisted var masks the alias for the whole function", () => {
    expect(
      facts("const fs = require('fs'); function f() { fs.readFileSync = g; { var fs = {}; } }")
        .patches,
    ).toEqual([]);
  });

  test("a nested function captures the outer alias", () => {
    expect(
      facts("const fs = require('fs'); function patch() { fs.readFileSync = f; }").patches,
    ).toEqual(["builtin-patch fs.readFileSync"]);
    // A default import is captured the same way.
    expect(
      facts("import fs from 'node:fs'; function f(fs) { fs.x = 1; } fs.readFileSync = g;", "mjs")
        .patches,
    ).toEqual(["builtin-patch fs.readFileSync"]);
  });

  test("aliases created in a shadowed scope keep their own identity", () => {
    expect(
      facts(
        "const path = require('path'); function f(path) { const fs = require('fs'); fs.readFileSync = g; path.join = h; } path.join = i;",
      ).patches,
    ).toEqual(["builtin-patch fs.readFileSync", "builtin-patch path.join"]);
  });

  test("createRequire results follow their binding when captured or shadowed", () => {
    expect(
      facts(
        "const r = createRequire(import.meta.url); const fs = r('node:fs'); function patch(r) { const fs = r('node:path'); fs.join = g; } fs.readFileSync = f;",
        "mjs",
      ).patches,
    ).toEqual(["builtin-patch fs.readFileSync"]);
  });

  test("an uninitialized var redeclaration keeps the alias it shares a scope with", () => {
    expect(
      facts("var fs = require('fs'); var fs; fs.readFileSync = g; fs.readFileSync(p);"),
    ).toEqual({ patches: ["builtin-patch fs.readFileSync"], reads: ["fs.readFileSync"] });
  });

  test("a catch parameter masks the alias inside its block only", () => {
    expect(
      facts(
        "const fs = require('fs'); try { f(); } catch (fs) { fs.readFileSync(p); } fs.readFileSync = g;",
      ),
    ).toEqual({ patches: ["builtin-patch fs.readFileSync"], reads: [] });
    expect(
      facts(
        "const fs = require('fs'); try { f(); } catch ({ fs }) { fs.readFileSync(p); } fs.readFileSync(p);",
      ),
    ).toEqual({ patches: [], reads: ["fs.readFileSync"] });
  });

  test("patch forms and reads through a shadowed name stay local", () => {
    expect(
      facts(
        "const fs = require('fs'); function f(fs) { Object.assign(fs, { readFileSync: g }); delete fs.readFileSync; fs.readFileSync(p); } fs.readFileSync(p);",
      ),
    ).toEqual({ patches: [], reads: ["fs.readFileSync"] });
  });
});

test("CommonJS object reads are recorded for the patch check (H3.4)", () => {
  const reads = (source: string, ext = "cjs"): string[] => {
    const sf = parseSourceFile(`/virtual/r${serial++}.${ext}`, source, "js");
    return scanModuleFacts(sf).cjsReads.map((read) => read.member);
  };
  expect(reads("const fs = require('fs'); fs.readFileSync(p);")).toEqual(["fs.readFileSync"]);
  expect(reads("import { readFileSync } from 'node:fs'; readFileSync(p);", "mjs")).toEqual([]);
  // A write is not a read; an ES module read through the namespace import
  // is not the CommonJS object either.
  expect(reads("const fs = require('fs'); fs.readFileSync = f;")).toEqual([]);
  expect(reads("import fs from 'node:fs'; fs.readFileSync(p);", "mjs")).toEqual([
    "fs.readFileSync",
  ]);
  expect(reads("import * as fs from 'node:fs'; fs.readFileSync(p);", "mjs")).toEqual([]);
  // Bracket notation: a literal key names the member, a computed one reads
  // a member the scan cannot name.
  expect(reads("const fs = require('fs'); fs['readFileSync'](p);")).toEqual(["fs.readFileSync"]);
  expect(reads("const fs = require('fs'); fs[name](p);")).toEqual(["fs.*"]);
  expect(reads("const fs = require('fs'); fs['readFileSync'] = f;")).toEqual([]);
  // Destructuring reads each property it takes when it runs.
  expect(reads("const { readFileSync } = require('node:fs');")).toEqual(["fs.readFileSync"]);
  expect(reads("const fs = require('fs'); const { readFileSync: read, ...rest } = fs;")).toEqual([
    "fs.readFileSync",
    "fs.*",
  ]);
  expect(reads("const { promises: { readFile } } = require('fs');")).toEqual([
    "fs.promises",
    "fs.promises.readFile",
  ]);
  expect(
    reads("import fs from 'node:fs'; let readFileSync; ({ readFileSync } = fs);", "mjs"),
  ).toEqual(["fs.readFileSync"]);
  // A namespace import is not the CommonJS object.
  expect(reads("import * as fs from 'node:fs'; const { readFileSync } = fs;", "mjs")).toEqual([]);
});

test("global reads are recorded for the implicit-global check (H3.4)", () => {
  const globals = (source: string, ext = "cjs", kind: "js" | "ts" = "js"): string[] => {
    const sf = parseSourceFile(`/virtual/g${serial++}.${ext}`, source, kind);
    return scanModuleFacts(sf).globalReads.map((read) => read.name);
  };
  // A name the module declares nowhere resolves on the global object at
  // run time, where an island's sloppy write can create it.
  expect(globals("counter = 1; console.log(counter);")).toEqual(["counter"]);
  expect(globals("if (typeof flag === 'boolean') flag.run();")).toEqual(["flag"]);
  expect(globals("const o = { counter };")).toEqual(["counter"]);
  expect(globals("for (key in source) {}")).toEqual(["source"]);
  expect(globals("use(value);")).toEqual(["use", "value"]);
  // Declared names, builtins and the CommonJS module scope are not global
  // reads, and property names, labels and write targets are not reads.
  expect(globals("const counter = 1; console.log(counter);")).toEqual([]);
  expect(globals("console.log(process.env.HOME, Buffer.from('x'), globalThis.x);")).toEqual([]);
  expect(globals("const r = require('r'); module.exports = exports;")).toEqual([]);
  expect(
    globals("const o = {}; o.counter = 1; counter = 2; counter++; label: break label;"),
  ).toEqual([]);
  // A TypeScript module's type positions and declaration names are not
  // value reads: only a name used as a value can resolve on the global.
  expect(
    globals(
      "interface Payload { n: number }\nconst p: Payload = { n: 1 };\nconsole.log(p);",
      "ts",
      "ts",
    ),
  ).toEqual([]);
  expect(
    globals("type Id<T> = T;\nfunction id<T>(value: T): T { return value; }\nid(1);", "ts", "ts"),
  ).toEqual([]);
  expect(globals("enum Mode { On }\nconsole.log(Mode.On);", "ts", "ts")).toEqual([]);
});

test("markers come back in source order with their locations", () => {
  const source = "Object.setPrototypeOf(a, b);\neval(x);\n";
  const sf = parseSourceFile(`/virtual/order${serial++}.cjs`, source, "js");
  const found = scanModule(sf);
  expect(found.map((m) => [m.rule, source.slice(m.loc.start, m.loc.end)])).toEqual([
    ["R1.1", "eval(x)"],
    ["R2.4", "eval(x)"],
  ]);
});

test("computed writes keep the member they write through", () => {
  expect(markers("process.env[key] = value;")).toEqual([]);
  expect(markers("Array.prototype[name] = fn;")).toEqual(["R2.5 builtin-write"]);
});
