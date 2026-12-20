/* A qualified JSDoc tag without a parent object tag (`@param {string}
 * options.value`) documents a property of a destructured parameter, but
 * TypeScript applies the property's type to the PARAMETER itself, which a
 * checked file then rejects. Node hands the callee the object the caller
 * passed, so an unchecked JavaScript file keeps that object in the slot and
 * reads the pattern's properties from it (issue 5484). The tags are read as
 * the checker reads them: the last comment's tags, attributed to a pattern
 * parameter by position. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";
import type { IrModule, IrType } from "../src/ir/ir.js";

interface Built {
  readonly module: IrModule | null;
  /** Every diagnostic as `code: message`. */
  readonly diagnostics: string[];
}

async function lower(source: string): Promise<Built> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-js-property-tagged-pattern-"));
  try {
    const entry = join(dir, "main.mjs");
    const output = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath: output, outputKind: "ir" });
    if (!result.ok) {
      return {
        module: null,
        diagnostics: result.diagnostics.map((item) => `${item.code}: ${item.message}`),
      };
    }
    const module = deserializeModule(await readFile(output, "utf8"));
    expect(validateModule(module)).toEqual([]);
    return { module, diagnostics: [] };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The parameter types of every function the named declaration lowers to:
 * a generic declaration lowers once per instantiation, under a `%` suffix. */
function parameterTypes(module: IrModule, name: string): IrType[][] {
  const functions = module.functions.filter(
    (fn) => fn.name === name || fn.name.startsWith(`${name}%`),
  );
  expect(functions.length, name).toBeGreaterThan(0);
  return functions.map((fn) => fn.params.map((param) => param.type));
}

const ISSUE_PROGRAM = `/**
 * @template T
 * @param {string} options.value
 * @param {(value: string) => T} options.schema
 * @returns {Promise<T>}
 */
async function validateTypes({ value, schema }) {
  return schema(value);
}
console.log(await validateTypes({ value: 'good', schema: x => x.toUpperCase() }));
`;

test("a property tag without a parent object tag keeps the caller's object", async () => {
  const { module, diagnostics } = await lower(ISSUE_PROGRAM);
  expect(diagnostics).toEqual([]);
  for (const params of parameterTypes(module!, "validateTypes")) {
    expect(params.map((type) => type.kind)).toEqual(["dyn"]);
  }
});

test("a property tag whose type is a record rather than a scalar keeps the object", async () => {
  // The checker types the parameter `{ tag: string }`; the caller still
  // passes the object that holds `meta`.
  const { module, diagnostics } = await lower(`/** @param {{ tag: string }} options.meta */
function tagOf({ meta }) {
  return meta.tag;
}
console.log(tagOf({ meta: { tag: "deep" } }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "tagOf")[0]!.map((type) => type.kind)).toEqual(["dyn"]);
});

test("a property tag whose type is a callback keeps the object", async () => {
  const { module, diagnostics } = await lower(`/** @param {(v: string) => string} options.schema */
function apply({ schema }) {
  return schema("x");
}
console.log(apply({ schema: (v) => v.toUpperCase() }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "apply")[0]!.map((type) => type.kind)).toEqual(["dyn"]);
});

test("a property tag whose type is an array keeps the object", async () => {
  const { module, diagnostics } = await lower(`/** @param {string[]} options.list */
function count({ list }) {
  return list.length;
}
console.log(count({ list: ["a", "b"] }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "count")[0]!.map((type) => type.kind)).toEqual(["dyn"]);
});

test("a property tag with a quoted brace, a Unicode name or the @arg alias keeps the object", async () => {
  const { module, diagnostics } = await lower(`/** @param {{ kind: "{" }} options.meta */
function kindOf({ meta }) {
  return meta.kind;
}
/** @param {string} 選択.value */
function chosen({ value }) {
  return value;
}
/** @arg {number} config.count */
function counted({ count }) {
  return count;
}
console.log(kindOf({ meta: { kind: "{" } }), chosen({ value: "v" }), counted({ count: 2 }));
`);
  expect(diagnostics).toEqual([]);
  for (const name of ["kindOf", "chosen", "counted"]) {
    expect(
      parameterTypes(module!, name)[0]!.map((type) => type.kind),
      name,
    ).toEqual(["dyn"]);
  }
});

test("a mixed signature attributes the qualified tag to its own position", async () => {
  // The tags run in parameter order: `label` documents parameter 0 itself,
  // `options.n` documents a property of parameter 1.
  const { module, diagnostics } = await lower(`/**
 * @param {string} label
 * @param {number} options.n
 */
function describe(label, { n }) {
  return label + ":" + n;
}
console.log(describe("n", { n: 2 }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "describe")[0]!.map((type) => type.kind)).toEqual([
    "string",
    "dyn",
  ]);
});

test("an orphan property tag leaves another pattern's slot alone", async () => {
  // `options.count` has no `@param {object} options`, so parameter 0 keeps the
  // caller's object. Parameter 1's own tag documents it, and the checker
  // gives it the record the caller passes; a scan of the whole comment
  // instead of the parameter's own tag would widen that record too.
  const { module, diagnostics } = await lower(`/**
 * @param {number} options.count
 * @param {{ n: number }} second
 */
function mixed({ count }, { n }) {
  return [count, n];
}
console.log(mixed({ count: 1 }, { n: 2 }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "mixed")[0]!.map((type) => type.kind)).toEqual(["dyn", "record"]);
});

test("a plain function takes the same object for a property-tagged pattern", async () => {
  const { module, diagnostics } = await lower(`/** @param {number} options.count */
function twice({ count }) {
  return count * 2;
}
console.log(twice({ count: 21 }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "twice")[0]!.map((type) => type.kind)).toEqual(["dyn"]);
});

test("a property-tagged whole-pattern default holds the object or undefined", async () => {
  const { module, diagnostics } = await lower(
    `/** @param {number} options.count */
function counted({ count } = { count: 1 }) {
  return count;
}
console.log(counted(), counted({ count: 3 }));
`,
  );
  expect(diagnostics).toEqual([]);
  // The checked-dynamic slot holds undefined directly, so an omitted
  // argument needs no union arm.
  const [params] = parameterTypes(module!, "counted");
  expect(params![0]!.kind).toBe("dyn");
});

test("a tag that documents the parameter itself keeps the checker's slot", async () => {
  // `@param {string} text` is the parameter's own contract; the pattern reads
  // the one own data property a string carries, as Node does.
  const { module, diagnostics } = await lower(`/** @param {string} text */
function lengthOf({ length }) {
  return length;
}
console.log(lengthOf("abcd"));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "lengthOf")[0]!.map((type) => type.kind)).toEqual(["string"]);
});

test("a parent object tag keeps the record the property tags describe", async () => {
  const { module, diagnostics } = await lower(`/**
 * @param {object} options
 * @param {string} options.value
 */
function pick({ value }) {
  return value;
}
console.log(pick({ value: "x" }));
`);
  expect(diagnostics).toEqual([]);
  expect(parameterTypes(module!, "pick")[0]!.map((type) => type.kind)).toEqual(["record"]);
});

test("a checked JavaScript file keeps its rejection of the same source", async () => {
  const { module, diagnostics } = await lower(`// @ts-check
${ISSUE_PROGRAM}`);
  expect(module).toBeNull();
  expect(
    diagnostics.some((item) => item.includes("is not assignable to parameter of type 'string'")),
  ).toBe(true);
});
