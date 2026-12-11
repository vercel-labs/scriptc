import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../../index.js";
import type { IrExpr } from "../../../ir/ir.js";

async function compileIr(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-timers-ir-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok) {
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    }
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

function assertDynRefOptionalDefault(expr: IrExpr): void {
  const ternary = expr.kind === "seqExpr" ? expr.result : expr;
  expect(ternary.kind).toBe("ternary");
  if (ternary.kind !== "ternary") return;
  expect(ternary.cond).toMatchObject({
    kind: "dynTest",
    test: "undefined",
    type: { kind: "bool" },
  });
  expect(ternary.then).toMatchObject({ kind: "boolLit", value: true });
  expect(ternary.else_).toMatchObject({ kind: "dynCheck", type: { kind: "bool" } });
}

test("dynamic shorthand { ref } tests undefined before dynCheck", async () => {
  const mod =
    await compileIr(`import { setTimeout as sleep, setImmediate, scheduler } from "node:timers/promises";
function getRef(): any { return undefined; }
export async function run(): Promise<void> {
  const ref = getRef();
  await sleep(1, "tick", { ref });
  await setImmediate("tick", { ref });
  await scheduler.wait(1, { ref });
}
void run();
`);
  const calls = collectNodes(
    mod.functions,
    (n) =>
      n.kind === "libCall" &&
      (n.fn === "tp.setTimeoutValue" ||
        n.fn === "tp.setImmediateValue" ||
        n.fn === "tp.schedulerWaitValue"),
  );
  expect(calls).toHaveLength(3);
  for (const call of calls) {
    const args = call.args as IrExpr[];
    const refArg = args[args.length - 1]!;
    assertDynRefOptionalDefault(refArg);
  }
});

test("dynamic { ref: call() } evaluates once and { signal, ref } preserves order", async () => {
  const mod = await compileIr(`import { setTimeout as sleep } from "node:timers/promises";
function getRef(): any { return undefined; }
const ac = new AbortController();
export async function run(): Promise<void> {
  await sleep(1, "a", { ref: getRef() });
  await sleep(1, "b", { signal: ac.signal, ref: getRef() });
}
void run();
`);
  const getRefCalls = collectNodes(
    mod.functions,
    (n) => n.kind === "call" && typeof n.callee === "string" && n.callee.includes("getRef"),
  );
  // One call per sleep() site — never re-evaluated for dynTest + dynCheck.
  expect(getRefCalls).toHaveLength(2);

  const timeoutCalls = collectNodes(
    mod.functions,
    (n) => n.kind === "libCall" && n.fn === "tp.setTimeoutValue",
  );
  expect(timeoutCalls).toHaveLength(1);
  assertDynRefOptionalDefault((timeoutCalls[0]!.args as IrExpr[])[2]!);

  const signalCalls = collectNodes(
    mod.functions,
    (n) => n.kind === "libCall" && n.fn === "tp.setTimeoutSignal",
  );
  expect(signalCalls).toHaveLength(1);
  // When signal precedes ref, timersPromisesArgs stages opts.ref into a varRef.
  const stagedSeqs = collectNodes(
    mod.functions,
    (n) =>
      n.kind === "seqExpr" &&
      (n.result as IrExpr).kind === "libCall" &&
      (n.result as { fn?: string }).fn === "tp.setTimeoutSignal",
  );
  expect(stagedSeqs).toHaveLength(1);
  const stmts = stagedSeqs[0]!.stmts as { kind: string; init?: IrExpr }[];
  const refStage = stmts[stmts.length - 1]!;
  expect(refStage.kind).toBe("varDecl");
  assertDynRefOptionalDefault(refStage.init!);
});
