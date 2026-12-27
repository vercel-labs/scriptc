/* A computed short-circuit key that carries an erased scalar assertion — a TS
 * `raw as string`, or a JavaScript JSDoc `@type {string}` cast of it —
 * converts whatever value the variable holds: JavaScript erases the assertion,
 * so a number key names "7" and no type check runs first. The lowering converts
 * that raw key with `coerceInto`, which drops the assertion's scalar check when
 * the value goes straight back into a checked-dynamic slot; `coerceToExpected`
 * cannot, because only the source node says the value is an assertion's. A
 * retained check would throw a TypeError for a key Node converts, before
 * ToPropertyKey ever runs.
 *
 * The differential cases are the `asserted-key`, `asserted-key-present` and
 * `instance-asserted` attempts in
 * tests/corpus/nullish-assignment-computed-key-order.js. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../../index.js";
import type { IrExpr, IrFunction, IrModule, IrStmt } from "../../../ir/ir.js";
import { everyStmtList } from "../../../ir/traverse.js";

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function lowerProgram(files: Record<string, string>, entry: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-short-circuit-key-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, entry), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

/** Every expression of the function's body, the statements' own expressions
 * included. */
function expressions(fn: IrFunction): IrExpr[] {
  const found: IrExpr[] = [];
  everyStmtList(fn.body, {
    stmt: () => true,
    expr: (expr) => {
      found.push(expr);
      return true;
    },
  });
  return found;
}

function functionNamed(mod: IrModule, name: string): IrFunction {
  const fn = (mod.functions ?? []).find((candidate) => candidate.name === name);
  if (!fn)
    throw new Error(
      `no function ${name} in ${(mod.functions ?? [])
        .map((candidate) => candidate.name)
        .join(", ")}`,
    );
  return fn;
}

function isPropertyKey(expr: IrExpr): boolean {
  return expr.kind === "libCall" && expr.fn === "dyn.propertyKey";
}

function isNullishRefusal(stmt: IrStmt): boolean {
  return stmt.kind === "if" && stmt.cond.kind === "dynTest" && stmt.cond.test === "nullish";
}

/** The statement list that both refuses a nullish receiver and converts the
 * key, and where each of the two sits in it: the refusal must come first, so a
 * key's ToPropertyKey never runs for a receiver that cannot be read
 * (keyedPropertyKey). */
function refusalBeforeConversion(fn: IrFunction): { refusal: number; conversion: number } | null {
  const lists: IrStmt[][] = [fn.body];
  for (const expr of expressions(fn)) if (expr.kind === "seqExpr") lists.push(expr.stmts);
  for (const list of lists) {
    const refusal = list.findIndex(isNullishRefusal);
    const conversion = list.findIndex(
      (stmt) => stmt.kind === "varDecl" && stmt.init !== null && isPropertyKey(stmt.init),
    );
    if (refusal >= 0 && conversion >= 0) return { refusal, conversion };
  }
  return null;
}

/** What the adaptation asks of the keyed read: no check on the key's asserted
 * scalar type, one conversion of the raw key, and the refusal ahead of it. */
function expectErasedKey(fn: IrFunction): void {
  expect(expressions(fn).filter((expr) => expr.kind === "dynCheck")).toEqual([]);
  const keys = expressions(fn).filter(isPropertyKey);
  expect(keys).toHaveLength(1);
  const order = refusalBeforeConversion(fn);
  expect(order).not.toBeNull();
  expect(order!.refusal).toBeLessThan(order!.conversion);
}

test("a TS assertion key keeps the dyn value the assertion names", async () => {
  const mod = await lowerProgram(
    {
      "main.ts": `
function through(receiver: any, raw: unknown) {
  return (receiver[raw as string] ??= 1);
}
console.log(through({}, 7));
`,
    },
    "main.ts",
  );
  expectErasedKey(functionNamed(mod, "through"));
});

test("a JSDoc cast key on a JavaScript instance is erased the same way", async () => {
  const mod = await lowerProgram(
    {
      "main.js": `
class Store {
  /** @param {unknown} raw */
  asserted(raw) {
    return (this[/** @type {string} */ (raw)] ??= 10);
  }
}
console.log(new Store().asserted(7));
`,
    },
    "main.js",
  );
  expectErasedKey(functionNamed(mod, "%Store.asserted"));
});
