import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test, vi } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrModule, IrStmt } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";
import * as ts from "../ts7/adapter.js";
import { closeSourceParser, parseSourceFile } from "../ts7/source-parser-node.js";
import { Lowerer } from "./lowerer.js";
import { jsBindingHasOpenWrites } from "./lower-stmts.js";

afterAll(closeSourceParser);

const programDirs: string[] = [];

afterAll(async () => {
  await Promise.all(programDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function lowerProgram(source: string, fileName = "main.ts"): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-destr-done-")));
  programDirs.push(dir);
  await writeFile(join(dir, fileName), source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, fileName), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

function statementsOf(mod: IrModule): IrStmt[] {
  const found: IrStmt[] = [];
  for (const fn of mod.functions ?? [])
    everyStmtList(fn.body, {
      stmt: (stmt) => {
        found.push(stmt);
        return true;
      },
      expr: () => true,
    });
  return found;
}

/** Every hidden local the program declares or writes. */
function hiddenLocals(mod: IrModule): Set<string> {
  const ids = new Set<string>();
  for (const stmt of statementsOf(mod))
    if ((stmt.kind === "varDecl" || stmt.kind === "assign") && stmt.localId.startsWith("%"))
      ids.add(stmt.localId);
  return ids;
}

/** The declaration that binds `name` (`a` in the pattern, spelled `a.0`). */
function bindingOf(mod: IrModule, name: string): IrExpr | null {
  for (const stmt of statementsOf(mod))
    if (stmt.kind === "varDecl" && stmt.localId.startsWith(`${name}.`)) return stmt.init;
  return null;
}

/** The value a plain binding of `name` is assigned in destructuring
 * assignment (`name.0` writes). */
function assignedValueOf(mod: IrModule, name: string): IrExpr | null {
  for (const stmt of statementsOf(mod))
    if (stmt.kind === "assign" && stmt.localId.startsWith(`${name}.`)) return stmt.value;
  return null;
}

/** Whether the expression tree reads the latch's in-range test. */
function usesLatch(expr: IrExpr | null): boolean {
  const pending: unknown[] = [expr];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || node === undefined || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      pending.push(...node);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (record["kind"] === "varRef" && String(record["localId"]).startsWith("%dinRange"))
      return true;
    for (const value of Object.values(record)) if (typeof value === "object") pending.push(value);
  }
  return false;
}

function at<T>(values: T[], index: number): T {
  const value = values[index];
  if (value === undefined) throw new Error(`fixture node ${index} is missing`);
  return value;
}

function context(source: string, filename = "writes.js") {
  const file = parseSourceFile(filename, source, filename.endsWith(".js") ? "js" : "ts");
  const declarations: ts.VariableDeclaration[] = [];
  const assignments: ts.BinaryExpression[] = [];
  ts.walkPreorder(file, (node) => {
    if (ts.isVariableDeclaration(node)) declarations.push(node);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      assignments.push(node);
  });
  const lowerer = new Lowerer({ getTypeChecker: () => ({}) } as ts.Program, file, []);
  const symbols = new Map<ts.Node, ts.Symbol>();
  const resolve = vi
    .spyOn(lowerer, "resolveValueSymbol")
    .mockImplementation((node) => symbols.get(node) ?? null);
  const typeOf = vi
    .spyOn(lowerer, "typeOf")
    .mockReturnValue({ flags: ts.TypeFlags.Any } as ts.Type);
  const bind = (decl: ts.VariableDeclaration, writes: ts.BinaryExpression[]) => {
    const symbol = {} as ts.Symbol;
    symbols.set(decl.name, symbol);
    for (const write of writes) symbols.set(write.left, symbol);
  };
  return { file, declarations, assignments, lowerer, resolve, typeOf, bind };
}

test("indexes a JS file once while preserving captured writes, compound assignments and shadowing", () => {
  const ctx = context(`let captured = 0; let compound = 0; let shadow = 0; let untouched = 0;
function mutate(value) { captured = value; compound += value; let shadow = 0; shadow = value; }`);
  const captured = at(ctx.declarations, 0),
    compound = at(ctx.declarations, 1),
    shadow = at(ctx.declarations, 2);
  const untouched = at(ctx.declarations, 3),
    innerShadow = at(ctx.declarations, 4);
  ctx.bind(captured, [at(ctx.assignments, 0)]);
  ctx.bind(compound, [at(ctx.assignments, 1)]);
  ctx.bind(shadow, []);
  ctx.bind(untouched, []);
  ctx.bind(innerShadow, [at(ctx.assignments, 2)]);
  const walk = vi.spyOn(ctx.file.file.wire, "preorder");
  for (let i = 0; i < 20; i++) {
    expect(jsBindingHasOpenWrites(ctx.lowerer, captured)).toBe(true);
    expect(jsBindingHasOpenWrites(ctx.lowerer, compound)).toBe(true);
    expect(jsBindingHasOpenWrites(ctx.lowerer, shadow)).toBe(false);
    expect(jsBindingHasOpenWrites(ctx.lowerer, untouched)).toBe(false);
  }
  expect(walk).toHaveBeenCalledTimes(1);
});

test("keeps scope indexes separate and rechecks contextual RHS types", () => {
  const ctx = context(`function first(value) { let item = 0; return () => { item = value; }; }
function second(value) { let item = 0; item = value; }`);
  const first = at(ctx.declarations, 0),
    second = at(ctx.declarations, 1);
  ctx.bind(first, [at(ctx.assignments, 0)]);
  ctx.bind(second, [at(ctx.assignments, 1)]);
  ctx.typeOf.mockReturnValue({ flags: ts.TypeFlags.Number } as ts.Type);
  expect(jsBindingHasOpenWrites(ctx.lowerer, first)).toBe(false);
  ctx.typeOf.mockReturnValue({ flags: ts.TypeFlags.Unknown } as ts.Type);
  expect(jsBindingHasOpenWrites(ctx.lowerer, first)).toBe(true);
  expect(jsBindingHasOpenWrites(ctx.lowerer, second)).toBe(true);
  expect(ctx.lowerer.jsBindingWritesByOwner.size).toBe(2);
});

test("typed declarations retain their annotation without scanning or checker queries", () => {
  for (const [source, filename] of [
    ["let item: number = 0;", "writes.ts"],
    ["/** @type {number} */ let item = 0;", "writes.js"],
  ] as const) {
    const ctx = context(source, filename);
    expect(jsBindingHasOpenWrites(ctx.lowerer, at(ctx.declarations, 0))).toBe(false);
    expect(ctx.resolve).not.toHaveBeenCalled();
    expect(ctx.typeOf).not.toHaveBeenCalled();
    expect(ctx.lowerer.jsBindingWritesByOwner.size).toBe(0);
  }
});

/* Array destructuring walks the array iterator, which latches: a step past
 * the end answers undefined forever after. A positional read would see
 * whatever an earlier default's side effects appended, so the lowering
 * tracks a hidden `%destrDone` flag for the positions after an element that
 * can run program code, and pure defaults keep their plain reads. */

const GROWS = `function grow(xs: string[], v: string): string {
  xs.push(v);
  return v;
}
`;

test("a default that can grow the source latches the positions after it", async () => {
  const mod = await lowerProgram(`${GROWS}
function run(): void {
  const xs: string[] = [];
  const [a = grow(xs, "a"), b] = xs;
  console.log(a, b, xs.length);
}
run();
`);
  const locals = hiddenLocals(mod);
  expect([...locals].some((id) => id.startsWith("%destrDone"))).toBe(true);
  expect(usesLatch(bindingOf(mod, "b"))).toBe(true);
});

test("a pure default keeps the plain read and declares no latch", async () => {
  const mod = await lowerProgram(`
function run(): void {
  const xs: number[] = [];
  const [a = 0, b = 1, c] = xs;
  console.log(a, b, c);
}
run();
`);
  const locals = [...hiddenLocals(mod)];
  expect(locals.some((id) => id.startsWith("%destrDone"))).toBe(false);
  expect(locals.some((id) => id.startsWith("%dinRange"))).toBe(false);
  expect(usesLatch(bindingOf(mod, "b"))).toBe(false);
  expect(usesLatch(bindingOf(mod, "c"))).toBe(false);
});

test("an effectful last element needs no latch: no position follows it", async () => {
  const mod = await lowerProgram(`${GROWS}
function run(): void {
  const xs: string[] = [];
  const [a = grow(xs, "a")] = xs;
  console.log(a, xs.length);
}
run();
`);
  const locals = [...hiddenLocals(mod)];
  expect(locals.some((id) => id.startsWith("%destrDone"))).toBe(false);
});

test("a rest element after an effectful default drains nothing once done", async () => {
  const mod = await lowerProgram(`${GROWS}
function run(): void {
  const xs: string[] = [];
  const [a = grow(xs, "a"), ...tail] = xs;
  console.log(a, tail.length, xs.length);
}
run();
`);
  const tail = bindingOf(mod, "tail");
  expect(usesLatch(tail)).toBe(true);
  // In range the rest is the source's tail; done, it is the empty array.
  expect(tail?.kind === "ternary" && tail.else_.kind === "arrayLit").toBe(true);
});

test("destructuring assignment reads a grown source the same way", async () => {
  const mod = await lowerProgram(`${GROWS}
function run(): void {
  const xs: string[] = [];
  let a = "";
  let b: string | undefined = "kept";
  [a = grow(xs, "a"), b] = xs;
  console.log(a, b, xs.length);
}
run();
`);
  const locals = [...hiddenLocals(mod)];
  expect(locals.some((id) => id.startsWith("%destrDone"))).toBe(true);
  expect(usesLatch(assignedValueOf(mod, "b"))).toBe(true);
});

test("a member target's default latches the assignment positions after it", async () => {
  const mod = await lowerProgram(`${GROWS}
interface Box {
  v: string;
  w: string | undefined;
}
function run(box: Box): void {
  const xs: string[] = [];
  [box.v = grow(xs, "v"), box.w] = xs;
  console.log(box.v, box.w, xs.length);
}
run({ v: "", w: "kept" });
`);
  const locals = [...hiddenLocals(mod)];
  expect(locals.some((id) => id.startsWith("%destrDone"))).toBe(true);
});

/** The index of the first statement matching `pred` in lowering order. */
function firstStatementIndex(mod: IrModule, pred: (stmt: IrStmt) => boolean): number {
  return statementsOf(mod).findIndex(pred);
}

/** The latched iterator steps (`%dinRange` declarations), in lowering order. */
function latchSteps(mod: IrModule): number[] {
  const steps: number[] = [];
  statementsOf(mod).forEach((stmt, i) => {
    if (stmt.kind === "varDecl" && stmt.localId.startsWith("%dinRange")) steps.push(i);
  });
  return steps;
}

/** Where `name`'s declaration or plain assignment sits in lowering order. */
function bindingIndex(mod: IrModule, name: string): number {
  return firstStatementIndex(
    mod,
    (stmt) =>
      (stmt.kind === "varDecl" || stmt.kind === "assign") &&
      stmt.localId.startsWith(`${name}.`) &&
      (stmt.kind === "assign" || stmt.init !== null),
  );
}

test("the effectful element's own step latches before its default runs", async () => {
  // Growing an empty source past the next index must not feed that index:
  // `b` takes its default, as in Node.
  const mod = await lowerProgram(`
function run(): void {
  const xs: number[] = [];
  const [a = (xs.push(1, 2), 0), b = 99] = xs;
  console.log(a, b, xs.length);
}
run();
`);
  // One step per position, and `a`'s own step runs before its default.
  const steps = latchSteps(mod);
  expect(steps).toHaveLength(2);
  expect(steps[0]!).toBeLessThan(bindingIndex(mod, "a"));
  expect(steps[1]!).toBeGreaterThan(bindingIndex(mod, "a"));
});

test("the pure positions before the effectful element keep their plain reads", async () => {
  const mod = await lowerProgram(`${GROWS}
function run(): void {
  const xs: string[] = ["x"];
  const [p = "p", a = grow(xs, "a"), b] = xs;
  console.log(p, a, b, xs.length);
}
run();
`);
  expect(usesLatch(bindingOf(mod, "p"))).toBe(false);
  const steps = latchSteps(mod);
  expect(steps).toHaveLength(2);
  expect(steps[0]!).toBeGreaterThan(bindingIndex(mod, "p"));
  expect(steps[0]!).toBeLessThan(bindingIndex(mod, "a"));
  expect(usesLatch(bindingOf(mod, "b"))).toBe(true);
});

test("destructuring assignment latches the effectful element's own step", async () => {
  const mod = await lowerProgram(`
function run(): void {
  const xs: number[] = [];
  let a = -1;
  let b = -1;
  [a = (xs.push(1, 2), 0), b = 99] = xs;
  console.log(a, b, xs.length);
}
run();
`);
  const steps = latchSteps(mod);
  expect(steps).toHaveLength(2);
  const assignA = firstStatementIndex(
    mod,
    (stmt) => stmt.kind === "assign" && stmt.localId.startsWith("a."),
  );
  expect(steps[0]!).toBeLessThan(assignA);
  expect(steps[1]!).toBeGreaterThan(assignA);
});

test.each([
  ["array", "string[]", "number", '[""]', "0"],
  ["index signature", "{ [key: string]: string }", "string", '{ slot: "" }', '"slot"'],
])(
  "a computed %s target evaluates the key before its iterator step",
  async (_, sink, key, init, at) => {
    const mod = await lowerProgram(`
function run(xs: string[], sink: ${sink}, at: () => ${key}): void {
  let b: string | undefined = "kept";
  [sink[at()], b] = xs;
  console.log(b);
}
run([], ${init}, () => ${at});
`);
    const index = firstStatementIndex(
      mod,
      (stmt) => stmt.kind === "varDecl" && stmt.localId.startsWith("%dtIdx"),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    expect(latchSteps(mod)[0]!).toBeGreaterThan(index);
  },
);

test.each([
  ["a plain read", "a = 0, ", 1],
  ["a leading elision", ", ", 1],
  ["an elision after an effectful default", "a = grow(), , ", 2],
])(
  "assignment steps through %s before evaluating a later target reference",
  async (_, prefix, stepsBeforeKey) => {
    const mod = await lowerProgram(`
function run(xs: number[], sink: number[], at: () => number, grow: () => number): void {
  let a = -1;
  [${prefix}sink[at()] = 99] = xs;
  console.log(a, sink[0]);
}
run([], [-1], () => 0, () => 0);
`);
    const index = firstStatementIndex(
      mod,
      (stmt) => stmt.kind === "varDecl" && stmt.localId.startsWith("%dtIdx"),
    );
    const steps = latchSteps(mod);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(steps).toHaveLength(stepsBeforeKey + 1);
    expect(steps[stepsBeforeKey - 1]!).toBeLessThan(index);
    expect(steps[stepsBeforeKey]!).toBeGreaterThan(index);
  },
);

test("a rest element after a default that ran in range drains the grown source", async () => {
  // The default runs for an explicit undefined element, so the iterator is
  // still live and the rest keeps the source's tail in the in-range arm.
  const mod = await lowerProgram(`
function grow(xs: (string | undefined)[]): string {
  xs.push("u");
  return "u";
}
function run(): void {
  const xs: (string | undefined)[] = [undefined, "t1"];
  const [a = grow(xs), ...tail] = xs;
  console.log(a, JSON.stringify(tail), xs.length);
}
run();
`);
  const tail = bindingOf(mod, "tail");
  expect(usesLatch(tail)).toBe(true);
  expect(tail?.kind === "ternary" && tail.then.kind !== "arrayLit").toBe(true);
});

/** Every strict equality of an untyped value with another value in the
 * module, as the kind of its compared side's type. */
function dynScalarEqRights(mod: IrModule): string[] {
  const kinds: string[] = [];
  const pending: unknown[] = [mod.functions ?? []];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || node === undefined || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      pending.push(...node);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (record["kind"] === "dynScalarEq") {
      const right = record["right"] as IrExpr;
      kinds.push(right.kind === "dynFrom" ? "dynFrom" : right.type.kind);
    }
    for (const value of Object.values(record)) if (typeof value === "object") pending.push(value);
  }
  return kinds.sort();
}

test("an untyped switch compares string, number and boolean tests without boxing them", async () => {
  const mod = await lowerProgram(`
const prefix = "data-";
function classify(value: unknown): string {
  switch (value) {
    case "className":
      return "class";
    case prefix + "id":
      return "data";
    case 60:
      return "lt";
    case true:
      return "yes";
    case null:
      return "null";
    default:
      return "other";
  }
}
console.log(classify("className"), classify("data-id"), classify(60), classify(true), classify(null));
`);
  expect(dynScalarEqRights(mod)).toEqual(["bool", "f64", "string", "string"]);
});

/** Every IR node of `kind` in the module, in traversal order. */
function nodesOf(mod: IrModule, kind: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const pending: unknown[] = [mod];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node === null || node === undefined || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      pending.push(...node);
      continue;
    }
    const record = node as Record<string, unknown>;
    if (record["kind"] === kind) found.push(record);
    for (const value of Object.values(record)) if (typeof value === "object") pending.push(value);
  }
  return found;
}

test("a rest binding excludes the key a runtime computed sibling read", async () => {
  const mod = await lowerProgram(
    `
function omit(messages, key) {
  const { [key]: said, ...others } = messages ?? {};
  return [said, others];
}
console.log(omit({ a: 1, b: 2 }, "a"));
`,
    "main.mjs",
  );
  const restCalls = nodesOf(mod, "libCall").filter((call) => call["fn"] === "dyn.objectRest");
  expect(restCalls).toHaveLength(1);
  const args = restCalls[0]!["args"] as unknown as IrExpr[];
  const excluded = args[1]!;
  if (excluded.kind !== "dynArrLit") throw new Error(`expected dynArrLit, got ${excluded.kind}`);
  const [savedKey] = excluded.elems;
  if (savedKey?.kind !== "varRef") throw new Error(`expected the saved key, got ${savedKey?.kind}`);
  expect(savedKey.localId.startsWith("%patternKey")).toBe(true);
  // The saved key is the ToPropertyKey conversion, declared once, and both
  // the keyed read and the rest exclusion reference that one local.
  const declaration = statementsOf(mod).find(
    (stmt) => stmt.kind === "varDecl" && stmt.localId === savedKey.localId,
  );
  const init = declaration?.kind === "varDecl" ? declaration.init : null;
  if (init === null) throw new Error("expected the saved key's declaration and initializer");
  expect(init.kind === "libCall" && init.fn === "dyn.propertyKey").toBe(true);
  const references = nodesOf(mod, "varRef").filter((ref) => ref["localId"] === savedKey.localId);
  expect(references).toHaveLength(2);
});
