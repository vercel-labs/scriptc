/* The event argument of IncomingMessage.off/removeListener and
 * ServerResponse.off/removeListener is read from its literal type, but Node
 * still evaluates it before the removal. An effectful selector must be
 * lowered ahead of the removal, with the receiver staged so evaluation keeps
 * source order; a literal selector keeps the plain removal shape. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze, compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrStmt } from "../../ir/ir.js";

/** The IR of a one-file program's module. */
async function lower(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-http-off-"));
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

/** Every statement in the module, in body order, with its function. */
function statements(module: Awaited<ReturnType<typeof lower>>): IrStmt[] {
  const all: IrStmt[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as { kind?: unknown; body?: unknown };
    if (record.kind === "block" || Array.isArray(record.body)) {
      for (const stmt of record.body as IrStmt[]) {
        all.push(stmt);
        visit(stmt);
      }
      if (record.kind === "block") return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "body") continue;
      visit(value);
    }
  };
  visit(module.functions);
  return all;
}

/** The statement holding the sole `fn` libCall of the program. */
function removalStatement(module: Awaited<ReturnType<typeof lower>>, fn: string): IrStmt {
  const found = statements(module).filter((stmt) => JSON.stringify(stmt).includes(`"fn":"${fn}"`));
  expect(found, `one ${fn} call`).toHaveLength(1);
  return found[0]!;
}

const imports = `
import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
`;

test("IncomingMessage.off evaluates an effectful event selector before removal", async () => {
  const module = await lower(`${imports}
function pick(label: string): "data" {
  console.log(label);
  return "data";
}

createServer((req: IncomingMessage) => {
  const listener = (chunk: Buffer): void => {
    console.log(chunk.length);
  };
  req.on("data", listener);
  req.off(pick("req"), listener);
}).listen(0);
`);
  const stmt = removalStatement(module, "http.reqOff");
  expect(stmt.kind).toBe("exprStmt");
  const expr = (stmt as { expr: IrExpr }).expr;
  // The removal is the result of a sequence whose statements stage the
  // receiver and then evaluate the selector, in source order.
  expect(expr.kind).toBe("seqExpr");
  const sequence = expr as Extract<IrExpr, { kind: "seqExpr" }>;
  expect(sequence.stmts.map((s) => s.kind)).toEqual(["varDecl", "exprStmt"]);
  const staged = sequence.stmts[0] as Extract<IrStmt, { kind: "varDecl" }>;
  const selector = (sequence.stmts[1] as Extract<IrStmt, { kind: "exprStmt" }>).expr;
  expect(selector.kind).toBe("call");
  expect((selector as Extract<IrExpr, { kind: "call" }>).callee).toBe("pick");
  const removal = sequence.result as Extract<IrExpr, { kind: "libCall" }>;
  expect(removal.fn).toBe("http.reqOff");
  expect(removal.args[0]).toMatchObject({ kind: "varRef", localId: staged.localId });
});

test("ServerResponse.removeListener evaluates an effectful event selector before removal", async () => {
  const module = await lower(`${imports}
function pick(): "finish" {
  console.log("pick res");
  return "finish";
}

createServer((req: IncomingMessage, res: ServerResponse) => {
  const listener = (): void => {
    console.log("finished");
  };
  res.on("finish", listener);
  res.removeListener(pick(), listener);
}).listen(0);
`);
  const stmt = removalStatement(module, "http.resOff");
  expect(stmt.kind).toBe("exprStmt");
  const expr = (stmt as { expr: IrExpr }).expr;
  expect(expr.kind).toBe("seqExpr");
  const sequence = expr as Extract<IrExpr, { kind: "seqExpr" }>;
  expect(sequence.stmts.map((s) => s.kind)).toEqual(["varDecl", "exprStmt"]);
  const staged = sequence.stmts[0] as Extract<IrStmt, { kind: "varDecl" }>;
  const selector = (sequence.stmts[1] as Extract<IrStmt, { kind: "exprStmt" }>).expr;
  expect(selector.kind).toBe("call");
  expect((selector as Extract<IrExpr, { kind: "call" }>).callee).toBe("pick");
  const removal = sequence.result as Extract<IrExpr, { kind: "libCall" }>;
  expect(removal.fn).toBe("http.resOff");
  expect(removal.args[0]).toMatchObject({ kind: "varRef", localId: staged.localId });
});

test("a literal event selector keeps the plain removal shape", async () => {
  const module = await lower(`${imports}
createServer((req: IncomingMessage, res: ServerResponse) => {
  const listener = (chunk: Buffer): void => {
    console.log(chunk.length);
  };
  req.on("data", listener);
  req.off("data", listener);
  res.removeListener("close", () => console.log("closed"));
}).listen(0);
`);
  expect(JSON.stringify(module)).not.toContain("%offReceiver");
  for (const fn of ["http.reqOff", "http.resOff"]) {
    const stmt = removalStatement(module, fn);
    expect(stmt.kind).toBe("exprStmt");
    expect((stmt as { expr: IrExpr }).expr.kind).toBe("libCall");
  }
});

test("an event selector read in its temporal dead zone stays a checked read", async () => {
  // A binding read cannot be skipped like a literal: Node evaluates it
  // before the removal, and a forward-captured const is still empty, so
  // the read throws the catchable ReferenceError with the listener still
  // registered.
  const module = await lower(`${imports}
function removeEarly(req: IncomingMessage, listener: (chunk: Buffer) => void): void {
  const remove = (): void => {
    req.off(event, listener);
  };
  try {
    remove();
    console.log("unreachable");
  } catch (err) {
    console.log((err as Error).message);
  }
  const event = "data";
  console.log(event);
}

createServer((req: IncomingMessage) => {
  removeEarly(req, (chunk: Buffer) => console.log(chunk.length));
}).listen(0);
`);
  const stmt = removalStatement(module, "http.reqOff");
  expect(stmt.kind).toBe("exprStmt");
  const expr = (stmt as { expr: IrExpr }).expr;
  expect(expr.kind).toBe("seqExpr");
  const sequence = expr as Extract<IrExpr, { kind: "seqExpr" }>;
  // The receiver is staged, then the selector is read (which is what
  // throws while the binding is uninitialized).
  expect(sequence.stmts.map((s) => s.kind)).toEqual(["varDecl", "exprStmt"]);
  const selector = (sequence.stmts[1] as Extract<IrStmt, { kind: "exprStmt" }>).expr;
  expect(selector.kind).toBe("varRef");
  const localId = (selector as Extract<IrExpr, { kind: "varRef" }>).localId;
  const locals = module.functions.flatMap((fn) => fn.locals ?? []);
  const binding = locals.find((local) => local.id === localId);
  expect(binding, `the selector's binding ${localId}`).toMatchObject({
    boxed: true,
    tdz: true,
  });
  const removal = sequence.result as Extract<IrExpr, { kind: "libCall" }>;
  expect(removal.fn).toBe("http.reqOff");
  expect(removal.args[0]).toMatchObject({
    kind: "varRef",
    localId: (sequence.stmts[0] as Extract<IrStmt, { kind: "varDecl" }>).localId,
  });
});

test("an off call evaluates receiver, then selector, then listener", async () => {
  const module = await lower(`${imports}
function pickReceiver(req: IncomingMessage): IncomingMessage {
  console.log("receiver");
  return req;
}

function pickEvent(): "data" {
  console.log("selector");
  return "data";
}

function pickListener(): (chunk: Buffer) => void {
  console.log("listener");
  return (chunk: Buffer) => console.log(chunk.length);
}

createServer((req: IncomingMessage) => {
  pickReceiver(req).off(pickEvent(), pickListener());
}).listen(0);
`);
  const stmt = removalStatement(module, "http.reqOff");
  expect(stmt.kind).toBe("exprStmt");
  const expr = (stmt as { expr: IrExpr }).expr;
  expect(expr.kind).toBe("seqExpr");
  const sequence = expr as Extract<IrExpr, { kind: "seqExpr" }>;
  expect(sequence.stmts.map((s) => s.kind)).toEqual(["varDecl", "exprStmt"]);
  const staged = sequence.stmts[0] as Extract<IrStmt, { kind: "varDecl" }>;
  // Node evaluates the receiver first, the selector second, the listener
  // last; the staged receiver keeps that order with the selector ahead of
  // the removal and the listener still an argument of the removal.
  expect(staged.init).toMatchObject({ kind: "call", callee: "pickReceiver" });
  expect((sequence.stmts[1] as Extract<IrStmt, { kind: "exprStmt" }>).expr).toMatchObject({
    kind: "call",
    callee: "pickEvent",
  });
  const removal = sequence.result as Extract<IrExpr, { kind: "libCall" }>;
  expect(removal.fn).toBe("http.reqOff");
  expect(removal.args[0]).toMatchObject({ kind: "varRef", localId: staged.localId });
  expect(removal.args[1]).toMatchObject({ kind: "call", callee: "pickListener" });
});

/** The listen call's deferred refusals in a one-file JavaScript program. */
async function listenFences(call: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-listen-fence-"));
  try {
    const entry = join(dir, "main.mjs");
    await writeFile(
      entry,
      `import { createServer } from "node:http";
const server = createServer();
const options = JSON.parse("{}");
const port = 3000;
${call}
`,
    );
    const { coverage } = analyze(entry, {});
    expect(coverage.diagnostics).toEqual([]);
    return (coverage.runtimeFences ?? []).map((d) => d.code);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* The dynamic listen entry refuses only an options object it cannot model. A
 * first argument that is never an object cannot reach that refusal, so the
 * build does not report it. */
test.each([
  `server.listen(0, "127.0.0.1", () => {});`,
  `server.listen(port, () => {});`,
  `server.listen(port, "127.0.0.1", 16);`,
  `server.listen("/tmp/scriptc.sock");`,
  `server.listen(process.env.PORT || 3000);`,
  `server.listen(() => {});`,
  `server.listen();`,
])("JavaScript %s reports no refusal", async (call) => {
  expect(await listenFences(call)).toEqual([]);
});

test("JavaScript listen with an untyped first argument reports the refusal it can reach", async () => {
  expect(await listenFences(`server.listen(options, () => {});`)).toEqual(["SC2020"]);
});
