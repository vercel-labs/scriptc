import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { IrFunction, IrModule } from "../../../ir/ir.js";
import { compile, deserializeModule } from "../../../index.js";

async function compileIr(source: string, extension: "js" | "ts"): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-abort-onabort-"));
  try {
    const entry = join(dir, `main.${extension}`);
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Hidden locals a function declares but never references: a lowering hook
 * that declared one and then answered null leaves one behind. */
function unusedLocals(fn: IrFunction): string[] {
  const text = JSON.stringify(fn);
  return fn.locals
    .filter((local) => text.split(JSON.stringify(local.id)).length < 3)
    .map((local) => local.id);
}

function visit(node: unknown, each: (record: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) visit(item, each);
    return;
  }
  if (node === null || typeof node !== "object") return;
  each(node as Record<string, unknown>);
  for (const value of Object.values(node)) visit(value, each);
}

function findRecord(
  node: unknown,
  match: (record: Record<string, unknown>) => boolean,
): Record<string, unknown> | null {
  let found: Record<string, unknown> | null = null;
  visit(node, (record) => {
    if (!found && match(record)) found = record;
  });
  return found;
}

function countCalls(functions: readonly IrFunction[], callee: string): number {
  let count = 0;
  visit(functions, (record) => {
    if (record["kind"] === "call" && record["callee"] === callee) count++;
  });
  return count;
}

function countAbortSetters(functions: readonly IrFunction[]): number {
  let count = 0;
  visit(functions, (record) => {
    if (record["kind"] === "libCall" && record["fn"] === "abort.signalOnAbortSet") count++;
  });
  return count;
}

/** The generic checked-dynamic member stores (`%dyn.class.computed.*`). */
function countGenericStores(functions: readonly IrFunction[]): number {
  let count = 0;
  visit(functions, (record) => {
    if (
      record["kind"] === "call" &&
      typeof record["callee"] === "string" &&
      record["callee"].startsWith("%dyn.class.computed.")
    )
      count++;
  });
  return count;
}

function initialize(fn: IrFunction, name: string): Record<string, unknown> | null {
  return findRecord(
    fn,
    (record) =>
      record["kind"] === "varDecl" &&
      typeof record["localId"] === "string" &&
      record["localId"].startsWith(name),
  )?.["init"] as Record<string, unknown> | null;
}

test("a null onabort write in expression position leaves no unused hidden local", async () => {
  const mod = await compileIr(
    `const c = new AbortController();
const res = (c.signal.onabort = null);
console.log(res, c.signal.onabort);
`,
    "ts",
  );
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
});

test("each onabort write in expression position lowers its receiver once", async () => {
  const mod = await compileIr(
    `"use strict";
const c = new AbortController();
function read() { return c.signal; }
const res = (read().onabort = null);
const other = (read().onabort = undefined);
console.log(res, other);
`,
    "js",
  );
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
  expect(countCalls(mod.functions, "read")).toBe(2);
  expect(countAbortSetters(mod.functions)).toBe(0);
  expect(countGenericStores(mod.functions)).toBe(2);
});

test("an onabort unit write in argument position keeps the generic store", async () => {
  const mod = await compileIr(
    `"use strict";
const c = new AbortController();
function read() { return c.signal; }
function show(value) { console.log(value); }
show((read().onabort = null));
`,
    "js",
  );
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
  expect(countCalls(mod.functions, "read")).toBe(1);
  expect(countAbortSetters(mod.functions)).toBe(0);
  expect(countGenericStores(mod.functions)).toBe(1);
});

test("a proxy receiver keeps the generic onabort store and yields the assigned value", async () => {
  const mod = await compileIr(
    `"use strict";
const c = new AbortController();
const proxy = new Proxy(c.signal, {
  set(_target, key, written) { console.log(key, written); return true; }
});
const res = (proxy.onabort = null);
console.log(res);
`,
    "ts",
  );
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
  // The native setter would answer "Illegal invocation" for a proxy; the
  // generic store dispatches to its set trap.
  expect(countAbortSetters(mod.functions)).toBe(0);
  expect(countGenericStores(mod.functions)).toBe(1);
  const init = mod.functions.find((fn) => fn.name === "%init.0")!;
  expect(initialize(init, "%setKey")).toMatchObject({ kind: "dynFrom" });
  const key = initialize(init, "%setKey")!;
  expect((key["value"] as Record<string, unknown>)["value"]).toBe("onabort");
  const assigned = initialize(init, "%setValue")!;
  expect(assigned["kind"]).toBe("dynFrom");
  expect(assigned["value"]).toMatchObject({ kind: "unitLit", unit: "null" });
  // The store passes the RHS to the member write (the proxy trap's value)
  // and the assignment expression yields that same value.
  const store = findRecord(
    init,
    (record) =>
      record["kind"] === "call" &&
      typeof record["callee"] === "string" &&
      record["callee"].startsWith("%dyn.class.computed."),
  );
  expect(store).not.toBeNull();
  const stored = (store!["args"] as Record<string, unknown>[])[2]!;
  expect(stored["kind"]).toBe("varRef");
  expect((stored["localId"] as string).startsWith("%setValue")).toBe(true);
  const assignment = findRecord(
    init,
    (record) =>
      record["kind"] === "seqExpr" &&
      typeof (record["result"] as Record<string, unknown> | undefined)?.["localId"] === "string" &&
      ((record["result"] as Record<string, unknown>)["localId"] as string).startsWith("%setValue"),
  );
  expect(assignment).not.toBeNull();
});

test("an onabort write through a nullish-typed receiver keeps the generic store", async () => {
  const mod = await compileIr(
    `function write(s: AbortSignal | undefined) {
  const assigned = (s!.onabort = null);
  console.log(assigned);
}
write(undefined);
`,
    "ts",
  );
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
  expect(countAbortSetters(mod.functions)).toBe(0);
  expect(countGenericStores(mod.functions)).toBe(1);
});

test("the statement form still runs the native onabort setter", async () => {
  const mod = await compileIr(
    `const c = new AbortController();
c.signal.onabort = null;
`,
    "ts",
  );
  expect(countAbortSetters(mod.functions)).toBe(1);
  expect(countGenericStores(mod.functions)).toBe(0);
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
});

test("a handler onabort write in expression position keeps the native setter", async () => {
  const mod = await compileIr(
    `const c = new AbortController();
const res = (c.signal.onabort = () => {});
console.log(res);
`,
    "ts",
  );
  expect(countAbortSetters(mod.functions)).toBe(1);
  expect(countGenericStores(mod.functions)).toBe(0);
  for (const fn of mod.functions) expect(unusedLocals(fn), fn.name).toEqual([]);
});
