/* An undefined- or null-valued argument prints its own name, and Node still
 * evaluates the expression that produced it: `util.inspect((f(), undefined))`
 * calls `f` before printing "undefined". Each rendering that bakes that text —
 * util.inspect, util.format's %s and %j — keeps the evaluation in front of the
 * constant and folds only a read with no effects (a literal, or a plain
 * variable), the rule the %d/%i/%f conversions follow. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrExpr, IrModule } from "../../ir/ir.js";
import { takeCustomInspectSubclassVisits } from "./lower-inspect.js";

/** The IR of a one-file program's module. */
async function lower(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-inspect-unit-"));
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

/** The value `console.log` receives: the sole console.log call's argument. */
function logArg(module: IrModule): IrExpr {
  const found: IrExpr[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as { kind?: unknown; name?: unknown; args?: IrExpr[] };
    if (record.kind === "intrinsic" && record.name === "console.log") found.push(record.args![0]!);
    for (const value of Object.values(record)) visit(value);
  };
  visit(module.functions);
  expect(found, "one console.log argument").toHaveLength(1);
  return found[0]!;
}

const program = (body: string): string =>
  `import { format, inspect } from "node:util";
let hits = 0;
function noteUndefined(): undefined {
  hits += 1;
  return undefined;
}
function noteNull(): null {
  hits += 1;
  return null;
}
${body}
`;

test("util.inspect keeps an undefined-valued argument's effects", async () => {
  const arg = logArg(await lower(program("console.log(inspect((noteUndefined(), undefined)));")));
  expect(arg.kind).toBe("seqExpr");
  if (arg.kind !== "seqExpr") return;
  expect(arg.result).toMatchObject({ kind: "strLit", value: "undefined" });
  expect(arg.stmts).toHaveLength(1);
  expect(arg.stmts[0]!.kind).toBe("exprStmt");
  if (arg.stmts[0]!.kind !== "exprStmt") return;
  expect(arg.stmts[0]!.expr).toMatchObject({ kind: "call", callee: "noteUndefined" });
});

test("util.format %s keeps an undefined-valued argument's effects", async () => {
  const arg = logArg(
    await lower(program('console.log(format("%s", (noteUndefined(), undefined)));')),
  );
  expect(arg.kind).toBe("seqExpr");
  if (arg.kind !== "seqExpr") return;
  expect(arg.result).toMatchObject({ kind: "strLit", value: "undefined" });
  expect(JSON.stringify(arg.stmts)).toContain('"callee":"noteUndefined"');
});

test("util.format %j keeps an undefined-valued argument's effects", async () => {
  const arg = logArg(
    await lower(program('console.log(format("%j", (noteUndefined(), undefined)));')),
  );
  expect(arg.kind).toBe("seqExpr");
  if (arg.kind !== "seqExpr") return;
  expect(arg.result).toMatchObject({ kind: "strLit", value: "undefined" });
  expect(JSON.stringify(arg.stmts)).toContain('"callee":"noteUndefined"');
});

test("a null-valued argument still evaluates, printing its own name", async () => {
  const inspected = logArg(await lower(program("console.log(inspect((noteNull(), null)));")));
  expect(inspected.kind).toBe("seqExpr");
  if (inspected.kind !== "seqExpr") return;
  expect(inspected.result).toMatchObject({ kind: "strLit", value: "null" });
  expect(JSON.stringify(inspected.stmts)).toContain('"callee":"noteNull"');

  const formatted = logArg(await lower(program('console.log(format("%s", (noteNull(), null)));')));
  expect(formatted.kind).toBe("seqExpr");
  if (formatted.kind !== "seqExpr") return;
  expect(formatted.result).toMatchObject({ kind: "strLit", value: "null" });
  expect(JSON.stringify(formatted.stmts)).toContain('"callee":"noteNull"');
});

test("a unit-typed read with no effects folds to the constant text", async () => {
  for (const body of [
    "console.log(inspect(undefined));",
    "console.log(inspect(null));",
    'console.log(format("%s", null));',
    'console.log(format("%j", undefined));',
  ]) {
    const arg = logArg(await lower(program(body)));
    expect(arg, body).toMatchObject({ kind: "strLit" });
  }
});

test("a deep hierarchy is walked once, not once per rendered value", async () => {
  // Twenty classes in a chain, each rendered through util.inspect: the
  // subclass walk behind the custom-inspect demand answers each class once,
  // rather than re-walking the tree below every value it is asked about.
  const depth = 20;
  const classes = Array.from({ length: depth }, (_, index) => {
    const parent = index === 0 ? "" : ` extends C${String(index - 1)}`;
    return `class C${String(index)}${parent} {}
`;
  }).join("");
  const renders = Array.from(
    { length: depth },
    (_, index) => `console.log(inspect(new C${String(index)}()));\n`,
  ).join("");
  takeCustomInspectSubclassVisits();
  await lower(`import { inspect } from "node:util";\n${classes}${renders}`);
  expect(takeCustomInspectSubclassVisits()).toBeLessThanOrEqual(2 * depth);
});
