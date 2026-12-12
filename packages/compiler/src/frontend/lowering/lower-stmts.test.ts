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

async function lowerProgram(source: string): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-destr-done-")));
  programDirs.push(dir);
  await writeFile(join(dir, "main.ts"), source);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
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
