import { expect, test } from "vitest";
import { DYN, type IrExpr, type IrLocal, type IrStmt, type IrType } from "../../ir/ir.js";
import * as ts from "../ts7/adapter.js";
import { parseSourceFile } from "../ts7/source-parser-node.js";
import { lowerCheckedDelegation } from "./generator-delegation.js";
import type { Lowerer } from "./lowerer.js";

// A checked `yield*` reads the delegated step's `done` once, as the spec's
// delegation loop does (IteratorComplete, then the loop decides): a step the
// delegate answered with `{done: false}` — including the answer to a return()
// call — is never asked for `done` a second time, so a getter on it runs once
// per step instead of twice.

const SOURCE = `
function* outer(source: any): Generator<number, unknown, unknown> {
  return yield* source;
}
`;

/** `yield*` over an `any` source: the checked delegation, not the compiled
 * generator or built-in iterator lowering. */
function delegateLowering(): IrExpr {
  const file = parseSourceFile("delegate.ts", SOURCE, "ts");
  let yieldExpr: ts.YieldExpression | undefined;
  ts.walkPreorder(file, (node) => {
    if (ts.isYieldExpression(node) && node.asteriskToken !== undefined) {
      yieldExpr = node;
      return "stop";
    }
    return undefined;
  });
  if (yieldExpr === undefined) throw new Error("the fixture has no yield* expression");
  return lowerCheckedDelegation(stubLowerer(), yieldExpr, {
    kind: "varRef",
    localId: "%source",
    type: DYN,
    loc: { file: "delegate.ts", start: 0, end: 0 },
  });
}

/** The lowering's own dependencies, answered directly: every hidden slot the
 * delegation declares is recorded, and conversions stay the identity. */
function stubLowerer(): Lowerer {
  const locals: IrLocal[] = [];
  const lowerer = {
    ctx: {
      generator: { nextT: DYN, yieldT: DYN },
      returnType: DYN as IrType,
      isAsync: false,
    },
    shapes: new Map(),
    unions: new Map(),
    unsupported: (code: string, _node: ts.Node, message?: string): never => {
      throw new Error(`${code}: ${message ?? ""}`);
    },
    declareHiddenLocal(name: string, type: IrType): IrLocal {
      const local: IrLocal = {
        id: `${name}.${locals.length}`,
        name,
        type,
        mutable: false,
      } as IrLocal;
      locals.push(local);
      return local;
    },
    coerceInto: (_blame: ts.Node, value: IrExpr): IrExpr => value,
    coerceToExpected: (value: IrExpr): IrExpr => value,
    typeOf: (): IrType => DYN,
    mapTypeOf: (): null => null,
  };
  return lowerer as unknown as Lowerer;
}

type Wire = { kind?: string; [key: string]: unknown };

interface Visit {
  node: Wire;
  /** The statement list holding the node, and the node's index in it. */
  siblings?: readonly Wire[] | undefined;
  index?: number | undefined;
}

/** Every object in the tree, with the statement list each one sits in. */
function visits(
  node: unknown,
  siblings?: readonly Wire[],
  index?: number,
  out: Visit[] = [],
): Visit[] {
  if (Array.isArray(node)) {
    node.forEach((child, at) => visits(child, node as Wire[], at, out));
    return out;
  }
  if (node === null || typeof node !== "object") return out;
  const wire = node as Wire;
  out.push({ node: wire, siblings, index });
  for (const value of Object.values(wire)) visits(value, siblings, index, out);
  return out;
}

const isDoneRead = (wire: Wire): boolean =>
  wire.kind === "dynKeyGet" &&
  (wire.key as { value?: string } | undefined)?.value === "done" &&
  (wire.value as Wire | undefined)?.kind === "varRef" &&
  ((wire.value as Wire).localId as string).startsWith("%delegateStep");

const isStepStore = (wire: Wire): boolean =>
  (wire.kind === "assign" || wire.kind === "varDecl") &&
  typeof wire.localId === "string" &&
  wire.localId.startsWith("%delegateStep");

const isDoneStore = (wire: Wire): boolean =>
  wire.kind === "assign" &&
  typeof wire.localId === "string" &&
  wire.localId.startsWith("%delegateDone");

const doneReadCount = (node: unknown): number =>
  visits(node).filter((v) => isDoneRead(v.node)).length;

test("every step reads done once, in the statement right after the call that produced it", () => {
  const lowered = delegateLowering();
  expect(lowered.kind).toBe("seqExpr");
  const stmts = (lowered as unknown as { stmts: IrStmt[] }).stmts;
  const all = visits(stmts);
  const stores = all.filter((visit) => isStepStore(visit.node));
  // The first next(), then one step per protocol call: next, return, throw.
  expect(stores).toHaveLength(4);
  for (const store of stores) {
    const next = store.siblings?.[store.index! + 1] as Wire | undefined;
    expect(next).toBeDefined();
    expect(isDoneStore(next!)).toBe(true);
    expect(doneReadCount(next!.value)).toBe(1);
  }
  // Nothing else reads it: no statement re-reads a step that is already decided.
  expect(doneReadCount(stmts)).toBe(stores.length);
});

test("the loop and the return-completion test decide on the cached flag, not the step", () => {
  const lowered = delegateLowering();
  const stmts = (lowered as unknown as { stmts: IrStmt[] }).stmts;
  const loop = stmts.find((stmt) => stmt.kind === "while") as unknown as {
    cond: Wire;
    body: readonly Wire[];
  };
  expect(loop).toBeDefined();
  expect(loop.cond).toMatchObject({ kind: "unary", op: "!" });
  expect(loop.cond.operand).toMatchObject({ kind: "varRef" });
  expect((loop.cond.operand as Wire).localId as string).toMatch(/^%delegateDone/);
  // The step a return() completed is tested through that same flag, so the
  // `{done: false}` answer is never asked again after the loop's next check.
  const tests = visits(stmts).filter(
    (visit) =>
      (visit.node.cond as Wire | undefined) !== undefined && doneReadCount(visit.node.cond) > 0,
  );
  expect(tests).toHaveLength(0);
  const flag = (loop.cond.operand as Wire).localId as string;
  const flagBranches = visits(stmts).filter((visit) => {
    const cond = visit.node.cond as Wire | undefined;
    return cond !== undefined && cond.kind === "varRef" && cond.localId === flag;
  });
  // The return() branch is the one other decision on the step's completion.
  expect(flagBranches).toHaveLength(1);
  expect(flagBranches[0]!.node.kind).toBe("if");
});

test("the cached flag is the boolean the protocol decided", () => {
  const lowered = delegateLowering();
  const stmts = (lowered as unknown as { stmts: IrStmt[] }).stmts;
  const stores = visits(stmts).filter((visit) => isDoneStore(visit.node));
  expect(stores).toHaveLength(4);
  for (const store of stores)
    expect(store.node.value).toMatchObject({ kind: "dynTest", test: "truthy" });
  // Each store writes one slot, and the two decisions are the only reads of it:
  // the loop tests a value the program already read, not an accessor it would
  // run again.
  const declared = stores[0]!.node.localId as string;
  expect(stores.every((store) => store.node.localId === declared)).toBe(true);
  const flagReads = visits(stmts).filter(
    (visit) =>
      visit.node.kind === "varRef" &&
      visit.node.localId === declared &&
      // The store's own target is not a read.
      !isDoneStore(visit.node),
  );
  expect(flagReads).toHaveLength(2);
});

test("each delegated suspension parks the step object for the resume that answers it", () => {
  const lowered = delegateLowering();
  const stmts = (lowered as unknown as { stmts: IrStmt[] }).stmts;
  const loop = stmts.find((stmt) => stmt.kind === "while") as unknown as {
    body: readonly Wire[];
  };
  expect(loop).toBeDefined();
  // `yield*` answers with the delegate's OWN IteratorResult object (15.5.5),
  // so every suspension parks that step before yielding its value; the
  // untyped consumer resumes with the object rather than a rebuilt record.
  const park = loop.body[0] as Wire;
  expect(park.kind).toBe("exprStmt");
  expect(park.expr).toMatchObject({
    kind: "libCall",
    fn: "gen.parkDelegateResult",
    type: { kind: "void" },
  });
  const parked = (park.expr as Wire).args as Wire[];
  expect(parked).toHaveLength(1);
  expect(parked[0]).toMatchObject({ kind: "varRef" });
  expect((parked[0]!.localId as string).startsWith("%delegateStep")).toBe(true);
  // The yield that follows still carries the step's value, which is what a
  // typed consumer's record is built from.
  const yielded = loop.body[1] as Wire;
  expect(yielded.kind).toBe("varDecl");
  expect((yielded.init as Wire).kind).toBe("yieldExpr");
  const value = (yielded.init as Wire).value as Wire;
  expect(value.kind).toBe("dynKeyGet");
  expect((value.key as { value?: string }).value).toBe("value");
});
