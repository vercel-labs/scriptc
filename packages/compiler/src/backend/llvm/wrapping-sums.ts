import type { IrExpr, IrFunction, IrStmt } from "../../ir/ir.js";
import { everyExprChild, everyStmtChild } from "../../ir/traverse.js";
import {
  integerArithmeticRange,
  productCanBeNegativeZero,
  type IntegerRange,
} from "../../ir/integer-ranges.js";
import type { LlValue, LlvmEmitterContext } from "./expr-context.js";
import { widenInteger, type LlInteger } from "./integer-values.js";

/** Marks the `+`, `-` and `*` operands whose number only reaches
 * ToInt32/ToUint32 consumers (`| 0`, the other bitwise operators,
 * `Math.imul`, `Math.clz32`), directly or through further sums and
 * products, in the emitter's `wrappingSums`. Called by the consumer before
 * its operands emit. */
export function markWrappingOperands(host: LlvmEmitterContext, ...operands: IrExpr[]): void {
  for (const operand of operands) {
    if (operand.kind !== "bin" || (operand.op !== "+" && operand.op !== "-" && operand.op !== "*"))
      continue;
    if (operand.type.kind !== "f64" || host.wrappingSums.has(operand)) continue;
    host.wrappingSums.add(operand);
    markWrappingOperands(host, operand.left, operand.right);
  }
}

/** The values an f64 expression can have when each one is an exact integer
 * (never -0) or NaN: proven ranges, safe integer literals, NaN-coded reads
 * of integer typed-array elements and of Int32[] elements, `charCodeAt`,
 * and sums, differences and products of those whose every integer result
 * is a safe integer, which the double holds exactly. A product that can be
 * -0 (a zero times a negative) has no range. */
export function integerOrNaNRange(host: LlvmEmitterContext, e: IrExpr): IntegerRange | null {
  if (e.type.kind !== "f64") return null;
  const range = host.integerRanges.get(e);
  if (range) return range;
  if (e.kind === "numLit")
    return Number.isSafeInteger(e.value) && !Object.is(e.value, -0)
      ? { min: e.value, max: e.value }
      : null;
  if (
    e.kind === "bytesIntrinsic" &&
    e.method === "get" &&
    e.invalidNaN === true &&
    e.receiver.type.kind === "bytes"
  )
    return ELEMENT_RANGES[e.receiver.type.elem] ?? null;
  // ToNumber of an Int32[] element read: the stored int32, or NaN for a
  // hole, a present undefined or a missing index. The test is read into a
  // local first: called as `host.int32Elements(…)` it is a member call,
  // which hands the function the emitter as its receiver, a dynamic value
  // (LlEmitter.integerCloneHost).
  const int32Elements = host.int32Elements;
  if (
    e.kind === "arrIntrinsic" &&
    e.method === "getNumber" &&
    int32Elements !== null &&
    int32Elements(e.receiver)
  )
    return ELEMENT_RANGES.i32!;
  // A UTF-16 code unit, or NaN past either end.
  if (e.kind === "strIntrinsic" && e.method === "charCodeAt") return { min: 0, max: 65535 };
  if (e.kind === "varRef") return host.integerOrNaNLocals.get(e.localId) ?? null;
  if (e.kind === "bin" && (e.op === "+" || e.op === "-" || e.op === "*")) {
    const left = integerOrNaNRange(host, e.left);
    const right = left && integerOrNaNRange(host, e.right);
    if (!right) return null;
    // A product that can be -0 (a zero times a negative) is not an exact
    // integer, so it has no range at all.
    if (e.op === "*" && productCanBeNegativeZero(left!, right)) return null;
    // Integral operands give an integral result, but past the exact-integer
    // range the double result rounds, so the sum has no exact range: an
    // unbounded range says so. Analyses that need a magnitude (a wrapping
    // 32-bit sum, an int32 compare, a product) re-derive the range with
    // integerArithmeticRange or exactProduct and reject the unbounded one.
    return integerArithmeticRange(e.op, left!, right) ?? UNBOUNDED_INTEGERS;
  }
  return null;
}

/** The largest magnitude an integral value of `e` can have, when every
 * operand is an integer: a typed-array or Int32[] element read, a
 * `charCodeAt` unit, a known range, a finite integer literal, or a sum,
 * difference or product of those. Unlike `integerOrNaNRange`, a product may
 * exceed the exact-integer range: rounding an integer product or sum still
 * gives an integer double, so a ToUint32 consumer needs only the magnitude —
 * below 2^63 the i64 conversion is defined and its low 32 bits are the
 * value's ToUint32. NaN keeps the bound and is masked by the consumer. */
export function integralOrNaNBound(host: LlvmEmitterContext, e: IrExpr): number | null {
  if (e.type.kind !== "f64") return null;
  switch (e.kind) {
    case "numLit":
      return Number.isFinite(e.value) && Number.isInteger(e.value) && !Object.is(e.value, -0)
        ? Math.abs(e.value)
        : null;
    case "bytesIntrinsic": {
      if (e.method !== "get" || e.invalidNaN !== true || e.receiver.type.kind !== "bytes")
        return null;
      const range = ELEMENT_RANGES[e.receiver.type.elem];
      return range ? Math.max(Math.abs(range.min), Math.abs(range.max)) : null;
    }
    case "arrIntrinsic": {
      const int32Elements = host.int32Elements;
      return e.method === "getNumber" && int32Elements !== null && int32Elements(e.receiver)
        ? 2 ** 31
        : null;
    }
    case "strIntrinsic":
      return e.method === "charCodeAt" ? 65535 : null;
    case "varRef": {
      const range = host.integerOrNaNLocals.get(e.localId);
      return range ? Math.max(Math.abs(range.min), Math.abs(range.max)) : null;
    }
    case "bin": {
      if (e.op !== "+" && e.op !== "-" && e.op !== "*") return null;
      const left = integralOrNaNBound(host, e.left),
        right = integralOrNaNBound(host, e.right);
      if (left === null || right === null) return null;
      const bound = e.op === "*" ? left * right : left + right;
      return Number.isFinite(bound) ? bound : null;
    }
    default:
      return null;
  }
}

/** An index that is an exact integer or NaN (`integerOrNaNRange`): the integer as an i64, and an
 * i1 that is false when the index is NaN. An index check then needs no round trip through a double:
 * the integer is the value's ToUint32 view where the range proves it holds the whole value, or one
 * conversion, which is exact for a safe integer and frozen, since the conversion of NaN is poison.
 * Null for any other index. */
export function integerOrNaNIndex(
  host: LlvmEmitterContext,
  value: LlValue,
  expr: IrExpr | undefined,
): { wide: string; ordered: string; bounded: boolean } | null {
  const range = expr ? integerOrNaNRange(host, expr) : null;
  if (!range) return null;
  // The conversion is exact only where the i64 range holds the value: past
  // 2^63 fptosi is poison and freeze would hand the caller an arbitrary
  // integer. `bounded` says whether the range proves that; an unbounded one
  // leaves the caller to test the double itself before using the conversion.
  // The upper test is strict because `2 ** 63 - 1` rounds to `2 ** 63` as a
  // double, and the i64 max is `2^63 - 1`.
  const bounded = range.min >= -(2 ** 63) && range.max < 2 ** 63;
  // A value that carries its integer and ordered bit needs no conversion.
  if (value.nanInteger !== undefined && value.ordered !== undefined)
    return { wide: value.nanInteger, ordered: value.ordered, bounded };
  const B = host.B;
  const wide = B.tmp();
  let ordered = value.ordered;
  if (ordered === undefined) {
    ordered = B.tmp();
    B.line(`${ordered} = fcmp ord double ${value.name}, 0.0`);
  }
  if (value.uint32 !== undefined && range.min >= 0 && range.max <= 4294967295) {
    B.line(`${wide} = zext i32 ${value.uint32} to i64`);
  } else if (value.uint32 !== undefined && range.min >= -2147483648 && range.max <= 2147483647) {
    B.line(`${wide} = sext i32 ${value.uint32} to i64`);
  } else {
    const raw = B.tmp();
    B.line(`${raw} = fptosi double ${value.name} to i64`);
    B.line(`${wide} = freeze i64 ${raw}`);
  }
  return { wide, ordered, bounded };
}

const ELEMENT_RANGES: Partial<Record<string, IntegerRange>> = {
  u8: { min: 0, max: 255 },
  u8c: { min: 0, max: 255 },
  i8: { min: -128, max: 127 },
  u16: { min: 0, max: 65535 },
  i16: { min: -32768, max: 32767 },
  u32: { min: 0, max: 4294967295 },
  i32: { min: -2147483648, max: 2147483647 },
};

/** The low 32 bits of an operand (0 for NaN), and an i1 that is false when
 * it is NaN (null when it never is). */
function wrappingOperand(
  host: LlvmEmitterContext,
  value: LlValue,
  integer: LlInteger | null,
  range: IntegerRange,
): { low: string; valid: string | null } {
  const B = host.B;
  if (integer) {
    if (integer.type === "i32") return { low: integer.name, valid: null };
    const low = B.tmp();
    B.line(`${low} = trunc i64 ${integer.name} to i32`);
    return { low, valid: null };
  }
  // The number is an exact integer or NaN, and its ToUint32 view is the
  // integer's low 32 bits or 0. Its ordered bit, or an ordered compare,
  // tells the two apart.
  let valid: string | null = value.ordered ?? null;
  if (valid === "true") valid = null;
  else if (valid === null) {
    valid = B.tmp();
    B.line(`${valid} = fcmp ord double ${value.name}, 0.0`);
  }
  if (value.uint32 !== undefined) return { low: value.uint32, valid };
  // Without a view, convert once. The conversion of NaN is poison, but the
  // result only selects the sum when every operand is ordered.
  const low = B.tmp();
  if (range.min >= -2147483648 && range.max <= 2147483647) {
    B.line(`${low} = fptosi double ${value.name} to i32`);
  } else {
    const wide = B.tmp();
    B.line(`${wide} = fptosi double ${value.name} to i64`);
    B.line(`${low} = trunc i64 ${wide} to i32`);
  }
  return { low, valid };
}

/** ToUint32 of `left op right` (`+`, `-` or `*`) in 32-bit arithmetic when
 * the expression only reaches ToInt32/ToUint32 consumers and both operands
 * are exact integers or NaN with an exact result. Both conversions are
 * arithmetic mod 2^32, so the wrapping i32 sum or product of the operands'
 * low halves is the converted exact result; a NaN operand makes the result
 * NaN, which converts to 0. A product is exact when the operands' magnitude
 * bounds multiply to at most 2^53; it may be -0 (`0 * -1`), which converts
 * to 0 like the integer 0. Returns the converted result with its ordered
 * bit (`true` when no operand can be NaN), or undefined, emitting nothing,
 * for any other expression. */
export function emitWrappingSum(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "bin" },
  l: LlValue,
  r: LlValue,
  li: LlInteger | null,
  ri: LlInteger | null,
): { uint32: string; ordered: string } | undefined {
  if ((e.op !== "+" && e.op !== "-" && e.op !== "*") || !host.wrappingSums.has(e)) return undefined;
  const leftRange = li ? li.range : integerOrNaNRange(host, e.left);
  const rightRange = leftRange && (ri ? ri.range : integerOrNaNRange(host, e.right));
  if (!rightRange) return undefined;
  if (
    e.op === "*"
      ? !exactProduct(leftRange!, rightRange)
      : !integerArithmeticRange(e.op, leftRange!, rightRange)
  )
    return undefined;
  const B = host.B;
  const left = wrappingOperand(host, l, li, leftRange!);
  const right = wrappingOperand(host, r, ri, rightRange);
  const sum = B.tmp();
  B.line(
    `${sum} = ${e.op === "+" ? "add" : e.op === "-" ? "sub" : "mul"} i32 ${left.low}, ${right.low}`,
  );
  let valid = left.valid ?? right.valid;
  if (valid === null) return { uint32: sum, ordered: "true" };
  if (left.valid && right.valid) {
    valid = B.tmp();
    B.line(`${valid} = and i1 ${left.valid}, ${right.valid}`);
  }
  const out = B.tmp();
  B.line(`${out} = select i1 ${valid}, i32 ${sum}, i32 0`);
  return { uint32: out, ordered: valid };
}

/** The integer of `left op right` (`+`, `-` or `*`) and its ordered bit
 * when the expression is an exact integer or NaN (`integerOrNaNRange`) and
 * each operand carries an integer: its exact integer, or its `nanInteger`
 * and ordered bit. The result is NaN exactly when an operand is, and the i64
 * arithmetic of the operands' integers is the result's integer otherwise:
 * the range keeps it within the safe integers. While an operand is NaN its
 * integer is 0 or another integer of these forms, so the i64 arithmetic
 * stays within range either way. Undefined, emitting nothing, for any other
 * expression. */
export function emitNanArithmetic(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "bin" },
  l: LlValue,
  r: LlValue,
  li: LlInteger | null,
  ri: LlInteger | null,
): { nanInteger: string; ordered: string } | undefined {
  if (e.op !== "+" && e.op !== "-" && e.op !== "*") return undefined;
  const operand = (
    value: LlValue,
    integer: LlInteger | null,
  ): { integer: string; ordered: string } | null => {
    if (integer) return { integer: widenInteger(host, integer), ordered: "true" };
    if (value.nanInteger === undefined || value.ordered === undefined) return null;
    return { integer: value.nanInteger, ordered: value.ordered };
  };
  if ((!li && l.nanInteger === undefined) || (!ri && r.nanInteger === undefined)) return undefined;
  // The i64 arithmetic below is the result's integer only while the value
  // stays within the exact-integer range; an unbounded operand range cannot
  // promise that, so the expression takes the double path instead.
  const range = integerOrNaNRange(host, e);
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return undefined;
  const left = operand(l, li);
  const right = left && operand(r, ri);
  if (!right) return undefined;
  const B = host.B;
  const nanInteger = B.tmp();
  B.line(
    `${nanInteger} = ${e.op === "+" ? "add" : e.op === "-" ? "sub" : "mul"} i64 ${left!.integer}, ${right.integer}`,
  );
  let ordered = left!.ordered === "true" ? right.ordered : left!.ordered;
  if (left!.ordered !== "true" && right.ordered !== "true") {
    ordered = B.tmp();
    B.line(`${ordered} = and i1 ${left!.ordered}, ${right.ordered}`);
  }
  return { nanInteger, ordered };
}

/** Whether every product of a value in `left` and one in `right` is an
 * integer of magnitude below 2^53, which the double product holds exactly.
 * The bound's own product is computed in a double: a bound of at least
 * 2^53 never rounds below 2^53, while 2^53 + 1 (3 * 3002399751580331)
 * rounds to 2^53, so the test is strict. */
function exactProduct(left: IntegerRange, right: IntegerRange): boolean {
  const magnitude = (range: IntegerRange): number =>
    Math.max(Math.abs(range.min), Math.abs(range.max));
  return magnitude(left) * magnitude(right) < 2 ** 53;
}

/** The values an induction variable can hold: every integer it can reach
 * has no finite bound, so the range is unbounded. The fact it carries is
 * that a value is an integral double, never -0, or NaN: a ± step of an
 * exact integer is integral however far it runs, though it stops being
 * exact on the byte once it passes 2^53. No consumer may therefore use this
 * range as a proof of magnitude — a product here would round in the double
 * where wrapping 32-bit arithmetic does not — so the analyses that need a
 * bound (withinInt32, exactProduct, integerArithmeticRange) reject it and
 * the value takes the double path. */
const INTEGER_INDUCTION_RANGE: IntegerRange = { min: -Infinity, max: Infinity };

/** An integral value whose magnitude is not bounded: an expression of two
 * integral operands that the exact-range arithmetic cannot place. */
const UNBOUNDED_INTEGERS: IntegerRange = { min: -Infinity, max: Infinity };

/** The number locals of `fn` that only hold exact integers (never -0) or NaN, with the range of
 * those integers: locals declared once with an initializer, neither parameters nor captured or
 * boxed, whose initializer and every later write `integerOrNaNRange` covers, or is a ± step of the
 * local itself (`x++`, `x = x + 1`). The locals are tested together, so an induction variable and
 * the temporary that copies it (`k = i + 1`) justify each other; a local that cannot be justified
 * by the others is dropped. An induction variable keeps the wide exact-integer range, since a
 * ± step of an exact integer is an exact integer however far it runs. Uses the function's
 * `integerRanges` and `int32Elements`. */
export function findIntegerOrNaNLocals(
  host: LlvmEmitterContext,
  fn: IrFunction,
): ReadonlyMap<string, IntegerRange> {
  const found = new Map<string, IntegerRange>();
  if (fn.async || fn.generator) return found;
  const excluded = new Set<string>();
  for (const param of fn.params) excluded.add(param.localId);
  for (const capture of fn.captures ?? []) excluded.add(capture.localId);
  for (const capture of fn.classCaptures ?? []) excluded.add(capture.localId);
  const candidates = new Set<string>();
  for (const local of fn.locals)
    if (local.type.kind === "f64" && !local.boxed && !local.tdz && !excluded.has(local.id))
      candidates.add(local.id);
  if (candidates.size === 0) return found;
  const declared = new Set<string>();
  const writes = new Map<string, IrExpr[]>();
  const drop = (id: string): void => {
    candidates.delete(id);
    writes.delete(id);
  };
  const write = (id: string, value: IrExpr): void => {
    if (!candidates.has(id)) return;
    const list = writes.get(id);
    if (list) list.push(value);
    else writes.set(id, [value]);
  };
  /** Whether `value`, written to `id`, is a ± step: `id++`, `id--`, `id ± k`
   * for an integer literal `k` in either order, or `id ± y` where `y` is a
   * local already proven integer-or-NaN. A step of an exact integer (or NaN)
   * is an exact integer (or NaN), however far it runs, so it needs no bound. */
  const isInductionStep = (id: string, value: IrExpr): boolean => {
    if (value.kind === "incDec") return value.localId === id;
    if (value.kind !== "bin" || (value.op !== "+" && value.op !== "-")) return false;
    for (const [self, other] of [
      [value.left, value.right],
      [value.right, value.left],
    ] as const) {
      if (self.kind !== "varRef" || self.localId !== id) continue;
      // A `-0` step of 0 yields -0 (`(-0) - 0`), which is not the exact
      // integer 0.
      if (other.kind === "numLit")
        return Number.isSafeInteger(other.value) && !Object.is(other.value, -0);
      if (other.kind === "varRef") return found.has(other.localId);
    }
    return false;
  };
  function walkExpr(e: IrExpr): boolean {
    if (e.kind === "assignExpr") write(e.localId, e.value);
    else if (e.kind === "incDec") write(e.localId, e);
    return everyExprChild(e, walkExpr, walkStmt);
  }
  function walkStmt(s: IrStmt): boolean {
    if (s.kind === "assign") write(s.localId, s.value);
    else if (s.kind === "varDecl") {
      if (s.init === null || declared.has(s.localId)) drop(s.localId);
      else {
        declared.add(s.localId);
        write(s.localId, s.init);
      }
    } else if (s.kind === "forOf") drop(s.localId);
    else if (s.kind === "tryCatch" && s.catchLocalId) drop(s.catchLocalId);
    return everyStmtChild(s, walkExpr, walkStmt);
  }
  for (const s of fn.body) walkStmt(s);
  // `integerOrNaNRange` reads the joined locals while the next ones are tested.
  const previous = host.integerOrNaNLocals;
  host.integerOrNaNLocals = found;
  try {
    // Greatest fixpoint: every declared local starts assumed to hold an
    // exact integer (or NaN), and each pass drops the locals with a write
    // that cannot be justified from the ones still assumed. An induction
    // variable and the temporaries that copy its next value justify each
    // other, which a least fixpoint cannot see.
    for (const [id] of writes) if (declared.has(id)) found.set(id, INTEGER_INDUCTION_RANGE);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id] of [...found]) {
        const values = writes.get(id)!;
        let range: IntegerRange | null = null;
        let stepped = false;
        let covered = true;
        for (const value of values) {
          if (isInductionStep(id, value)) {
            stepped = true;
            continue;
          }
          const next = integerOrNaNRange(host, value);
          if (next === null) {
            covered = false;
            break;
          }
          range =
            range === null
              ? next
              : { min: Math.min(range.min, next.min), max: Math.max(range.max, next.max) };
        }
        // A local needs a bounded write to stay; an induction variable whose
        // every other write is an integer-or-NaN value keeps the wide range.
        if (!covered || range === null) {
          found.delete(id);
          changed = true;
          continue;
        }
        const joined = stepped ? INTEGER_INDUCTION_RANGE : range;
        const current = found.get(id)!;
        if (joined.min !== current.min || joined.max !== current.max) {
          found.set(id, joined);
          changed = true;
        }
      }
    }
  } finally {
    host.integerOrNaNLocals = previous;
  }
  return found;
}
