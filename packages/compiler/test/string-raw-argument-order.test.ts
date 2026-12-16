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

/** The one seqExpr holding the statements a String.raw call needs, and its
 * statements. */
function holder(ir: IrNode, call: IrNode): IrNode[] {
  const holders = nodes(
    ir,
    (node) => node.kind === "seqExpr" && (node["result"] as IrNode | undefined) === call,
  );
  expect(holders).toHaveLength(1);
  return holders[0]!["stmts"] as IrNode[];
}

/** The conversion a substitution's array element holds: a statically known
 * template spells it in the element, a template read at run time holds it in a
 * `%stringRawSub` local behind the reachability guard. */
function conversionOf(ir: IrNode, elem: IrNode): IrNode {
  if (!String(elem["localId"]).startsWith("%stringRawSub")) return elem;
  const decl = nodes(ir, (node) => node.kind === "varDecl" && node["localId"] === elem["localId"]);
  expect(decl).toHaveLength(1);
  return decl[0]!["init"] as IrNode;
}

test("String.raw evaluates its arguments before reading template.raw", async () => {
  const ir = await compileIr(`const template = { raw: ["a", "b"] };
const retag = (next: string[]): number => { template.raw = next; return 1; };
console.log(String.raw(template, retag(["X", "Y"])));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const [segments, subs] = call["args"] as IrNode[];
  // The template is held in a local, and the segments the runtime reads are
  // the snapshot this lowering built, not the template's live array.
  expect(segments!["kind"]).toBe("varRef");
  expect(String(segments!["localId"])).toContain("%stringRawSegs");
  expect(subs!["kind"]).toBe("arrayLit");

  // The template and the substitution are held in source order, and
  // `template.raw` is read once, after both evaluations, into the local whose
  // length and elements every later segment read uses.
  const stmts = holder(ir, call);
  expect(stmts.map((stmt) => stmt["kind"])).toEqual([
    "varDecl",
    "varDecl",
    "varDecl",
    "varDecl",
    "varDecl",
    "if",
    "varDecl",
    "varDecl",
    "exprStmt",
    "exprStmt",
    "if",
    "exprStmt",
  ]);
  const templateHold = stmts[0]!;
  expect((templateHold["init"] as IrNode)["localId"]).toBe("%g.e.template");
  expect(stmts[1]!["localId"]).toBe("%stringRawArg.1");
  expect((stmts[1]!["init"] as IrNode)["kind"]).toBe("callValue");
  // The one Get of `template.raw`, held in `%stringRawLiterals`.
  const literalsHold = stmts[2]!;
  expect(String(literalsHold["localId"])).toContain("%stringRawLiterals");
  const literalsGet = literalsHold["init"] as IrNode;
  expect(literalsGet["kind"]).toBe("recordGet");
  expect((literalsGet["obj"] as IrNode)["localId"]).toBe(templateHold["localId"]);
  const count = stmts[3]!["init"] as IrNode;
  expect(count["kind"]).toBe("arrIntrinsic");
  expect(count["method"]).toBe("length");
  const counted = count["receiver"] as IrNode;
  expect(counted["kind"]).toBe("varRef");
  expect(counted["localId"]).toBe(literalsHold["localId"]);
});

test("String.raw reads the segments and the count off the array it captured once", async () => {
  // A conversion that REPLACES template.raw must not change the segments the
  // loop reads after it, and one that APPENDS segments past the held count
  // must not extend the snapshot: Node keeps the first array and its length.
  const ir = await compileIr(`const template = { raw: ["a", "b", "c"] };
const swap = { name: "swap", toString(): string { template.raw = ["X", "Y", "Z", "W"]; return "!"; } };
const grow = { name: "grow", toString(): string { template.raw.push("S"); return "?"; } };
const swapped: { name: string } = swap;
const grown: { name: string } = grow;
console.log(String.raw(template, swapped, grown));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const stmts = holder(ir, call);

  // Exactly one read of `template.raw` in the lowering, in the capture (the
  // program's own `template.raw.push` in the hook reads it too, and is not
  // part of this holder).
  const rawReads = stmts.flatMap((stmt, index) =>
    nodes(stmt, (node) => node.kind === "recordGet" && node["field"] === "raw").map(() => index),
  );
  const literalsIndex = stmts.findIndex((stmt) =>
    String(stmt["localId"] ?? "").includes("%stringRawLiterals"),
  );
  expect(literalsIndex).toBeGreaterThan(-1);
  expect(rawReads).toEqual([literalsIndex]);
  const literalsId = String(stmts[literalsIndex]!["localId"]);

  // Every segment read, and the held count, take that local.
  const segmentReads = nodes(ir, (node) => node.kind === "arrayGet");
  expect(segmentReads.length).toBeGreaterThan(0);
  for (const read of segmentReads) {
    expect((read["arr"] as IrNode)["localId"]).toBe(literalsId);
  }
  const counted = nodes(ir, (node) => node.kind === "arrIntrinsic" && node["method"] === "length");
  expect(counted).toHaveLength(1);
  expect((counted[0]!["receiver"] as IrNode)["localId"]).toBe(literalsId);

  // The tail snapshot spreads the captured array and drops both the head the
  // loop already read and any segment past the held count.
  const splices = stmts.filter(
    (stmt) => stmt["kind"] === "exprStmt" && (stmt["expr"] as IrNode)["method"] === "splice",
  );
  expect(splices).toHaveLength(1);
  const spread = stmts.find(
    (stmt) => stmt["kind"] === "exprStmt" && (stmt["expr"] as IrNode)["method"] === "pushSpread",
  );
  expect(((spread!["expr"] as IrNode)["args"] as IrNode[])[0]!["localId"]).toBe(literalsId);
  const bound = stmts.find(
    (stmt) =>
      stmt["kind"] === "if" &&
      ((stmt["then"] as IrNode[])[0]!["expr"] as IrNode)?.["method"] === "splice",
  );
  expect(bound).toBeDefined();
  const boundCond = bound!["cond"] as IrNode;
  expect(boundCond["op"]).toBe(">");
  expect(boundCond["left"]?.["localId"]).toContain("%stringRawSegments");
  expect((boundCond["right"] as IrNode)["value"]).toBe(2);
  const truncate = ((bound!["then"] as IrNode[])[0]!["expr"] as IrNode)["args"] as IrNode[];
  expect(truncate).toHaveLength(1);
  expect((truncate[0]! as IrNode)["op"]).toBe("-");
});

test("String.raw reads a segment before converting the substitution after it", async () => {
  // Node's loop is `Get(raw, i)`, then `ToString(substitutions[i])`, so a
  // source toString hook that rewrites raw[0] is not observed by raw[0] — and
  // the substitution only converts at all where a segment follows it.
  const ir = await compileIr(`const template = { raw: ["a", "b", "c"] };
const source = { name: "hooked", toString(): string { template.raw[0] = "Z"; return "!"; } };
const hooked: { name: string } = source;
console.log(String.raw(template, hooked));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const [, subs] = call["args"] as IrNode[];
  const stmts = holder(ir, call);

  // Segment 0 is read into the snapshot before the conversion local exists.
  const read = stmts.find(
    (stmt) => stmt["kind"] === "if" && String((stmt["cond"] as IrNode)["right"]?.["value"]) === "0",
  );
  expect(read).toBeDefined();
  const pushInto = ((read!["then"] as IrNode[])[0]!["expr"] as IrNode)["receiver"] as IrNode;
  expect(String(pushInto["localId"])).toBe("%stringRawSegs.0");
  const readSegment = ((read!["then"] as IrNode[])[0]!["expr"] as IrNode)["args"] as IrNode[];
  expect(readSegment[0]!["kind"]).toBe("arrayGet");
  expect((readSegment[0]!["index"] as IrNode)["value"]).toBe(0);

  const conv = (subs!["elems"] as IrNode[])[0]!;
  expect(conv["kind"]).toBe("varRef");
  expect(String(conv["localId"])).toContain("%stringRawSub");
  const conversion = conversionOf(ir, conv);
  expect(conversion["kind"]).toBe("ternary");
  const cond = conversion["cond"] as IrNode;
  expect(cond["kind"]).toBe("bin");
  expect(cond["op"]).toBe(">");
  // A segment must follow the substitution: `raw.length > 1`.
  expect((cond["right"] as IrNode)["value"]).toBe(1);
  expect(cond["left"]?.["localId"]).toBe("%stringRawSegments.0");
  // The conversion is the record ToString a linked copy of a kept source
  // answers.
  expect((conversion["then"] as IrNode)["kind"]).toBe("call");
  const conversionAt = stmts.indexOf(stmts.find((stmt) => stmt["localId"] === conv["localId"])!);
  expect(stmts.indexOf(read!)).toBeLessThan(conversionAt);

  // The segments after the last conversion come from one snapshot of `raw`,
  // minus the head this lowering already read.
  const splice = stmts.find(
    (stmt) => stmt["kind"] === "exprStmt" && (stmt["expr"] as IrNode)["method"] === "splice",
  );
  expect(splice).toBeDefined();
  const spliceArgs = (splice!["expr"] as IrNode)["args"] as IrNode[];
  expect(spliceArgs.map((arg) => arg["value"])).toEqual([0, 1]);
});

test("String.raw leaves a substitution its segment loop cannot reach unconverted", async () => {
  // Node returns after the last raw segment without converting the argument
  // that would follow it, so the null-prototype Object.groupBy record (whose
  // ToString throws) never converts and the call answers the segment.
  const ir = await compileIr(`const grouped = Object.groupBy([1], (): string => "k");
console.log(String.raw({ raw: ["x"] }, grouped));
`);
  const calls = stringRawCalls(ir);
  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  const [, subs] = call["args"] as IrNode[];
  expect(subs!["elems"] as IrNode[]).toHaveLength(0);

  // The argument still evaluates: it is held in source order before the read.
  const stmts = holder(ir, call);
  expect(stmts.map((stmt) => stmt["kind"])).toEqual(["varDecl", "varDecl"]);
  expect(stmts[1]!["localId"]).toBe("%stringRawArg.1");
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
  const then = conversionOf(ir, elems[0]!);
  expect(then["kind"]).toBe("libCall");
  expect(then["fn"]).toBe("bigint.toString");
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
  const plainElem = (plainSubs!["elems"] as IrNode[])[0]!;
  expect(conversionOf(ir, plainElem)["kind"]).toBe("toString");
  // An index-signature record may have a null prototype (Object.groupBy
  // answers one), so its conversion is the interned helper that throws
  // ToPrimitive's TypeError for one and answers the constant otherwise.
  const [, countsSubs] = calls[1]!["args"] as IrNode[];
  const countsElem = (countsSubs!["elems"] as IrNode[])[0]!;
  expect(conversionOf(ir, countsElem)["kind"]).toBe("call");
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
  const [, subs] = call["args"] as IrNode[];
  const stmts = holder(ir, call);
  // The template and the substitution are held before the raw read, and the
  // substitution's assignment stays inside the held initializer.
  expect(stmts[0]!["kind"]).toBe("varDecl");
  expect(stmts[0]!["localId"]).toBe("%stringRawArg.0");
  expect(stmts[1]!["localId"]).toBe("%stringRawArg.1");
  const init = stmts[1]!["init"] as IrNode;
  expect(init["kind"]).toBe("seqExpr");
  expect((init["result"] as IrNode)["value"]).toBe("undefined");
  // The held text is what the loop converts, behind its reachability guard.
  const elem = (subs!["elems"] as IrNode[])[0]!;
  const then = conversionOf(ir, elem)["then"] as IrNode;
  expect(then["kind"]).toBe("varRef");
  expect(then["localId"]).toBe("%stringRawArg.1");
});
