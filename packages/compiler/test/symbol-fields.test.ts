import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../src/index.js";

test.each([
  ["assignment", 'let key = Symbol.for("x"); key = Symbol.for("y"); class C { [key] = true; }'],
  [
    "shorthand assignment",
    'var key = Symbol.for("x"); ({ key } = { key: Symbol.for("y") }); class C { [key] = true; }',
  ],
  [
    "array assignment",
    'var key = Symbol.for("x"); [key] = [Symbol.for("y")]; class C { [key] = true; }',
  ],
  [
    "redeclaration",
    'var key = Symbol.for("x"); var key = Symbol.for("y"); class C { [key] = true; }',
  ],
  ["early class key", 'class C { [key] = true; } var key = Symbol.for("x");'],
  [
    "early hoisted call",
    'read(); var key = Symbol.for("x"); function read() { return key; } class C { [key] = true; }',
  ],
  [
    "early shorthand call",
    'const callbacks = { read }; callbacks.read(); var key = Symbol.for("x"); function read() { return key; } class C { [key] = true; }',
  ],
  [
    "for-of assignment",
    'var key = Symbol.for("x"); for (key of [Symbol.for("y")]) {} class C { [key] = true; }',
  ],
  [
    "runtime registry name",
    'function text() { return "x"; } const key = Symbol.for(text()); class C { [key] = true; }',
  ],
  ["local symbol", 'class C { constructor() { const key = Symbol("x"); this[key] = true; } }'],
])("refuses symbol fields with %s", (_name, source) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-symbol-fields-"));
  try {
    const entry = join(dir, "main.cjs");
    writeFileSync(entry, source + "\nnew C();\n");
    const { coverage } = analyze(entry);
    const diagnostics = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])];
    expect(
      diagnostics.some(
        (d) => d.code === "SC1090" && /symbol|computed class fields/i.test(d.message),
      ),
      JSON.stringify(coverage, null, 2),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("compiles a field keyed by a const a later class is named from a prefix arrow", () => {
  // The class definition evaluates the field's computed key after the const
  // initializes, so a prefix statement that names the class (`u => u
  // instanceof Builder`) cannot read the binding early. Following the
  // class's body from that reference refused the key (SC1090) and took the
  // whole class with it.
  const dir = mkdtempSync(join(tmpdir(), "scriptc-symbol-fields-"));
  try {
    const entry = join(dir, "main.js");
    writeFileSync(
      entry,
      `'use strict';
const seen = new Set();
const isBuilder = (u) => u instanceof Builder;
const moved = Symbol("scriptc.test.moved");
class Builder {
  [moved] = 0;
  constructor(n) { this.n = n; }
  move(d) { this[moved] += d; }
}
class Child extends Builder { [moved] = 10; }
const a = new Builder(1);
a.move(2);
const b = new Child(2);
b.move(3);
seen.add(a).add(b);
console.log(isBuilder(a), a.n, a[moved], b.n, b[moved], seen.size);
`,
    );
    const { coverage } = analyze(entry);
    const diagnostics = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])];
    expect(
      diagnostics.filter(
        (d) =>
          d.code === "SC1090" && /symbol|computed class fields|extending classes/i.test(d.message),
      ),
      JSON.stringify(diagnostics, null, 2),
    ).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a symbol getter read through a class value a subclass overrides", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-symbol-fields-"));
  try {
    // A `typeof Base` parameter can hold `Deny`: the runtime class decides
    // which getter answers, so an exact-class read would ignore the override.
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `const gate = Symbol();
class Base { static get [gate](): boolean { return true; } }
class Deny extends Base { static get [gate](): boolean { return false; } }
function check(ctor: typeof Base): boolean { return ctor[gate]; }
console.log(check(Base), check(Deny));\n`,
    );
    const { coverage } = analyze(entry);
    const diagnostics = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])];
    expect(
      diagnostics.some((d) => d.code === "SC1090" && /class value/.test(d.message)),
      JSON.stringify(coverage, null, 2),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  [
    "constant registry name",
    'const text = "x"; const key = Symbol.for(text); class C { [key] = true; }',
  ],
  ["uninitialized JavaScript field", 'const key = Symbol.for("x"); class C { [key]; }'],
  [
    // Two distinct symbols may share one description: the slot names carry
    // the declaring binding, so the fields stay two slots, exactly as the
    // two keys are two symbols at run time.
    "distinct symbols sharing a description",
    'const key = Symbol("x"); const other = Symbol.for("x"); class C { [key] = true; [other] = false; }',
  ],
])("accepts symbol fields with %s", (_name, source) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-symbol-fields-"));
  try {
    const entry = join(dir, "main.cjs");
    writeFileSync(entry, source + "\nnew C();\n");
    const { coverage } = analyze(entry);
    expect(coverage.preflightFailed).toBe(false);
    expect([...coverage.diagnostics, ...(coverage.runtimeFences ?? [])]).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  ["rest declaration", "const { name, ...copy } = value; console.log(copy);"],
  ["rest assignment", "let copy = {}; let name; ({ name, ...copy } = value); console.log(copy);"],
  // The copy is typed as the class itself, and a plain object holding the
  // instance's fields has no form as an instance: the checked cast the type
  // promises would throw at run time.
  ["Object.assign", "const copy = Object.assign({}, value); console.log(copy);"],
])("refuses %s copies of symbol fields", (_name, copy) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-symbol-copy-"));
  try {
    const entry = join(dir, "main.cjs");
    writeFileSync(
      entry,
      `const key = Symbol.for("x"); class Base { [key] = true; name = "base"; } class C extends Base {} const value = new C(); ${copy}`,
    );
    const { coverage } = analyze(entry);
    const diagnostics = [...coverage.diagnostics, ...(coverage.runtimeFences ?? [])];
    // The refusal names the class it copies ("copying a 'C' instance"), so the
    // class's spelling is not part of what this pins: the phrases that stay
    // fixed are the rest-binding, the plain-object copy and the spread ones.
    expect(
      diagnostics.some((d) => /rest bindings|copying a .+ instance|object spread/.test(d.message)),
      JSON.stringify(coverage, null, 2),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([
  ["spread", "const copy = { ...value }; console.log(copy[key]);"],
  [
    "computed-key spread",
    'let name = "extra"; const copy = { [name]: 1, ...value }; console.log(copy[key]);',
  ],
  // A copy into a checked-dynamic object carries the class's symbol fields
  // through its checked-dynamic form, as Node's CopyDataProperties does, and
  // the result is not typed as the class, so the copy is not refused.
  [
    "Object.assign with several sources",
    "const copy = Object.assign({}, value, { extra: 1 }); console.log(copy[key]);",
  ],
  [
    "Object.assign with spread sources",
    "const copy = Object.assign({}, ...[value]); console.log(copy[key]);",
  ],
])("accepts %s copies of symbol fields", (_name, copy) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-symbol-copy-"));
  try {
    const entry = join(dir, "main.cjs");
    writeFileSync(
      entry,
      `const key = Symbol.for("x"); class Base { [key] = true; name = "base"; } class C extends Base {} const value = new C(); ${copy}`,
    );
    const { coverage } = analyze(entry);
    expect(coverage.preflightFailed).toBe(false);
    expect([...coverage.diagnostics, ...(coverage.runtimeFences ?? [])]).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
