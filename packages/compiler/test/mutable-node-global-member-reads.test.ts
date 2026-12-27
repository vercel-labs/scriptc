import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

// A member of a Node global object that application code can extend is not
// decided by the compiler's Node census: `crypto` and `crypto.subtle` are the
// real WebCrypto objects, and `Array`'s statics are the array constructor's
// own properties, so a name the census does not list keeps the ordinary
// runtime property lookup. The global object is mutable in the same way: a
// name the declarations type and Node does not define is read from the object
// once the program installs it. A computed read of `Symbol` or `Array` reads
// the constructor value itself, dispatching by the key's runtime value, so a
// member the program stores on it is visible. The programs below are
// JavaScript sources, where an unlisted member of a global object is read
// rather than type-checked.

async function compileIr(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-mutable-global-"));
  try {
    const entry = join(dir, "main.js");
    const outPath = join(dir, "main.ir");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a member of the WebCrypto object reads the object at run time", async () => {
  const ir = await compileIr("const value = crypto.customProp;\nconsole.log(value);\n");
  expect(ir).toContain('"fn":"webcrypto.object"');
  expect(ir).not.toContain('"unit":"undefined"');
});

test("a member of the SubtleCrypto object reads the object at run time", async () => {
  const ir = await compileIr("const value = crypto.subtle.customProp;\nconsole.log(value);\n");
  expect(ir).toContain('"fn":"webcrypto.object"');
  expect(ir).not.toContain('"unit":"undefined"');
});

test("an unlisted member destructured from the WebCrypto object reads it at run time", async () => {
  const ir = await compileIr("const { customProp } = crypto;\nconsole.log(customProp);\n");
  expect(ir).toContain('"fn":"webcrypto.object"');
  expect(ir).not.toContain('"unit":"undefined"');
});

test("a constant-key member of the WebCrypto object reads the object at run time", async () => {
  // The constant-key shortcut answers a name the census does not list from
  // the census alone, which is a wrong answer for an object the program can
  // extend: a property installed on `crypto` and a getter defined on it are
  // read back by the bracket spelling too.
  const sources = [
    'const value = crypto["customProp"];\nconsole.log(value);\n',
    'const value = crypto["neverInstalled"];\nconsole.log(value);\n',
    'const key = "customProp";\nconst value = crypto[key];\nconsole.log(value);\n',
    'const value = crypto?.["customProp"];\nconsole.log(value);\n',
  ];
  for (const source of sources) {
    const ir = await compileIr(source);
    expect(ir, source).toContain('"fn":"webcrypto.object"');
    expect(ir, source).not.toContain('"unit":"undefined"');
  }
});

test("a constant-key member of the SubtleCrypto object reads the object at run time", async () => {
  for (const source of [
    'const value = crypto.subtle["customProp"];\nconsole.log(value);\n',
    'const value = crypto["subtle"]["customProp"];\nconsole.log(value);\n',
    'const value = crypto.subtle?.["customProp"];\nconsole.log(value);\n',
  ]) {
    const ir = await compileIr(source);
    expect(ir, source).toContain('"fn":"webcrypto.object"');
    expect(ir, source).not.toContain('"unit":"undefined"');
  }
});

test("a constant-key member of the global WebCrypto name reads the object at run time", async () => {
  const ir = await compileIr(
    'const value = globalThis.crypto["customProp"];\nconsole.log(value);\n',
  );
  expect(ir).toContain('"fn":"webcrypto.object"');
  expect(ir).not.toContain('"unit":"undefined"');
});

test("a constant-key member of a fixed global object keeps the census answer", async () => {
  // Only an object whose compiled read consults the runtime object falls back
  // to it: `process` and `navigator` keep the census answer for a name they do
  // not have.
  for (const source of [
    'const value = process["customProp"];\nconsole.log(value);\n',
    'const value = navigator["customProp"];\nconsole.log(value);\n',
  ]) {
    const ir = await compileIr(source);
    expect(ir, source).toContain('"unit":"undefined"');
    expect(ir, source).not.toContain('"fn":"webcrypto.object"');
  }
});

test("an unlisted computed key of the array constructor reads the constructor", async () => {
  const ir = await compileIr('const value = Array["customProp"];\nconsole.log(value);\n');
  expect(ir).toContain('"fn":"dyn.arrayConstructor"');
  // No compiled static is pulled in for a name the property spelling does not
  // answer.
  expect(ir).not.toContain("%builtin.Array.isArray");
});

test("a builtin computed key of the array constructor keeps its compiled value", async () => {
  const ir = await compileIr('const value = Array["isArray"];\nconsole.log(typeof value);\n');
  expect(ir).toContain("%builtin.Array.isArray");
});

test("a fixed global object keeps the census answer for an unlisted member", async () => {
  const ir = await compileIr("const value = process.customProp;\nconsole.log(value);\n");
  expect(ir).toContain('"unit":"undefined"');
  expect(ir).not.toContain('"fn":"webcrypto.object"');
});

test("a global the program installs is read from the global object", async () => {
  const ir = await compileIr(
    "globalThis.localStorage = { installed: 1 };\nconst value = globalThis.localStorage;\nconsole.log(value);\n",
  );
  expect(ir).toContain('"fn":"global.native"');
  expect(ir).not.toContain('"unit":"undefined"');
});

test("a global the program never installs keeps the census answer", async () => {
  const ir = await compileIr("const value = globalThis.localStorage;\nconsole.log(value);\n");
  expect(ir).toContain('"unit":"undefined"');
});

test("an unfurled builtin key answers the compiled static of the array constructor", async () => {
  // The key is evaluated once at run time; the dispatch carries the compiled
  // isArray value, so a key that names it answers the callable the property
  // spelling answers rather than the runtime's refusing function.
  const ir = await compileIr(
    "function get(key) {\n  return Array[key];\n}\nconsole.log(typeof get(process.argv[2]));\n",
  );
  expect(ir).toContain("%computedGlobalRead.Array");
  expect(ir).toContain("%builtin.Array.isArray");
  expect(ir).toContain('"fn":"dyn.arrayConstructor"');
});

test("an unfurled symbol key reads the constructor's own property table", async () => {
  // The write stores the property on the constructor value and the read is
  // the constructor's keyed lookup, so a custom symbol key keeps the stored
  // value. The @@species arm is part of the same dispatch.
  const ir = await compileIr(
    "function get(key) {\n  return Array[key];\n}\nconst k = Symbol.for('scriptc.custom');\nArray[k] = 41;\nconsole.log(get(k));\n",
  );
  expect(ir).toContain('"fn":"dyn.keySet"');
  expect(ir).toContain('"fn":"dyn.arrayConstructor"');
  expect(ir).toContain('"fn":"sym.wellKnown"');
  expect(ir).toContain("%computedGlobalRead.Array");
});

test("a computed symbol read answers the program's Symbol function value", async () => {
  const ir = await compileIr(
    "function get(key) {\n  return Symbol[key];\n}\nconsole.log(typeof get(process.argv[2]));\n",
  );
  expect(ir).toContain("%builtin.global.Symbol");
  expect(ir).toContain("%computedGlobalRead.Symbol");
  expect(ir).not.toContain('"fn":"dyn.globalConstructor"');
});

test("a folded name the Symbol constructor does not define reads the constructor", async () => {
  // `of`, `fromAsync`, `isArray` and `from` are the array constructor's
  // statics. Node's `Symbol` does not define them, so a folded read answers
  // the constructor value's own property — undefined, or the value a program
  // stored there — rather than Array's refusing function.
  for (const member of ["of", "fromAsync", "isArray", "from"]) {
    const ir = await compileIr(`const value = Symbol["${member}"];\nconsole.log(value);\n`);
    expect(ir).toContain("%builtin.global.Symbol");
    expect(ir).not.toContain("%globalComputed.Symbol");
    expect(ir).not.toContain("SC1090");
  }
});

test("a folded array static without a compiled value keeps its refusal on Array", async () => {
  const ir = await compileIr('const value = Array["of"];\nconsole.log(typeof value);\n');
  expect(ir).toContain("%globalComputed.Array.of");
  expect(ir).toContain("SC1090");
  expect(ir).not.toContain("%globalComputed.Symbol");
});

test("a member stored on Symbol under a folded key reads the stored value", async () => {
  const ir = await compileIr('const S = Symbol;\nS.of = 42;\nconsole.log(Symbol["of"]);\n');
  expect(ir).toContain("%builtin.global.Symbol");
  expect(ir).toContain('"fn":"dyn.keySet"');
  expect(ir).not.toContain("%globalComputed.Symbol");
  expect(ir).not.toContain("SC1090");
});

test("a global the program installs is destructured from the global object", async () => {
  const ir = await compileIr(
    "globalThis.localStorage = { installed: 1 };\nconst { localStorage: storage } = globalThis;\nconsole.log(storage.installed);\n",
  );
  expect(ir).toContain('"fn":"global.native"');
  expect(ir).not.toContain('"unit":"undefined"');
});

test("an unlisted member destructured from the array constructor reads it", async () => {
  const ir = await compileIr(
    "Array.customProp = 41;\nconst { customProp } = Array;\nconsole.log(customProp);\n",
  );
  expect(ir).toContain('"fn":"dyn.arrayConstructor"');
  expect(ir).not.toContain("SC1031");
});

test("a written CommonJS name follows the write in the dot read and typeof", async () => {
  const ir = await compileIr(
    "globalThis.require = 71;\nconst kind = typeof globalThis.require;\nconsole.log(globalThis.require, kind);\n",
  );
  expect(ir).toContain('"fn":"global.native"');
  // The `typeof` itself answers from the runtime member: a folded literal
  // "undefined" would print undefined for the number the program installed.
  expect(ir).toContain('"fn":"dyn.typeof"');
  expect(ir).not.toContain('"value":"undefined"');
});

test("an unwritten CommonJS global name keeps the undefined answer for typeof", async () => {
  const ir = await compileIr("console.log(typeof globalThis.require);\n");
  expect(ir).toContain('"value":"undefined"');
  expect(ir).not.toContain('"fn":"dyn.typeof"');
});

test("an alias mutation is a function-value write the computed read follows", async () => {
  // `const S = Symbol` holds the same interned function value the global's
  // computed read uses, so the write and the reads share one property table.
  const ir = await compileIr(
    "const S = Symbol;\nS.customProp = 1;\nconsole.log(S['customProp'], Symbol['customProp']);\n",
  );
  expect(ir).toContain("%builtin.global.Symbol");
  expect(ir).toContain('"fn":"dyn.keySet"');
  expect(ir).not.toContain('"fn":"dyn.globalConstructor"');
});

test("an alias of Date or Object stores a fresh member on its function value", async () => {
  const ir = await compileIr("const D = Date;\nD.customProp = 1;\nconsole.log(D['customProp']);\n");
  expect(ir).toContain('"fn":"dyn.globalConstructor"');
  expect(ir).toContain('"fn":"dyn.keySet"');
});
