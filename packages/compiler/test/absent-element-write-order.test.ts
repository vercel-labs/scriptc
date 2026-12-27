/* A store into a class instance whose value may hold an absence evaluates
 * in JavaScript's order: the receiver, then the key, then the right-hand
 * side, and only then does the member write throw Node's TypeError. The
 * lowering holds the value in a hidden local and tests the absent arm as a
 * statement after it, so the value's side effects run before the throw
 * instead of being dropped by a check fused into the setter's receiver. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import type { IrExpr, IrModule, IrStmt } from "../src/ir/ir.js";

async function compileToIr(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-absent-element-write-"));
  try {
    const entry = join(dir, "main.ts");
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

function bodyOf(mod: IrModule, name: string): readonly IrStmt[] {
  const fn = mod.functions.find((candidate) => candidate.name === name);
  expect(fn, `no function ${name}`).toBeDefined();
  return fn!.body;
}

/** Whether `expr` calls `callee` anywhere inside it. */
function callsCallee(expr: IrExpr | null | undefined, callee: string): boolean {
  if (expr === null || expr === undefined) return false;
  const node = expr as unknown as Record<string, unknown> & { kind: string };
  if (node.kind === "call" && node["callee"] === callee) return true;
  if (node.kind === "libCall" && node["fn"] === callee) return true;
  return Object.values(node).some((value) => {
    if (Array.isArray(value)) return value.some((item) => callsCallee(item as IrExpr, callee));
    if (typeof value === "object" && value !== null && "kind" in value)
      return callsCallee(value as IrExpr, callee);
    return false;
  });
}

const SOURCE = `
class Panel {
  writes = 0;
  value = "initial";
  set text(next: string) {
    this.writes++;
    this.value = next;
  }
}
const panels: Panel[] = [new Panel()];
function note(): string {
  console.log("note");
  return "next";
}
function write(index: number): void {
  (panels[index] as { text: string })["text"] = note();
}
write(0);
write(3);
`;

test("an absent element write runs the value before the member-write check", async () => {
  const body = bodyOf(await compileToIr(SOURCE), "write");
  // The store is one block: the receiver, then the value, then the test.
  const block = body.find((stmt) => stmt.kind === "block");
  expect(block, "the store is not a block").toBeDefined();
  const stmts = (block as Extract<IrStmt, { kind: "block" }>).body;
  const valueStmt = stmts.findIndex(
    (stmt) => stmt.kind === "varDecl" && callsCallee(stmt.init, "note"),
  );
  const checkStmt = stmts.findIndex(
    (stmt) => stmt.kind === "if" && stmt.cond.kind === "unionIsTag",
  );
  expect(valueStmt, "the value is not held in a local").toBeGreaterThanOrEqual(0);
  expect(checkStmt, "the absent arm is not tested as a statement").toBeGreaterThanOrEqual(0);
  // The value's side effects run before the throw.
  expect(valueStmt).toBeLessThan(checkStmt);
  const check = stmts[checkStmt] as Extract<IrStmt, { kind: "if" }>;
  expect(
    callsCallee(
      check.then?.[0]?.kind === "exprStmt" ? check.then[0].expr : null,
      "error.nodeThrow",
    ),
  ).toBe(true);
  // The setter runs the narrowed receiver and the held value: no check sits
  // in the receiver argument.
  const setter = check.else_?.find(
    (stmt) => stmt.kind === "exprStmt" && callsCallee(stmt.expr, "%Panel.set:text"),
  );
  expect(setter, "the setter call is not on the present arm").toBeDefined();
  const call = (setter as Extract<IrStmt, { kind: "exprStmt" }>).expr as Extract<
    IrExpr,
    { kind: "call" }
  >;
  const held = (stmts[valueStmt] as Extract<IrStmt, { kind: "varDecl" }>).localId;
  expect(call.args[0]?.kind).toBe("unionNarrow");
  expect(call.args[1]).toMatchObject({ kind: "varRef", localId: held });
  expect(callsCallee(call.args[0], "error.nodeThrow")).toBe(false);
});

test("a present instance keeps the direct setter call", async () => {
  const body = bodyOf(
    await compileToIr(`
class Panel {
  value = "initial";
  set text(next: string) {
    this.value = next;
  }
}
function note(): string {
  console.log("note");
  return "next";
}
function write(panel: Panel): void {
  panel["text"] = note();
}
write(new Panel());
`),
    "write",
  );
  // The static path stays one setter call: no held value, no absent test.
  expect(body).toHaveLength(1);
  expect(body[0]?.kind).toBe("exprStmt");
  const call = (body[0] as Extract<IrStmt, { kind: "exprStmt" }>).expr as Extract<
    IrExpr,
    { kind: "call" }
  >;
  expect(call.kind).toBe("call");
  expect(call.callee).toBe("%Panel.set:text");
  expect(callsCallee(call, "note")).toBe(true);
});

test("a parenthesized value runs once", async () => {
  const body = bodyOf(
    await compileToIr(`
class Panel {
  value = "initial";
  set text(next: string) {
    this.value = next;
  }
}
const panels: Panel[] = [new Panel()];
function note(): string {
  console.log("note");
  return "next";
}
function write(index: number): void {
  (panels[index] as { text: string })["text"] = (note());
}
write(0);
`),
    "write",
  );
  const block = body.find((stmt) => stmt.kind === "block") as Extract<IrStmt, { kind: "block" }>;
  const stmts = block.body;
  // The value is evaluated once, into its local: the setter reads the local
  // and never lowers the parentheses again.
  const valueStmt = stmts.findIndex(
    (stmt) => stmt.kind === "varDecl" && callsCallee(stmt.init, "note"),
  );
  expect(valueStmt, "the value is not held in a local").toBeGreaterThanOrEqual(0);
  const held = (stmts[valueStmt] as Extract<IrStmt, { kind: "varDecl" }>).localId;
  const check = stmts.find(
    (stmt) => stmt.kind === "if" && stmt.cond.kind === "unionIsTag",
  ) as Extract<IrStmt, { kind: "if" }>;
  const setter = check.else_?.find(
    (stmt) => stmt.kind === "exprStmt" && callsCallee(stmt.expr, "%Panel.set:text"),
  ) as Extract<IrStmt, { kind: "exprStmt" }>;
  const call = setter.expr as Extract<IrExpr, { kind: "call" }>;
  expect(call.args[1]).toMatchObject({ kind: "varRef", localId: held });
  expect(callsCallee(call.args[1], "note")).toBe(false);
});

test("a conditional value lowers each branch once", async () => {
  const body = bodyOf(
    await compileToIr(`
class Panel {
  value = "initial";
  set text(next: string) {
    this.value = next;
  }
}
const panels: Panel[] = [new Panel()];
function noteA(): string {
  console.log("a");
  return "a";
}
function noteB(): string {
  console.log("b");
  return "b";
}
function write(index: number, pick: boolean): void {
  (panels[index] as { text: string })["text"] = pick ? noteA() : (noteB());
}
write(0, true);
`),
    "write",
  );
  const count = (name: string): number => {
    let seen = 0;
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(walk);
      if (value === null || typeof value !== "object") return;
      const node = value as Record<string, unknown> & { kind?: string };
      if (node.kind === "call" && node["callee"] === name) seen += 1;
      for (const key of Object.keys(node)) walk(node[key]);
    };
    walk(body);
    return seen;
  };
  expect(count("noteA")).toBe(1);
  expect(count("noteB")).toBe(1);
});

test("the receiver is pinned before the value rebinds it", async () => {
  // `holder.panel` is a mutable field read, and a read is repeatable, so it
  // used to stay live: the value's own assignment to the same field then
  // redirected the write. JavaScript evaluates the receiver first and the
  // store keeps the object it named, so the receiver is held in a local.
  const body = bodyOf(
    await compileToIr(`
class Panel {
  value = "initial";
  set text(next: string) {
    this.value = next;
  }
}
class Holder {
  panel: Panel | undefined = new Panel();
}
const holder = new Holder();
function note(): string {
  console.log("note");
  return "next";
}
function write(): void {
  (holder.panel as { text: string })["text"] = ((holder.panel = undefined), note());
}
write();
`),
    "write",
  );
  const block = body.find((stmt) => stmt.kind === "block") as Extract<IrStmt, { kind: "block" }>;
  const stmts = block.body;
  const receiverStmt = stmts[0];
  expect(receiverStmt?.kind).toBe("varDecl");
  const receiver = receiverStmt as Extract<IrStmt, { kind: "varDecl" }>;
  expect(receiver.init?.kind).toBe("fieldGet");
  const receiverLocal = receiver.localId;
  const valueStmt = stmts.findIndex(
    (stmt) => stmt.kind === "varDecl" && callsCallee(stmt.init, "note"),
  );
  expect(valueStmt).toBeGreaterThan(0);
  const check = stmts.find(
    (stmt) => stmt.kind === "if" && stmt.cond.kind === "unionIsTag",
  ) as Extract<IrStmt, { kind: "if" }>;
  expect((check.cond as Extract<IrExpr, { kind: "unionIsTag" }>).value).toMatchObject({
    kind: "varRef",
    localId: receiverLocal,
  });
  const setter = check.else_?.find(
    (stmt) => stmt.kind === "exprStmt" && callsCallee(stmt.expr, "%Panel.set:text"),
  ) as Extract<IrStmt, { kind: "exprStmt" }>;
  const call = setter.expr as Extract<IrExpr, { kind: "call" }>;
  expect(call.args[0]).toMatchObject({ kind: "unionNarrow", value: { localId: receiverLocal } });
});
