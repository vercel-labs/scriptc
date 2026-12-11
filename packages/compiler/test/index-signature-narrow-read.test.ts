import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

interface Expr {
  kind: string;
  callee?: string;
  args?: Expr[];
  type: { kind: string };
  value?: Expr;
  localId?: string;
  stmts?: Expr[];
  result?: Expr;
}

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("an index-signature member narrowed by Array.isArray feeds a method call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-index-narrow-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  const outPath = join(dir, "main.ir.json");
  writeFileSync(
    entry,
    `type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
function ports(sandbox: { [key: string]: Json }): number[] | undefined {
  return Array.isArray(sandbox.ports)
    ? sandbox.ports.filter((port): port is number => typeof port === "number")
    : undefined;
}
console.log(ports({ ports: [1, "x", 3] }));
`,
  );
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const ir = JSON.parse(readFileSync(outPath, "utf8")) as { functions: { body: Expr[] }[] };
  const calls: Expr[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const expr = value as Expr;
    if (expr.kind === "call" && expr.callee?.startsWith("%arr.loop")) calls.push(expr);
    for (const child of Object.values(expr)) walk(child);
  };
  walk(ir.functions);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.args?.[0]?.type.kind).toBe("array");
});

test("a stale computed-key length read evaluates its receiver once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-index-narrow-"));
  directories.push(dir);
  const entry = join(dir, "main.ts");
  const outPath = join(dir, "main.ir.json");
  writeFileSync(
    entry,
    `type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
function mutate(sandbox: { [key: string]: Json }): void {
  sandbox.ports = 5;
}
const key = "ports" as const;
function check(mut: boolean, sandbox: { [key: string]: Json }): number | undefined {
  if (Array.isArray(sandbox[key])) {
    if (mut) mutate(sandbox);
    return sandbox[key].length;
  }
  return -1;
}
console.log(check(true, { ports: [1] }));
`,
  );
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const ir = JSON.parse(readFileSync(outPath, "utf8")) as { functions: { body: Expr[] }[] };
  const lengths: Expr[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const expr = value as Expr;
    if (expr.kind === "seqExpr" && expr.stmts?.[0]?.localId?.includes("lengthReceiver") === true)
      lengths.push(expr);
    for (const child of Object.values(expr)) walk(child);
  };
  walk(ir.functions);
  expect(lengths).toHaveLength(1);
  const saved = lengths[0]!.stmts![0]!.localId!;
  let resultUsesSaved = false;
  let resultRereads = 0;
  const scan = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) scan(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const expr = value as Expr;
    if (expr.kind === "varRef" && expr.localId === saved) resultUsesSaved = true;
    if (expr.kind === "recordKeyGet") resultRereads++;
    for (const child of Object.values(expr)) scan(child);
  };
  scan(lengths[0]!.result);
  expect(resultUsesSaved).toBe(true);
  expect(resultRereads).toBe(0);
});
