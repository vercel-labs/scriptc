/* A fixed tuple spread has a compile-time argument count, so completion
 * flattens it into the callee's positional slots. The operand's evaluation
 * rides on the FIRST field's IR (a hidden tuple local the later fields read),
 * so a call whose parameters run out before the tuple does must still run it:
 * JavaScript evaluates every argument, then drops the surplus. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrFunction, IrModule } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function build(files: Record<string, string>): Promise<IrModule> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-call-arguments-")));
  dirs.push(dir);
  const entry = join(dir, "main.mjs");
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return deserializeModule(await readFile(outPath, "utf8"));
}

/** Every expression `fn`'s body holds, at any depth. */
function expressionsOf(fn: IrFunction): IrExpr[] {
  const found: IrExpr[] = [];
  everyStmtList(fn.body, {
    stmt: () => true,
    expr: (e) => {
      found.push(e);
      return true;
    },
  });
  return found;
}

/** The calls `fn`'s body makes to `callee`. */
function callsTo(fn: IrFunction, callee: string): (IrExpr & { kind: "call" })[] {
  return expressionsOf(fn).filter(
    (e): e is IrExpr & { kind: "call" } => e.kind === "call" && e.callee === callee,
  );
}

/** The deferred fences this module carries: a JavaScript source reports an
 * unsupported construct at the statement that runs it, not at build time. */
function fences(mod: IrModule): string[] {
  const found: string[] = [];
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: (s) => {
        if (s.kind === "runtimeFence") found.push(s.message);
        return true;
      },
      expr: () => true,
    });
  return found;
}

/** Calls to `name` anywhere in the module (a surplus operand may sit in the
 * module initializer rather than in a function). */
function moduleCalls(mod: IrModule, callee: string): (IrExpr & { kind: "call" })[] {
  return mod.functions.flatMap((fn) => callsTo(fn, callee));
}

/** The statement kinds one argument's IR holds, in order. */
function statementKinds(arg: IrExpr): { stmt: string; init?: string; expr?: string }[] {
  if (arg.kind !== "seqExpr") return [];
  return arg.stmts.map((s) =>
    s.kind === "varDecl"
      ? { stmt: "varDecl", init: s.init === null ? "none" : s.init.kind }
      : s.kind === "exprStmt"
        ? { stmt: "exprStmt", expr: s.expr.kind }
        : { stmt: s.kind },
  );
}

const PAIR = `/** @returns {[number, number]} */
function pair(tag) {
  seen.push(tag);
  return [1, 2];
}
const seen = [];
`;

test("a surplus fixed tuple spread into a call still evaluates its operand", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
${PAIR}
console.log(one(7, ...pair("t")));
`,
  });
  // The operand's call survives: it is no longer dropped with the surplus field.
  const pairs = moduleCalls(mod, "pair");
  expect(pairs.length).toBe(1);
  // One native slot: the tuple the surplus spread reads, then the literal 7,
  // which nothing the operand does can change, read behind it. The call
  // itself receives only the parameter the callee names.
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "one",
  )[0]!;
  expect(call.args.length).toBe(1);
  expect(statementKinds(call.args[0]!)).toEqual([{ stmt: "varDecl", init: "call" }]);
  const arg = call.args[0]!;
  expect(arg.kind === "seqExpr" ? arg.result.kind : arg.kind).toBe("dynFrom");
});

test("a surplus fixed tuple spread into `new` still evaluates its operand", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
class Box { constructor(a) { this.a = a; } }
${PAIR}
console.log(new Box(7, ...pair("t")).a);
`,
  });
  expect(moduleCalls(mod, "pair").length).toBe(1);
  const news = mod.functions.flatMap((fn) =>
    expressionsOf(fn).filter((e) => e.kind === "new" || e.kind === "newValue"),
  );
  expect(news.length).toBe(1);
  const args = news[0]!.kind === "new" ? news[0]!.args : [];
  expect(args.length).toBe(1);
  expect(statementKinds(args[0]!)).toEqual([{ stmt: "varDecl", init: "call" }]);
});

test("a surplus tuple spread over a name leaves the parameter alone", async () => {
  // The operand is a plain read of a tuple binding: nothing observable is
  // left to run, so the surplus field drops without staging anything.
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
/** @type {[number, number]} */
const t = [1, 2];
console.log(one(7, ...t));
`,
  });
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "one",
  )[0]!;
  expect(call.args.length).toBe(1);
  expect(call.args[0]!.kind).toBe("dynFrom");
});

test("a tuple spread that fills a parameter still evaluates its operand once", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
function two(a, b) { return a + b; }
${PAIR}
console.log(two(7, ...pair("t")));
`,
  });
  expect(moduleCalls(mod, "pair").length).toBe(1);
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "two",
  )[0]!;
  expect(call.args.length).toBe(2);
});

test("a last argument a surplus operand may write is snapshotted ahead of it", async () => {
  // Node reads x before the spread's operand runs, so one(x, ...set2())
  // passes x's old value: the read is staged in a hidden local ahead of the
  // operand instead of moving behind it.
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
let x = 1;
/** @returns {[number, number]} */
function set2() { x = 2; return [3, 4]; }
console.log(one(x, ...set2()));
`,
  });
  const call = callsTo(
    mod.functions.find((f) => f.name === "%init.0")!,
    "one",
  )[0]!;
  expect(call.args.length).toBe(1);
  const arg = call.args[0]!;
  const kinds = statementKinds(arg);
  expect(kinds.length).toBe(2);
  expect(kinds[0]!.stmt).toBe("varDecl");
  expect(kinds[0]!.init).not.toBe("call");
  expect(kinds[1]).toEqual({ stmt: "varDecl", init: "call" });
  expect(arg.kind === "seqExpr" ? arg.result.kind : arg.kind).toBe("varRef");
  expect(fences(mod)).toEqual([]);
});

test("a plain local read the surplus operand writes is snapshotted, not moved", async () => {
  // A typed parameter takes the local as a plain varRef, which discarding
  // would not observe; the operand assigns it before yielding its tuple. Node
  // passes the old value, so the read is staged ahead of the operand.
  const mod = await build({
    "main.mjs": `'use strict';
/** @param {number} a */
function num(a) { return a; }
/** @returns {[number, number]} */
function tuple() { return [7, 8]; }
function local() {
  let n = 10;
  return num(n, ...(/** @type {[number, number]} */ ((n = 20), tuple())));
}
console.log(local());
`,
  });
  const fn = mod.functions.find((f) => f.name === "local")!;
  const call = callsTo(fn, "num")[0]!;
  expect(call.args.length).toBe(1);
  const arg = call.args[0]!;
  expect(statementKinds(arg)).toEqual([
    { stmt: "varDecl", init: "varRef" },
    { stmt: "varDecl", init: "seqExpr" },
  ]);
  expect(arg.kind === "seqExpr" ? arg.result.kind : arg.kind).toBe("varRef");
});

/** The expression `e` holds as the result of a seqExpr whose statements
 * run first, with those statements' kinds. */
function trailingOf(e: IrExpr): { stmts: string[]; result: IrExpr } | null {
  if (e.kind !== "seqExpr") return null;
  return { stmts: statementKinds(e).map((k) => k.init ?? k.expr ?? k.stmt), result: e.result };
}

test("a surplus operand into a parameterless function runs before the call", async () => {
  // The callee names no parameter, so no argument carries the operand: it
  // runs between the (empty) argument list and the invocation.
  const mod = await build({
    "main.mjs": `'use strict';
function none() { return 0; }
${PAIR}
console.log(none(...pair("t")));
`,
  });
  expect(fences(mod)).toEqual([]);
  expect(moduleCalls(mod, "pair").length).toBe(1);
  const init = mod.functions.find((f) => f.name === "%init.0")!;
  const call = callsTo(init, "none")[0]!;
  expect(call.args.length).toBe(0);
  const wrapped = expressionsOf(init)
    .map(trailingOf)
    .find((t) => t !== null && t.result === call);
  expect(wrapped?.stmts).toEqual(["call"]);
});

test("a surplus operand into a parameterless constructor runs before `new`", async () => {
  const mod = await build({
    "main.mjs": `'use strict';
class Empty { constructor() { this.n = 0; } }
${PAIR}
console.log(new Empty(...pair("t")).n);
`,
  });
  expect(fences(mod)).toEqual([]);
  expect(moduleCalls(mod, "pair").length).toBe(1);
  const init = mod.functions.find((f) => f.name === "%init.0")!;
  const constructed = expressionsOf(init).find((e) => e.kind === "new")!;
  expect(constructed.kind === "new" ? constructed.args.length : -1).toBe(0);
  const wrapped = expressionsOf(init)
    .map(trailingOf)
    .find((t) => t !== null && t.result === constructed);
  expect(wrapped?.stmts).toEqual(["call"]);
});

test("an effectful surplus source argument still fences by name", async () => {
  // A surplus source argument the completion lowers itself keeps its refusal:
  // the fix is about the values a tuple spread hands over pre-lowered.
  const mod = await build({
    "main.mjs": `'use strict';
function one(a) { return a; }
${PAIR}
console.log(one(7, pair("t")));
`,
  });
  expect(fences(mod).join("\n")).toContain("surplus arguments with side effects");
});
