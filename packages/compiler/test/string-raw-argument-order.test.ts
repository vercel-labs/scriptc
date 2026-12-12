import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

type IrNode = Record<string, unknown> & { kind?: string };

/** Compiles `source` to its serialized IR and parses it. */
async function compileIr(source: string): Promise<IrNode> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-string-raw-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return JSON.parse(await readFile(outPath, "utf8")) as IrNode;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every object node in the IR tree that `predicate` accepts. */
function nodes(root: unknown, predicate: (node: IrNode) => boolean): IrNode[] {
  const found: IrNode[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as IrNode;
    if (predicate(node)) found.push(node);
    for (const child of Object.values(node)) visit(child);
  };
  visit(root);
  return found;
}

const stringRawCalls = (ir: IrNode): IrNode[] =>
  nodes(ir, (node) => node.kind === "libCall" && node["fn"] === "string.raw");

test("String.raw evaluates its arguments before reading template.raw", async () => {
  const ir = await compileIr(`const template = { raw: ["a", "b"] };
const retag = (next: string[]): number => { template.raw = next; return 1; };
console.log(String.raw(template, retag(["X", "Y"])));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const [raw, subs] = call["args"] as IrNode[];
  expect(raw!["kind"]).toBe("recordGet");
  const rawObj = raw!["obj"] as IrNode;
  expect(rawObj["kind"]).toBe("varRef");

  // The template and the substitution are held in source order, and `raw`
  // reads the held template local, so its read follows both evaluations.
  const holders = nodes(
    ir,
    (node) => node.kind === "seqExpr" && (node["result"] as IrNode | undefined) === call,
  );
  expect(holders).toHaveLength(1);
  const stmts = holders[0]!["stmts"] as IrNode[];
  expect(stmts.map((stmt) => stmt["kind"])).toEqual(["varDecl", "varDecl"]);
  expect(stmts[0]!["localId"]).toBe(rawObj["localId"]);
  expect((stmts[1]!["init"] as IrNode)["kind"]).toBe("callValue");
  expect((subs!["elems"] as IrNode[])[0]!["kind"]).toBe("toString");
});

test("String.raw stringifies bigint substitutions", async () => {
  const ir = await compileIr(`const big = 9007199254740993n;
console.log(String.raw({ raw: ["n=", ""] }, big));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const [, subs] = calls[0]!["args"] as IrNode[];
  const elems = subs!["elems"] as IrNode[];
  expect(elems).toHaveLength(1);
  expect(elems[0]!["kind"]).toBe("libCall");
  expect(elems[0]!["fn"]).toBe("bigint.toString");
});

test("String.raw stringifies a record substitution through the ToString path", async () => {
  const ir = await compileIr(`const plain = { a: 1 };
console.log(String.raw({ raw: ["<", ">"] }, plain));
const counts: Record<string, number> = { a: 1 };
console.log(String.raw({ raw: ["{", "}"] }, counts));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(2);
  // A plain data record answers Object.prototype.toString's constant.
  const [, plainSubs] = calls[0]!["args"] as IrNode[];
  const plainElems = plainSubs!["elems"] as IrNode[];
  expect(plainElems[0]!["kind"]).toBe("toString");
  // An index-signature record may have a null prototype (Object.groupBy
  // answers one), so its conversion is the interned helper that throws
  // ToPrimitive's TypeError for one and answers the constant otherwise.
  const [, countsSubs] = calls[1]!["args"] as IrNode[];
  const countsElems = countsSubs!["elems"] as IrNode[];
  expect(countsElems[0]!["kind"]).toBe("call");
  const helper = ir["functions"] as IrNode[];
  const guard = helper.find((fn) => String(fn["name"]).startsWith("%rec.tostr"));
  expect(guard).toBeDefined();
  expect(JSON.stringify(guard)).toContain("Cannot convert object to primitive value");
});

test("String.raw holds a side-effecting undefined substitution in source order", async () => {
  const ir = await compileIr(`const template = { raw: ["a", "b"] };
console.log(String.raw(template, (template.raw = ["X", "Y"], undefined)));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const [raw, subs] = call["args"] as IrNode[];
  const holders = nodes(
    ir,
    (node) => node.kind === "seqExpr" && (node["result"] as IrNode | undefined) === call,
  );
  expect(holders).toHaveLength(1);
  const stmts = holders[0]!["stmts"] as IrNode[];
  // The template and the substitution are held before the raw read, and the
  // substitution's assignment stays inside the held initializer.
  expect(stmts.map((stmt) => stmt["kind"])).toEqual(["varDecl", "varDecl"]);
  expect(stmts[0]!["localId"]).toBe((raw!["obj"] as IrNode)["localId"]);
  const init = stmts[1]!["init"] as IrNode;
  expect(init["kind"]).toBe("seqExpr");
  expect((init["result"] as IrNode)["value"]).toBe("undefined");
  const elem = (subs!["elems"] as IrNode[])[0]!;
  expect(elem["kind"]).toBe("varRef");
  expect(elem["localId"]).toBe(stmts[1]!["localId"]);
});
