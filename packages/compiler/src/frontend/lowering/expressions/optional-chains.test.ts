/* A call chained directly on an optional call — `f?.()(arg)` — is the TAIL
 * of that optional chain: when `f` is nullish JS answers undefined for the
 * whole expression instead of calling undefined. The lowering enters at the
 * guarded call and lowers the outer call, arguments included, inside the
 * guard (optional-chains.ts, isOptionalChainTail / chainTailCall). The
 * differential case is tests/corpus/optional-call-chain-tail.ts; the
 * parenthesized spelling `(f?.())(arg)` is a separate chain and still
 * throws, which the checker refuses. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../../../index.js";
import type { IrExpr, IrModule } from "../../../ir/ir.js";
import { everyStmtList } from "../../../ir/traverse.js";

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

const TYPED_PRELUDE = [
  "type Inner = (n: number) => string;",
  "type Outer = () => Inner;",
  "function pick(x: boolean): Outer | undefined {",
  '  return x ? () => (n: number) => "v" + n : undefined;',
  "}",
];

async function lowerProgram(files: Record<string, string>, entry = "main.ts"): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-optional-call-tail-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, entry), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const mod = deserializeModule(await readFile(outPath, "utf8"));
  expect(validateModule(mod)).toEqual([]);
  return mod;
}

async function refusedProgram(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-optional-call-tail-"));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  if (result.ok) throw new Error("expected the program to be refused");
  return result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n");
}

function expressions(mod: IrModule): IrExpr[] {
  const found: IrExpr[] = [];
  for (const fn of mod.functions ?? [])
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (expr) => {
        found.push(expr);
        return true;
      },
    });
  return found;
}

/** Every expression under `root`, `root` included. */
function under(root: IrExpr): IrExpr[] {
  const found: IrExpr[] = [];
  everyStmtList([{ kind: "exprStmt", expr: root, loc: root.loc }], {
    stmt: () => true,
    expr: (expr) => {
      found.push(expr);
      return true;
    },
  });
  return found;
}

/** A call ON the guarded value lowered outside its guard — the shape that
 * reaches the call with undefined when the guarded callee is nullish
 * (Node's TypeError) instead of short-circuiting the chain. A checked value
 * is boxed first (`dynCall(dynFrom(optChain(…)))`); a dyn chain is the
 * call's callee directly (`dynCall(optChain(…))`). */
function callsOnGuardOutsideChain(mod: IrModule): IrExpr[] {
  return expressions(mod).filter((expr) => {
    if (expr.kind !== "dynCall") return false;
    const callee = expr.callee;
    return (
      callee.kind === "optChain" || (callee.kind === "dynFrom" && callee.value.kind === "optChain")
    );
  });
}

test("a call chained on an optional call lowers inside that call's guard", async () => {
  const mod = await lowerProgram({
    "main.ts": [
      ...TYPED_PRELUDE,
      "const a = pick(true);",
      "const b = pick(false);",
      "console.log(a?.()(1), b?.()(1));",
    ].join("\n"),
  });
  const chains = expressions(mod).filter((expr) => expr.kind === "optChain");
  expect(chains).toHaveLength(2);
  // The outer call is the guard's body, not a call of the guarded value.
  expect(callsOnGuardOutsideChain(mod)).toEqual([]);
  for (const chain of chains) {
    if (chain.kind !== "optChain") continue;
    expect(under(chain.body).some((expr) => expr.kind === "dynCall")).toBe(true);
  }
});

test("the chained call's arguments evaluate only on the present path", async () => {
  const mod = await lowerProgram({
    "main.ts": [
      ...TYPED_PRELUDE,
      "let evals = 0;",
      "function arg(): number {",
      "  evals++;",
      "  return 1;",
      "}",
      "const b = pick(false);",
      "console.log(b?.()(arg()), evals);",
    ].join("\n"),
  });
  for (const chain of expressions(mod).filter((expr) => expr.kind === "optChain")) {
    if (chain.kind !== "optChain") continue;
    // The argument side effect sits in the lazily lowered body, so a nullish
    // callee short-circuits before it runs.
    expect(under(chain.body).some((expr) => expr.kind === "call")).toBe(true);
    expect(under(chain.receiver).some((expr) => expr.kind === "call")).toBe(false);
  }
});

test("a JavaScript source keeps the whole chain inside one guard", async () => {
  const mod = await lowerProgram(
    {
      "main.mjs": `
function pick(x) {
  return x ? () => (n) => "v" + n : undefined;
}
const b = pick(false);
console.log(b?.()(2));
`,
    },
    "main.mjs",
  );
  expect(expressions(mod).filter((expr) => expr.kind === "optChain")).toHaveLength(1);
  expect(callsOnGuardOutsideChain(mod)).toEqual([]);
  const chain = expressions(mod).find((expr) => expr.kind === "optChain");
  if (chain?.kind === "optChain") {
    expect(under(chain.body).some((expr) => expr.kind === "dynCall")).toBe(true);
  }
});

test("a never-nullish callee keeps the plain call", async () => {
  const mod = await lowerProgram({
    "main.ts": [
      "type Inner = (n: number) => string;",
      "type Outer = () => Inner;",
      "const f: Outer = () => (n: number) => " + '"v" + n;',
      "console.log(f?.()(10));",
    ].join("\n"),
  });
  // The guard folds away: the call of the call is the value, with no chain.
  expect(expressions(mod).filter((expr) => expr.kind === "optChain")).toEqual([]);
  expect(expressions(mod).some((expr) => expr.kind === "callValue")).toBe(true);
});

test("a parenthesized callee ends the chain and stays refused", async () => {
  const diagnostics = await refusedProgram({
    "main.ts": [...TYPED_PRELUDE, "const b = pick(false);", "console.log((b?.())(6));"].join("\n"),
  });
  // `(b?.())` is its own chain: calling its undefined result throws, which
  // the checker refuses instead of the lowering short-circuiting it.
  expect(diagnostics).toContain("SC0001");
});
