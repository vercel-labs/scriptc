/* Object literal PropertyDefinitionEvaluation defines each data property
 * (CreateDataPropertyOrThrow); it never assigns it ([[Set]]). A checked-dynamic
 * literal that carries `__proto__` installs its own [[Prototype]] before its
 * later fields are built, so assignment would hand those fields to a setter —
 * or stop at a non-writable data property — on that prototype. The buffered
 * fields are therefore defined once a prototype (or an accessor) is in play,
 * and keep the cheaper chunk assignment when neither is. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../../index.js";
import type { IrExpr, IrModule } from "../../../ir/ir.js";
import { everyStmtList } from "../../../ir/traverse.js";

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function lowerProgram(source: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-object-literals-")));
  dirs.push(dir);
  await writeFile(join(dir, "main.mjs"), source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.mjs"), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

/** The runtime helpers the module's expressions call, in traversal order. */
function libCalls(mod: IrModule): string[] {
  const found: string[] = [];
  for (const fn of mod.functions ?? [])
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (expr: IrExpr) => {
        if (expr.kind === "libCall") found.push(expr.fn);
        return true;
      },
    });
  return found;
}

const PROTO = `const proto = {
  get greet() {
    return "greet";
  },
  set intercepted(value) {
    seen.push(value);
  },
};
const seen = [];
`;

test("a field after __proto__ is defined, so a prototype setter never sees it", async () => {
  const calls = libCalls(
    await lowerProgram(`${PROTO}
function build(value, key) {
  return { __proto__: proto, intercepted: value, [key]: 2 };
}
console.log(Object.keys(build(1, "b")).join(","), seen.length);
`),
  );
  expect(calls).toContain("dyn.defineProperty");
  expect(calls).not.toContain("dyn.assign");
});

test("a null __proto__ defines its later fields too", async () => {
  const calls = libCalls(
    await lowerProgram(`
function build(value, key) {
  return { __proto__: null, a: value, [key]: 2 };
}
console.log(Object.keys(build(1, "b")).join(","));
`),
  );
  expect(calls).toContain("dyn.defineProperty");
  expect(calls).not.toContain("dyn.assign");
});

test("a field before an accessor is defined once the accessor arrives", async () => {
  const calls = libCalls(
    await lowerProgram(`
function build(value, key) {
  const o = { a: value, [key]: 2, get g() { return "g"; } };
  return o.g;
}
console.log(build(1, "b"));
`),
  );
  expect(calls).toContain("dyn.defineProperty");
  expect(calls).not.toContain("dyn.assign");
});

test("a literal with no prototype or accessor keeps the chunk assignment", async () => {
  const calls = libCalls(
    await lowerProgram(`
function build(value, key, rest) {
  return { a: value, [key]: 2, ...rest, y: 3 };
}
console.log(Object.keys(build(1, "b", { s: 1 })).join(","));
`),
  );
  expect(calls).toContain("dyn.assign");
  expect(calls).not.toContain("dyn.defineProperty");
});

test("a written value that only the assertion fits keeps the assertion's conversion", async () => {
  // The union value is comparable to the asserted field type, not assignable
  // to it: the assertion's checked conversion is what makes it fit. Building
  // the literal at the written-keys arm instead would convert the value
  // statically and refuse it (SC2003).
  for (const useA of ["true", "false"]) {
    const module = await lowerProgram(`
type Rec = { a: number };
type MaybeRec = { a: number } | { b: string };
type RecEntry = { rec?: Rec } | { note?: string };
function maybeRec(useA: boolean): MaybeRec {
  return useA ? { a: 1 } : { b: "x" };
}
function takeRec(entry: RecEntry): string {
  return JSON.stringify(entry);
}
console.log(takeRec({ rec: maybeRec(${useA}) } as { rec?: Rec }));
`);
    expect(module.functions.length).toBeGreaterThan(0);
  }
});

test("an inferred array of literals keeps the values' own layout", async () => {
  // `side` is typed number, but the read of a missing element is undefined at
  // run time and the literal's layout holds it. The checker's inferred array
  // type is not a target the source named, so the literal keeps building its
  // own layout: narrowing the array to the inferred slot drops the property
  // (4569).
  const module = await lowerProgram(`
const sides = [3, 4];
const side = sides[99];
const shapes = [{ side }, { side: 5 }];
console.log(shapes.length);
`);
  const shapes = module.globals?.find((global) => global.name === "shapes");
  expect(shapes?.type.kind).toBe("array");
  if (shapes?.type.kind !== "array") throw new Error("shapes is not an array");
  const elem = shapes.type.elem;
  expect(elem.kind).toBe("record");
  if (elem.kind !== "record") throw new Error("shapes' element is not a record");
  const shape = module.records?.find((record) => record.id === elem.shapeId);
  expect(shape?.fields.map((field) => field.type.kind)).toEqual(["union"]);
});
