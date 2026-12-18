import { expect, test } from "vitest";
import { F64, VOID, type IrExpr, type IrFunction, type IrStmt } from "../../ir/ir.js";
import type { IntegerRange } from "../../ir/integer-ranges.js";
import { BlockBuilder } from "./blocks.js";
import type { LlValue, LlvmEmitterContext } from "./expr-context.js";
import { findIntegerOrNaNLocals, integerOrNaNIndex, integerOrNaNRange } from "./wrapping-sums.js";

const loc = { file: "wrapping-sums.ts", start: 0, end: 0 };
const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
const bytesRead = (): IrExpr => ({
  kind: "bytesIntrinsic",
  method: "get",
  receiver: { kind: "varRef", localId: "input", type: { kind: "bytes", elem: "u8" }, loc },
  args: [num(0)],
  invalidNaN: true,
  type: F64,
  loc,
});
const product = (left: IrExpr, right: IrExpr): IrExpr => ({
  kind: "bin",
  op: "*",
  left,
  right,
  type: F64,
  loc,
});

function host(integerRanges: Map<IrExpr, IntegerRange> = new Map()): LlvmEmitterContext {
  return {
    B: new BlockBuilder(),
    integerRanges,
    integerOrNaNLocals: new Map(),
    int32Elements: null,
  } as unknown as LlvmEmitterContext;
}

const value: LlValue = { name: "%value", type: F64 };

test("a product that can be -0 has no integer-or-NaN range", () => {
  // `u8[i] * -1` is -0 wherever the element is 0.
  expect(integerOrNaNRange(host(), product(bytesRead(), num(-1)))).toBeNull();
  expect(integerOrNaNRange(host(), product(num(-1), bytesRead()))).toBeNull();
  // A zero times a non-negative value, and a range with no negative
  // operand, keep their range.
  expect(integerOrNaNRange(host(), product(bytesRead(), num(0)))).toEqual({ min: 0, max: 0 });
  expect(integerOrNaNRange(host(), product(bytesRead(), num(2)))).toEqual({ min: 0, max: 510 });
});

test("a product past the exact-integer range stays unbounded", () => {
  expect(integerOrNaNRange(host(), product(num(2 ** 52), num(4)))).toEqual({
    min: -Infinity,
    max: Infinity,
  });
});

test("an index range that reaches 2^63 is not bounded", () => {
  const expr = num(0);
  const atLimit = new Map<IrExpr, IntegerRange>([[expr, { min: 0, max: 2 ** 63 }]]);
  expect(integerOrNaNIndex(host(atLimit), value, expr)?.bounded).toBe(false);
  const below = new Map<IrExpr, IntegerRange>([[expr, { min: 0, max: 2 ** 62 }]]);
  expect(integerOrNaNIndex(host(below), value, expr)?.bounded).toBe(true);
  const lowest = new Map<IrExpr, IntegerRange>([[expr, { min: -(2 ** 63), max: 0 }]]);
  expect(integerOrNaNIndex(host(lowest), value, expr)?.bounded).toBe(true);
});

test("a -0 step does not make a local integer-or-NaN", () => {
  const stepped = (left: IrExpr, op: "+" | "-"): IrFunction => {
    const body: IrStmt[] = [
      { kind: "varDecl", localId: "x", init: num(0), loc },
      {
        kind: "assign",
        localId: "x",
        value: {
          kind: "bin",
          op,
          left,
          right: { kind: "varRef", localId: "x", type: F64, loc },
          type: F64,
          loc,
        },
        loc,
      },
    ];
    const x = { id: "x", name: "x", type: F64, mutable: true };
    return { name: "stepped", params: [], returnType: VOID, locals: [x], body, loc };
  };
  // `x = (-0) - x` is -0 when x is 0.
  expect(findIntegerOrNaNLocals(host(), stepped(num(-0), "-")).has("x")).toBe(false);
  // A nonzero step stays an exact integer however far it runs.
  expect(findIntegerOrNaNLocals(host(), stepped(num(1), "+")).get("x")).toEqual({
    min: -Infinity,
    max: Infinity,
  });
});
