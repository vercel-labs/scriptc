import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";

/** The IR of a one-file program, serialized: the assertions below read the
 * fold markers (`mapIntrinsic`, `setIntrinsic`), the checked-dynamic member
 * read a granted collection takes (`dynKeyGet`) and the dispatch of the
 * member the program added (`dynInvoke`). */
async function compileIrText(source: string, extension: "js" | "ts"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-collection-ingestion-"));
  try {
    const entry = join(dir, `main.${extension}`);
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return JSON.stringify(deserializeModule(await readFile(outPath, "utf8")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The diagnostic codes of a multi-file program, which must not compile. */
async function compileCodes(files: Record<string, string>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-collection-ingestion-"));
  try {
    for (const [name, source] of Object.entries(files)) await writeFile(join(dir, name), source);
    const result = await compile(join(dir, "main.ts"), {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    return result.ok ? [] : result.diagnostics.map((d) => d.code);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** An own getter on `target`'s member, installed through
 * Object.defineProperty: the grant the typed-handle census records. */
function ownIterable(target: string, member: string): string {
  return `Object.defineProperty(${target}, "${member}", { get() { return function () { return ["own"]; }; }, configurable: true });`;
}

/** An own getter whose member answers an ITERATOR, the shape the first-value
 * chain calls `.next()` on. */
function ownIterator(target: string, member: string): string {
  return `Object.defineProperty(${target}, "${member}", { get() { return function () { return { next: function () { return { value: "own", done: true }; } }; }; }, configurable: true });`;
}

/** A definition of `target`'s member under a key of unknown value, which may
 * name any member. */
function unknownKey(target: string, call: "defineProperty" | "defineProperties"): string {
  const descriptor = `{ value: function () { return { next: function () { return { value: 99, done: true }; } }; }, configurable: true }`;
  const write =
    call === "defineProperty"
      ? `Object.defineProperty(${target}, key, ${descriptor});`
      : `Object.defineProperties(${target}, { [key]: ${descriptor} });`;
  return `let key = "val";
key += "ues";
${write}
`;
}

test("map.values().next().value folds to the native iteration primitives", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
console.log(m.values().next().value);
`,
    "js",
  );
  expect(ir).toContain('"mapIntrinsic"');
  expect(ir).not.toContain('"dynKeyGet"');
});

test("an own values member on the map keeps the read and the call", async () => {
  // The fold reads the map through the iteration primitives and never looks
  // the member up, so a Map the program gave an own `values` member must keep
  // the ordinary lowering: the read of the own member, then its call.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterator("o", "values")}
console.log(o.values().next().value);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"dynInvoke"');
  expect(ir).toContain('"own"');
});

test("Map keys is a denied grant: the write keeps its loud runtime refusal", async () => {
  // A grant never opens `keys` (Set and Map composition methods read it from
  // the native object), so the typed lowering is unchanged: the write installs
  // the table and the runtime refuses it loudly instead of diverging.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
Object.defineProperty(o, "keys", { get() { return function () { return { next: function () { return { value: "own", done: true }; } }; }; }, configurable: true });
console.log(o.keys().next().value);
`,
    "js",
  );
  expect(ir).toContain('"handle.propsInstall"');
  expect(ir).toContain('"mapIntrinsic"');
});

test("an own values member on a set keeps the read and the call", async () => {
  const ir = await compileIrText(
    `const s = new Set([1]);
const o = s;
${ownIterator("o", "values")}
console.log(o.values().next().value);
`,
    "js",
  );
  expect(ir).not.toContain('"setIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
});

test("for-of over a shadowed values member keeps the ordinary iterable", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
for (const v of o.values()) console.log(v);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
});

test("for-of over a shadowed entries member keeps the ordinary iterable", async () => {
  const ir = await compileIrText(
    `const s = new Set([1]);
const o = s;
${ownIterable("o", "entries")}
for (const v of o.entries()) console.log(v);
`,
    "js",
  );
  expect(ir).not.toContain('"setIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"dynInvoke"');
});

test("an unshadowed for-of projection still rides the native walk", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
for (const v of m.values()) console.log(v);
`,
    "js",
  );
  expect(ir).toContain('"mapIntrinsic"');
  expect(ir).not.toContain('"dynKeyGet"');
});

test("a new Set over a shadowed values member seeds from the own member", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
console.log(new Set(o.values()).size);
`,
    "js",
  );
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).not.toContain('"clone"');
});

test("a new Map over a shadowed entries member seeds from the own member", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "entries")}
console.log(new Map(o.entries()).size);
`,
    "js",
  );
  expect(ir).toContain('"dynKeyGet"');
});

test("an unshadowed new Set over values still clones the native view", async () => {
  const ir = await compileIrText(
    `const s = new Set([1]);
console.log(new Set(s.values()).size);
`,
    "js",
  );
  expect(ir).toContain('"setIntrinsic"');
  expect(ir).not.toContain('"dynKeyGet"');
});

test("Array.from over a shadowed values member reads the own member", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
console.log(Array.from(o.values()).length);
`,
    "js",
  );
  expect(ir).toContain('"dynKeyGet"');
});

test("a helper terminal over a shadowed values member keeps the own call", async () => {
  // The helper chain lowers the member read and its call as written and
  // adapts the result into the helper's source generator, instead of walking
  // the native collection in its place.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
console.log(o.values().toArray().length);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"dynInvoke"');
  expect(ir).toContain('"fn":"dyn.iterator"');
});

test("a fused for-of chain over a shadowed values member keeps the own call", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
for (const v of o.values().map((v) => v + "!")) console.log(v);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"fn":"dyn.iterator"');
});

test("a shadowed values member into a typed iterator slot keeps the own iterator", async () => {
  // The own member lowers to the same dynInvoke shape as the builtin call;
  // only the recorded builtin call may become the native walk, so the slot
  // adapts the program's iterator and the member runs when the call does.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterator("o", "values")}
/** @param {Map<string, number>} rows @returns {IterableIterator<string>} */
function slot(rows) { return rows.values(); }
console.log([...slot(o)].length);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"fn":"dyn.iterator"');
  expect(ir).not.toContain('"fn":"dyn.collectionIteratorIndex"');
});

test("an unshadowed projection over a shadowed values member keeps the builtin entries", async () => {
  // The iterator slot opens its native cursor through values, which the
  // program replaced: the checked adapter over the entries call it wrote
  // takes the slot instead, so the own values member never runs.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
/** @param {Map<string, number>} rows @returns {IterableIterator<[string, number]>} */
function slot(rows) { return rows.entries(); }
console.log(JSON.stringify([...slot(o)]));
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"fn":"dyn.iterator"');
  expect(ir).not.toContain('"fn":"dyn.collectionIteratorIndex"');
});

test("a typed iterator slot over an unshadowed collection still walks natively", async () => {
  const ir = await compileIrText(
    `/** @param {Map<string, number>} rows @returns {IterableIterator<number>} */
function slot(rows) { return rows.values(); }
const m = new Map([["a", 1]]);
console.log([...slot(m)].length);
`,
    "js",
  );
  expect(ir).toContain('"mapIntrinsic"');
  expect(ir).toContain('"fn":"dyn.collectionIteratorIndex"');
  expect(ir).not.toContain('"fn":"dyn.iterator"');
});

test("Iterator.from over a collection with a shadowed values member keeps its default iterator", async () => {
  // Iterator.from reads no named projection: it takes the collection's
  // default iterator, which is still the builtin one, so the boxed
  // collection's own iterator fills the slot.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
console.log(JSON.stringify([...Iterator.from(o)]));
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"fn":"dyn.iterator"');
});

test("a stored stage over Iterator.from keeps the default iterator of a shadowed collection", async () => {
  // The stage's generator would walk the collection through its builtin
  // `values` cursor, which the program replaced: the helper walks the boxed
  // default iterator instead, so the own values member never runs.
  const ir = await compileIrText(
    `const s = new Set([1]);
const o = s;
${ownIterator("o", "values")}
const h = Iterator.from(o).map((v) => v + 1);
console.log(h.next().value);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).not.toContain('"setIntrinsic"');
  expect(ir).toContain('"fn":"dyn.iterator"');
});

test("an Iterable slot over a set with a shadowed values member iterates its default iterator", async () => {
  // The indexed walk opens the builtin `values` cursor the program replaced,
  // so the set arm adapts the collection's unchanged default iterator
  // instead of fencing the consumption with SC2020.
  const ir = await compileIrText(
    `const s = new Set([1, 2]);
const o = s;
${ownIterable("o", "values")}
/** @param {Iterable<number>} it */
function consume(it) { for (const v of it) console.log(v); }
consume(o);
`,
    "js",
  );
  expect(ir).not.toContain("SC2020");
  expect(ir).not.toContain('"setIntrinsic"');
  expect(ir).not.toContain('"fn":"dyn.collectionIteratorIndex"');
  expect(ir).toContain('"fn":"dyn.iterator"');
});

test("an Iterable slot over a map with a shadowed values member iterates its default iterator", async () => {
  // The Map arm's indexed walk reads the entries cursor through the same
  // builtin `values` member, so it gives way to the default iterator too.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const o = m;
${ownIterable("o", "values")}
/** @param {Iterable<[string, number]>} it */
function consume(it) { for (const [k, v] of it) console.log(k, v); }
consume(o);
`,
    "js",
  );
  expect(ir).not.toContain("SC2020");
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"fn":"dyn.iterator"');
});

test("an Iterable slot over an unshadowed collection still walks natively", async () => {
  const ir = await compileIrText(
    `/** @param {Iterable<number>} it */
function consume(it) { for (const v of it) console.log(v); }
consume(new Set([1, 2]));
`,
    "js",
  );
  expect(ir).not.toContain("SC2020");
  expect(ir).toContain('"fn":"dyn.collectionIteratorIndex"');
  expect(ir).not.toContain('"fn":"dyn.iterator"');
});

test("a TypeScript program keeps every fold, since it cannot add a member", async () => {
  const ir = await compileIrText(
    `const m = new Map<string, number>([["a", 1]]);
console.log(m.values().next().value);
`,
    "ts",
  );
  expect(ir).toContain('"mapIntrinsic"');
  expect(ir).not.toContain('"dynKeyGet"');
});

test("an own member defined under a constant key is granted by the key's value", async () => {
  // The key's type names the member the definition installs; the variable's
  // spelling names nothing.
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const key = "values";
Object.defineProperty(m, key, { value: function () { return { next: function () { return { value: "own", done: true }; } }; }, configurable: true });
console.log(m.values().next().value);
`,
    "js",
  );
  expect(ir).toContain('"value":"Map:values"');
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"dynInvoke"');
});

test("a key variable spelled like a member grants only the member its value names", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const values = "label";
Object.defineProperty(m, values, { value: 5, configurable: true });
console.log(m.values().next().value);
`,
    "js",
  );
  expect(ir).not.toContain('"fn":"handle.propsGrant"');
  expect(ir).toContain('"mapIntrinsic"');
});

test("a definition under a key of unknown value opens every member of the class", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
let key = "val";
key += "ues";
Object.defineProperty(m, key, { value: function () { return { next: function () { return { value: "own", done: true }; } }; }, configurable: true });
console.log(m.values().next().value);
`,
    "js",
  );
  expect(ir).toContain('"value":"Map:*"');
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
});

test("a computed defineProperties name is granted by its value", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
const key = "values";
Object.defineProperties(m, { [key]: { value: function () { return { next: function () { return { value: "own", done: true }; } }; }, configurable: true } });
console.log(m.values().next().value);
`,
    "js",
  );
  expect(ir).toContain('"value":"Map:values"');
  expect(ir).not.toContain('"mapIntrinsic"');
});

test("a grant on a Map applies to a ReadonlyMap view of it", async () => {
  const ir = await compileIrText(
    `const m = new Map([["a", 1]]);
${ownIterable("m", "values")}
/** @type {ReadonlyMap<string, number>} */
const view = m;
for (const v of view.values()) console.log(v);
`,
    "js",
  );
  expect(ir).not.toContain('"mapIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"dynInvoke"');
});

test("a grant on a Set applies to a ReadonlySet view of it", async () => {
  const ir = await compileIrText(
    `const s = new Set([1]);
${ownIterable("s", "values")}
/** @type {ReadonlySet<number>} */
const view = s;
for (const v of view.values()) console.log(v);
`,
    "js",
  );
  expect(ir).not.toContain('"setIntrinsic"');
  expect(ir).toContain('"dynKeyGet"');
  expect(ir).toContain('"dynInvoke"');
});

test("a computed-key definition on Map.prototype grants nothing and keeps the chain fence", async () => {
  // The definition installs on the prototype, not on an instance: a `*` grant
  // would route every instance's read through the handle's box, which answers
  // the member from its own model, and skip the SC1090 fence the prototype
  // write raises at a chain that may run after it.
  for (const call of ["defineProperty", "defineProperties"] as const) {
    const codes = await compileCodes({
      "main.ts": `import "./setup.js";\nconst m: Map<string, number> = new Map([["a", 1]]);\nconsole.log(m.values().next().value);\n`,
      "setup.js": unknownKey("Map.prototype", call),
    });
    expect(codes, call).toContain("SC1090");
  }
});

test("a computed-key definition on an instance still opens every member of the class", async () => {
  const codes = await compileCodes({
    "main.ts": `import "./setup.js";\nconst m: Map<string, number> = new Map([["a", 1]]);\nconsole.log(m.get("a"), m.values().next().value);\n`,
    "setup.js": `export const only = new Map([["b", 2]]);\n${unknownKey("only", "defineProperty")}`,
  });
  expect(codes).toEqual([]);
});
