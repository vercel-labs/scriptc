import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../../index.js";

async function compileIr(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-websocket-ir-"));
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

function collectNodes(
  root: unknown,
  pred: (node: Record<string, unknown>) => boolean,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (pred(record)) out.push(record);
    for (const value of Object.values(record)) visit(value);
  };
  visit(root);
  return out;
}

function consoleLogArgs(module: { functions: unknown[] }): Record<string, unknown>[] {
  return collectNodes(
    module.functions,
    (node) => node["kind"] === "intrinsic" && node["name"] === "console.log",
  ).flatMap((node) => node["args"] as Record<string, unknown>[]);
}

// `READY_STATES` is a plain object literal, so a bare lookup also answers
// Object.prototype's members. Reading one through a receiver the static
// analysis resolves to the WebSocket global must not bake the inherited
// function as a number literal.
test("an inherited Object member read off the WebSocket global is not a ready-state constant", async () => {
  for (const member of ["toString", "valueOf", "hasOwnProperty", "constructor"]) {
    const module = await compileIr(
      `const value: any = (typeof WebSocket < "u" ? WebSocket : WebSocket).${member};\nconsole.log(typeof value);\n`,
    );
    const args = consoleLogArgs(module);
    expect(args, member).toHaveLength(1);
    expect(args[0]?.["kind"], member).not.toBe("numLit");
    const memberReads = collectNodes(
      module.functions,
      (node) =>
        node["kind"] === "dynKeyGet" &&
        (node["key"] as { value?: unknown } | undefined)?.value === member,
    );
    expect(memberReads, member).toHaveLength(1);
  }
});

test("the ready-state constants still bake as number literals", async () => {
  const module = await compileIr(
    `console.log((typeof WebSocket < "u" ? WebSocket : WebSocket).OPEN);\n`,
  );
  const args = consoleLogArgs(module);
  expect(args).toHaveLength(1);
  expect(args[0]).toMatchObject({ kind: "numLit", value: 1 });
});

// JavaScript evaluates every argument before the constructor call, so a
// surplus argument's effects happen after url and protocols, in source order.
test("surplus constructor arguments evaluate after the two the constructor reads", async () => {
  const module = await compileIr(`
function sideEffect(value: string): string {
  console.log(value);
  return value;
}
// @ts-expect-error the constructor takes two arguments
const socket = new WebSocket("ws://127.0.0.1:1", [], sideEffect("third"), sideEffect("fourth"));
console.log(typeof socket);
`);
  const calls = collectNodes(
    module.functions,
    (node) => node["kind"] === "libCall" && (node as { fn?: unknown }).fn === "websocket.new",
  );
  expect(calls).toHaveLength(1);
  const seq = collectNodes(
    module.functions,
    (node) => node["kind"] === "seqExpr" && node["result"] === calls[0],
  );
  expect(seq).toHaveLength(1);
  const stmts = seq[0]!["stmts"] as { kind: string; expr?: unknown }[];
  expect(stmts.map((stmt) => stmt.kind)).toEqual(["varDecl", "varDecl", "exprStmt", "exprStmt"]);
  const argumentOf = (stmt: { expr?: unknown } | undefined): unknown =>
    collectNodes(stmt?.expr, (node) => node["kind"] === "strLit")[0]?.["value"];
  expect(argumentOf(stmts[2])).toBe("third");
  expect(argumentOf(stmts[3])).toBe("fourth");
});

// Only url and protocols reach the runtime, so the surplus arguments are
// lowered for their effects alone. A surplus value that cannot become a
// checked-dynamic value (EventEmitter, a class) must still evaluate; coercing
// it to DYN refused the whole call with SC1090.
test("a surplus argument that cannot be boxed still evaluates for its effect", async () => {
  const module = await compileIr(`
import { EventEmitter } from "node:events";
// @ts-expect-error the constructor takes two arguments
new WebSocket("invalid", [], (console.log("third"), EventEmitter));
`);
  const calls = collectNodes(
    module.functions,
    (node) => node["kind"] === "libCall" && (node as { fn?: unknown }).fn === "websocket.new",
  );
  expect(calls).toHaveLength(1);
  // The constructor receives only the two values it reads.
  expect((calls[0]!["args"] as unknown[]).length).toBe(2);
  const logs = collectNodes(
    module.functions,
    (node) => node["kind"] === "intrinsic" && node["name"] === "console.log",
  );
  expect(logs).toHaveLength(1);
});

// A surplus argument's value is discarded, so it lowers as a statement: a
// conditional whose arms are both void calls selects and runs one branch
// instead of needing a value-shaped void ternary.
test("a surplus conditional with void arms evaluates its selected branch", async () => {
  const module = await compileIr(`
function emitA(): void {
  console.log("a");
}
function emitB(): void {
  console.log("b");
}
const flag = process.argv.length > 2;
// @ts-expect-error the constructor takes two arguments
new WebSocket("invalid", [], flag ? emitA() : emitB());
`);
  const calls = collectNodes(
    module.functions,
    (node) => node["kind"] === "libCall" && (node as { fn?: unknown }).fn === "websocket.new",
  );
  expect(calls).toHaveLength(1);
  expect((calls[0]!["args"] as unknown[]).length).toBe(2);
  const seq = collectNodes(
    module.functions,
    (node) => node["kind"] === "seqExpr" && node["result"] === calls[0],
  );
  expect(seq).toHaveLength(1);
  const stmts = seq[0]!["stmts"] as Record<string, unknown>[];
  expect(stmts).toHaveLength(3);
  expect(stmts[2]?.["kind"]).not.toBe("exprStmt");
});

test("a spread constructor argument names the spread", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-websocket-spread-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(
      entry,
      `const args: [string] = ["ws://127.0.0.1:1"];\nnew WebSocket(...args);\n`,
    );
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const message = result.diagnostics.map((d) => d.message).join("\n");
    expect(message).toContain("spread arguments");
    expect(message).not.toContain("with 1 arguments");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
