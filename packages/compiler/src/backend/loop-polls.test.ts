import { expect, test } from "vitest";
import { BOOL, F64, VOID, type IrExpr, type IrStmt } from "../ir/ir.js";
import { loopTestsEveryIteration } from "./loop-polls.js";

const loc = { file: "loops.ts", start: 0, end: 1 };
const call = (callee: string): IrExpr => ({ kind: "call", callee, args: [], type: F64, loc });
const stmt = (expr: IrExpr): IrStmt => ({ kind: "exprStmt", expr, loc });
const yes: IrExpr = { kind: "boolLit", value: true, type: BOOL, loc };
const tested = (e: IrExpr): boolean => e.kind === "call" && e.callee === "throws";
const whileLoop = (body: IrStmt[], cond: IrExpr = yes, labels?: string[]): IrStmt => ({
  kind: "while",
  cond,
  body,
  loc,
  ...(labels ? { labels } : {}),
});
const answer = (loop: IrStmt): boolean =>
  loopTestsEveryIteration(loop as Parameters<typeof loopTestsEveryIteration>[0], tested);
const ifThen = (body: IrStmt[], cond: IrExpr = yes): IrStmt => ({
  kind: "if",
  cond,
  then: body,
  else_: null,
  loc,
});
const sum = (left: IrExpr, right: IrExpr): IrExpr => ({
  kind: "bin",
  op: "+",
  left,
  right,
  type: F64,
  loc,
});
const block = (body: IrStmt[], labels?: string[]): IrStmt => ({
  kind: "block",
  body,
  loc,
  ...(labels ? { labels } : {}),
});
const breakTo = (label?: string): IrStmt => ({
  kind: "break",
  loc,
  ...(label ? { label } : {}),
});

test("an unconditional tested call in the body or condition replaces the poll", () => {
  expect(answer(whileLoop([stmt(call("throws"))]))).toBe(true);
  expect(answer(whileLoop([stmt(sum(call("pure"), call("throws")))]))).toBe(true);
  expect(answer(whileLoop([], { kind: "toBool", operand: call("throws"), type: BOOL, loc }))).toBe(
    true,
  );
  // Untested calls and calls behind a condition or short circuit do not.
  expect(answer(whileLoop([stmt(call("pure"))]))).toBe(false);
  expect(answer(whileLoop([ifThen([stmt(call("throws"))])]))).toBe(false);
  const shortCircuit: IrExpr = {
    kind: "logical",
    op: "&&",
    left: yes,
    right: call("throws"),
    type: BOOL,
    loc,
  };
  expect(answer(whileLoop([stmt(shortCircuit)]))).toBe(false);
});

test("a continue before the tested call keeps the poll", () => {
  const skip: IrStmt = { kind: "continue", loc };
  expect(answer(whileLoop([ifThen([skip]), stmt(call("throws"))]))).toBe(false);
  // After the call, or bound to a nested loop, a continue is harmless.
  expect(answer(whileLoop([stmt(call("throws")), ifThen([skip])]))).toBe(true);
  expect(answer(whileLoop([whileLoop([skip]), stmt(call("throws"))]))).toBe(true);
  // A labeled continue out of a nested loop still skips this iteration.
  const labeled: IrStmt = { kind: "continue", label: "outer", loc };
  expect(answer(whileLoop([whileLoop([labeled]), stmt(call("throws"))], yes, ["outer"]))).toBe(
    false,
  );
});

test("for updates and do-while conditions run after every continue", () => {
  const skip: IrStmt = { kind: "continue", loc };
  const forLoop: IrStmt = {
    kind: "for",
    init: null,
    cond: null,
    update: stmt(call("throws")),
    body: [ifThen([skip])],
    loc,
  };
  expect(answer(forLoop)).toBe(true);
  const doWhile: IrStmt = {
    kind: "doWhile",
    body: [ifThen([skip])],
    cond: { kind: "toBool", operand: call("throws"), type: BOOL, loc },
    loc,
  };
  expect(answer(doWhile)).toBe(true);
  const forOf: IrStmt = {
    kind: "forOf",
    localId: "x",
    iterable: { kind: "varRef", localId: "xs", type: { kind: "array", elem: F64 }, loc },
    body: [stmt({ kind: "call", callee: "throws", args: [], type: VOID, loc })],
    loc,
  } as IrStmt;
  expect(answer(forOf)).toBe(true);
});

test("a labeled break out of a block before the tested call keeps the poll", () => {
  // while (true) { inner: { if (flag) break inner; throws(); } }
  expect(
    answer(whileLoop([block([ifThen([breakTo("inner")]), stmt(call("throws"))], ["inner"])])),
  ).toBe(false);
  // The break may leave an enclosing block of the loop body.
  expect(
    answer(
      whileLoop([
        block([block([ifThen([breakTo("outer")]), stmt(call("throws"))], ["inner"])], ["outer"]),
      ]),
    ),
  ).toBe(false);
  // A labeled break from a nested loop leaves the block as well.
  expect(
    answer(
      whileLoop([
        block([whileLoop([ifThen([breakTo("inner")])]), stmt(call("throws"))], ["inner"]),
      ]),
    ),
  ).toBe(false);
});

test("breaks that do not skip the tested call leave the poll omitted", () => {
  // A call before the break still runs on every iteration.
  expect(
    answer(whileLoop([block([stmt(call("throws")), ifThen([breakTo("inner")])], ["inner"])])),
  ).toBe(true);
  // A call in the condition of the statement that then breaks still runs.
  expect(answer(whileLoop([block([ifThen([breakTo("outer")], call("throws"))], ["outer"])]))).toBe(
    true,
  );
  // A call before the break in a block nested in the labeled block still runs.
  expect(
    answer(
      whileLoop([block([block([stmt(call("throws")), ifThen([breakTo("outer")])])], ["outer"])]),
    ),
  ).toBe(true);
  // A break bound to a nested loop stays inside the block.
  const nested = whileLoop([ifThen([breakTo("nested")])], yes, ["nested"]);
  expect(answer(whileLoop([block([nested, stmt(call("throws"))], ["inner"])]))).toBe(true);
  // An unlabeled break, or one bound to this loop, leaves the loop itself.
  expect(answer(whileLoop([ifThen([breakTo()]), stmt(call("throws"))]))).toBe(true);
  expect(
    answer(whileLoop([block([ifThen([breakTo("outer")]), stmt(call("throws"))])], yes, ["outer"])),
  ).toBe(true);
});

test("a break out of an enclosing block after an inner block's own break keeps the poll", () => {
  // outer: { inner: { if (a) break inner; if (b) break outer; } throws(); }
  const inner = block([ifThen([breakTo("inner")]), ifThen([breakTo("outer")])], ["inner"]);
  expect(answer(whileLoop([block([inner, stmt(call("throws"))], ["outer"])]))).toBe(false);
  // outer: { inner: { if (a) break inner; } throws(); }
  const local = block([ifThen([breakTo("inner")])], ["inner"]);
  expect(answer(whileLoop([block([local, stmt(call("throws"))], ["outer"])]))).toBe(true);
});

test("nested blocks under a labeled block are walked once each", () => {
  // outer: { { ... { pure(); } ... } } with every block read counted.
  const reads = (depth: number): number => {
    let count = 0;
    const counted = (node: IrStmt): IrStmt =>
      new Proxy(node, {
        get(target, key, receiver) {
          count++;
          return Reflect.get(target, key, receiver);
        },
      });
    let body = counted(block([stmt(call("pure"))]));
    for (let i = 1; i < depth; i++) body = counted(block([body]));
    expect(answer(whileLoop([counted(block([body], ["outer"]))]))).toBe(false);
    return count;
  };
  // Linear cost grows with the depth; a rescan per level grows with its square.
  expect(reads(160)).toBeLessThan(5 * reads(40));
});
