import { expect, test } from "vitest";
import {
  DYN,
  STRING,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type SrcLoc,
} from "../../ir/ir.js";
import { DispatchSites } from "./dispatch-sites.js";
import { GeneratorDynamicDispatch } from "./generator-dynamic-dispatch.js";
import type { Lowerer } from "./lowerer.js";

const loc: SrcLoc = { file: "optional-next-read.mjs", start: 0, end: 1 };

/** `value.next` (plain) or `value?.next` (optional) on a dynamic value. */
const nextRead = (optional: boolean): IrStmt => ({
  kind: "exprStmt",
  expr: {
    kind: "dynKeyGet",
    value: { kind: "varRef", localId: "value", type: DYN, loc },
    key: { kind: "strLit", value: "next", type: STRING, loc },
    type: DYN,
    loc,
    ...(optional ? { optional: true as const } : {}),
  },
  loc,
});

const fn = (name: string, body: IrStmt[]): IrFunction => ({
  name,
  body,
  params: [{ localId: "value", name: "value", type: DYN }],
  locals: [{ id: "value", name: "value", type: DYN, mutable: false }],
  returnType: VOID,
  loc,
});

/** A lowerer with only what the generator dispatch touches: the lifted
 * function list and the shared-helper registry. */
const fakeLowerer = (): Lowerer & { liftedFns: IrFunction[] } =>
  ({
    liftedFns: [] as IrFunction[],
    shareHelper(): void {},
  }) as unknown as Lowerer & { liftedFns: IrFunction[] };

const rewrite = (
  order: readonly boolean[],
): { lifted: IrFunction[]; body: readonly IrStmt[]; getter: (name: string) => IrFunction } => {
  const lowerer = fakeLowerer();
  const dispatch = new GeneratorDynamicDispatch();
  const main = fn("main", order.map(nextRead));
  const sites = new DispatchSites();
  sites.of(main);
  dispatch.process(lowerer, [main], new Set<IrFunction>(), sites);
  return {
    lifted: lowerer.liftedFns,
    body: main.body,
    getter: (name) => lowerer.liftedFns.find((fn) => fn.name === name)!,
  };
};

const callees = (body: readonly IrStmt[]): string[] =>
  body.map((stmt) =>
    stmt.kind === "exprStmt" && stmt.expr.kind === "call" ? stmt.expr.callee : "",
  );

/** The `dynKeyGet` a getter answers with, past the generator-type prefixes. */
const getterRead = (getter: IrFunction): Extract<IrExpr, { kind: "dynKeyGet" }> => {
  for (const stmt of getter.body) {
    if (stmt.kind !== "return" || stmt.value === null) continue;
    if (stmt.value.kind === "dynKeyGet") return stmt.value;
  }
  throw new Error(`${getter.name} has no dyn read`);
};

test("a plain and an optional next read get getters with their own nullish behavior", () => {
  const plainFirst = rewrite([false, true]);
  const plain = plainFirst.getter("%dyn.generator.get.next");
  const optional = plainFirst.getter("%dyn.generator.get.optional.next");
  expect(callees(plainFirst.body)).toEqual([
    "%dyn.generator.get.next",
    "%dyn.generator.get.optional.next",
  ]);
  // The plain read keeps throwing on a nullish receiver; the optional one
  // answers undefined there.
  expect(getterRead(plain).optional).toBeUndefined();
  expect(getterRead(optional).optional).toBe(true);
});

test("the order the reads lower in does not change either getter", () => {
  const optionalFirst = rewrite([true, false]);
  expect(callees(optionalFirst.body)).toEqual([
    "%dyn.generator.get.optional.next",
    "%dyn.generator.get.next",
  ]);
  // Same nullish behavior per read, whichever came first: the plain getter
  // still throws and the optional one still answers undefined.
  expect(getterRead(optionalFirst.getter("%dyn.generator.get.next")).optional).toBeUndefined();
  expect(getterRead(optionalFirst.getter("%dyn.generator.get.optional.next")).optional).toBe(true);
});

test("one method helper serves both getters of a method", () => {
  const rewritten = rewrite([false, true, true]);
  const helpers = rewritten.lifted.filter((fn) => fn.name === "%dyn.generator.method.next");
  expect(helpers).toHaveLength(1);
});
