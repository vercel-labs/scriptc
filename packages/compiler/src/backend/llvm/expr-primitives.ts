/* Focused LLVM expression emission extracted from emitter.ts. */
import {
  emitInlineArrayGet,
  emitInlineArrayState,
  emitInlineArrayView,
  inlineFieldTail,
} from "./inline-arrays.js";
import { InternalCompilerError } from "../../errors.js";
import { matchStringSelfConcat, undefinedArmTag } from "../../ir/analysis.js";
import {
  isRefCounted,
  recordTextCodecClass,
  type IrExpr,
  type IrStrCmpOp,
  type IrType,
} from "../../ir/ir.js";
import { mangleRecordClone, mangleRecordNew } from "../mangle.js";
import { arrNewCall, elemAccess } from "./shapes.js";
import { LlvmUnsupportedError } from "./unsupported.js";
import { offsetIndex } from "./expr-bytes.js";
import { emitDenseBoundsFactGuard } from "./narrow-guards.js";
import type { LlvmEmitterContext, ExprOf, LlValue } from "./expr-context.js";

import {
  BYTES_ELEM_NUM,
  closureIdentityEqual,
  f64Lit,
  SCR_ARR_FIELD,
  storeArrCount,
} from "./common.js";
import { llvmBytes, wtf8Bytes } from "../literals.js";
import { literalCapWord, literalCapWord32 } from "./string-key-hash.js";
import { CHECKED_INT32_MIN_LENGTH } from "../../ir/int32-arrays.js";
import { emitStringInputs } from "./string-lifetimes.js";
import {
  emitIntFitsExactF64,
  emitSmallIntStringTable,
  emitStringParts,
  numberPart,
  stringParts,
} from "./string-construction.js";
import { emitBorrowedInputs } from "./borrowed-inputs.js";
import {
  exactCompareOperands,
  exactInteger,
  int32Number,
  integerNumber,
  narrowInteger,
  uint32Number,
  wideArithmetic,
  widenInteger,
  type LlInteger,
} from "./integer-values.js";
import {
  bitwiseIdentityOperand,
  INT32_RANGE,
  integerArithmeticRange,
  isBitwiseOp,
  withinInt32,
  withinUint32,
  type IntegerRange,
} from "../../ir/integer-ranges.js";
import { charAtUnitRead, emitArrayValues, emitRetargetedTransferCheck } from "./expr-containers.js";
import {
  constantDivisor,
  emitCheckedRemainder,
  emitPowerOfTwoRemainder,
  emitSignedIntegerRemainder,
} from "./integer-remainder.js";
import {
  denseSlotWidth,
  emitDenseArrayRead,
  emitDenseArrayState,
  runtimeAccess,
  SCR_ELEM_I32,
  slotWidth,
  type ArrayAccess,
} from "./dense-array-access.js";
import {
  emitNanArithmetic,
  emitWrappingSum,
  integerOrNaNRange,
  markWrappingOperands,
} from "./wrapping-sums.js";
import { emitPowF64, emitPowerOfTwoQuotient, isPowerOfTwoCall } from "./lib-filesystem.js";
import { emitNativeIntBinary, emitNativeIntUnary } from "./native-ints.js";

/** The signed integer predicates of the number compares. */
const INTEGER_COMPARES: Record<string, string> = {
  "<": "slt",
  "<=": "sle",
  ">": "sgt",
  ">=": "sge",
  "===": "eq",
  "!==": "ne",
};

const UNSIGNED_COMPARES: Record<string, string> = {
  "<": "ult",
  "<=": "ule",
  ">": "ugt",
  ">=": "uge",
  "===": "eq",
  "!==": "ne",
};

/** A number compare of operands that are each an exact integer or an
 * integer-or-NaN value (integerOrNaNRange: integer typed-array elements,
 * `charCodeAt` results, sums of those), all within int32 or all within
 * uint32: their 32-bit views compared, and NaN comparing false (unequal for
 * `!==`). The 32-bit view is the value's ToUint32, which holds its bits
 * whenever it is not NaN. Null when an operand has no such view. */
function emitIntegerOrNaNCompare(
  host: LlvmEmitterContext,
  e: ExprOf<"bin">,
  l: LlValue,
  li: LlInteger | null,
  r: LlValue,
  ri: LlInteger | null,
): string | null {
  const lr = li?.range ?? integerOrNaNRange(host, e.left),
    rr = ri?.range ?? integerOrNaNRange(host, e.right);
  if (!lr || !rr) return null;
  const signed = withinInt32(lr) && withinInt32(rr);
  if (!signed && !(withinUint32(lr) && withinUint32(rr))) return null;
  const bits = (value: LlValue, integer: LlInteger | null): string | undefined =>
    integer ? narrowInteger(host, integer) : value.uint32;
  const left = bits(l, li),
    right = bits(r, ri);
  if (left === undefined || right === undefined) return null;
  const B = host.B;
  const compare = B.tmp();
  B.line(
    `${compare} = icmp ${(signed ? INTEGER_COMPARES : UNSIGNED_COMPARES)[e.op]} i32 ${left}, ${right}`,
  );
  let result = compare;
  for (const [value, integer] of [
    [l, li],
    [r, ri],
  ] as const) {
    if (integer) continue;
    const ordered = B.tmp(),
      combined = B.tmp();
    B.line(`${ordered} = fcmp ord double ${value.name}, 0.0`);
    if (e.op === "!==") {
      const unordered = B.tmp();
      B.line(`${unordered} = xor i1 ${ordered}, true`);
      B.line(`${combined} = or i1 ${result}, ${unordered}`);
    } else B.line(`${combined} = and i1 ${result}, ${ordered}`);
    result = combined;
  }
  return result;
}

/** A `>>>` result, or a sum, difference or product with one as an operand. */
function unsignedShiftArithmetic(e: IrExpr): boolean {
  if (e.kind !== "bin") return false;
  if (e.op === ">>>") return true;
  return (
    (e.op === "+" || e.op === "-" || e.op === "*") &&
    (unsignedShiftArithmetic(e.left) || unsignedShiftArithmetic(e.right))
  );
}

export function emitLiteralExpr(
  host: LlvmEmitterContext,
  e: ExprOf<"numLit" | "boolLit" | "strLit" | "moduleNsRef" | "unitLit" | "varRef">,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "numLit":
      if (e.type.kind === "i64" || e.type.kind === "u64") {
        // Native integers are emitted from their exact decimal spelling,
        // never from the lossy `value` double. LLVM accepts a full-width
        // u64 decimal (it wraps to the same two's-complement pattern).
        if (e.spelling === undefined)
          throw new InternalCompilerError(
            `llvm emitter bug: ${e.type.kind} literal without a spelling`,
          );
        return { name: BigInt(e.spelling).toString(), type: e.type };
      }
      return { name: f64Lit(e.value), type: e.type, uint32: String(e.value >>> 0) };
    case "boolLit":
      return { name: e.value ? "true" : "false", type: e.type };
    case "strLit": {
      const sym = host.internLiteral(e.value);
      return host.own({ name: host.retainFrame(sym, e.type), type: e.type });
    }
    case "moduleNsRef": {
      const sym = host.internLiteral(`module:${e.moduleId}`);
      return host.own({ name: host.retainFrame(sym, e.type), type: e.type });
    }
    case "unitLit":
      // unitLits are consumed inline by the unionWrap case (a unit arm is
      // tag-only); one reaching the generic dispatch escaped its wrap.
      throw new InternalCompilerError(`llvm emitter bug: bare unitLit '${e.unit}'`);
    case "varRef": {
      host.materializeSplitLocal(e.localId);
      const integerSlot =
        host.integerLoopBindings.get(e.localId) ?? host.integerTemps.get(e.localId);
      if (integerSlot !== undefined) {
        const integer = B.tmp();
        const number = B.tmp();
        B.line(`${integer} = load ${integerSlot.type}, ptr ${integerSlot.slot}`);
        const uint32 = integerSlot.type === "i32" ? integer : B.tmp();
        if (integerSlot.type !== "i32")
          B.line(`${uint32} = trunc ${integerSlot.type} ${integer} to i32`);
        // An int32 counter (a dense array loop's) converts from its low half,
        // so LLVM folds a later `fptosi` of the double (an inlined callee's
        // index) back to the integer. Otherwise a 64-bit induction value is
        // a safe integer, so its sign bit is clear and the signed conversion
        // is exact: one cvtsi2sd instead of x86-64's multi-instruction
        // unsigned 64-bit conversion. (A uint32 counter would fold through
        // `uitofp i32` too, but the zero extension it adds on x86-64 cost
        // more in loops that never convert the double than it saved.)
        const range = integerSlot.range;
        const signedConversion = integerSlot.signed === true || integerSlot.type === "i64";
        if (range && range.min >= -2147483648 && range.max <= 2147483647)
          B.line(`${number} = sitofp i32 ${uint32} to double`);
        else
          B.line(
            `${number} = ${signedConversion ? "sitofp" : "uitofp"} ${integerSlot.type} ${integer} to double`,
          );
        return {
          name: number,
          type: e.type,
          uint32,
          integer: {
            name: integer,
            type: integerSlot.type,
            signed: integerSlot.signed === true,
            range: integerSlot.range ?? { min: 0, max: Number.MAX_SAFE_INTEGER },
          },
        };
      }
      if (host.int32Locals.has(e.localId)) {
        const bits = B.tmp();
        B.line(
          `${bits} = load i32, ptr ${host.int32LocalSlot(e.localId, host.binding(e.localId).slot)}`,
        );
        return host.int32LocalValue(e.localId, bits, e.type);
      }
      if (host.floatLocals.has(e.localId)) return host.floatLocalValue(e.localId, e.type);
      const b = host.binding(e.localId);
      if (b.kind === "global") host.checkGlobalTdz(e.localId);
      if (b.kind === "boxed") {
        // Reads go through the shared binding; ref kinds come out +1.
        // Forward-captured bindings (tdz) test the box's payload slot
        // first: empty is the temporal dead zone (catchable
        // ReferenceError, Node's message).
        const box = host.loadBox(b.slot);
        if (b.local!.tdz === true) {
          const v = host.tdzBoxRead(box, e.type, b.local!.name);
          return host.own({ name: host.adoptHeap(v, e.type), type: e.type });
        }
        const v = host.boxGet(box, e.type);
        return host.own({ name: host.adoptHeap(v, e.type), type: e.type });
      }
      const t = B.tmp();
      B.line(`${t} = load ${host.llType(b.type)}, ptr ${b.slot}${host.slotAlias(e.localId)}`);
      const integerView = host.integerViews.get(e.localId);
      if (integerView !== undefined) {
        // Snapshot both representations before later operands can write
        // the binding. Consumers must not reload its current view.
        const uint32 = B.tmp();
        B.line(`${uint32} = load i32, ptr ${integerView}`);
        const orderedView = host.orderedViews.get(e.localId);
        const range = orderedView && host.integerOrNaNLocals.get(e.localId);
        if (!orderedView || !range) return { name: t, type: e.type, uint32 };
        const ordered = B.tmp();
        B.line(`${ordered} = load i1, ptr ${orderedView}`);
        // The view holds the integer's low 32 bits (0 for NaN): its integer
        // when the range is within int32 or uint32.
        const signed = range.min >= -2147483648 && range.max <= 2147483647;
        if (!signed && !(range.min >= 0 && range.max <= 4294967295))
          return { name: t, type: e.type, uint32, ordered };
        const nanInteger = B.tmp();
        B.line(`${nanInteger} = ${signed ? "sext" : "zext"} i32 ${uint32} to i64`);
        return { name: t, type: e.type, uint32, ordered, nanInteger };
      }
      if (isRefCounted(e.type)) {
        // An immortal Immutable constant: nothing to count.
        if (b.kind === "global" && host.immortalGlobals.has(e.localId))
          return host.markImmortal({ name: t, type: e.type });
        // A borrowed tree local: the read is a copy of a pointer its owner
        // keeps, and there is no count to raise (backend/tree-classes.ts).
        if (host.isTreeBorrow(e.localId)) return { name: t, type: e.type };
        // The binding's last read takes over its reference (lastUseRead).
        if (host.takeLastUseMove(e, b.slot, b.type)) return host.own({ name: t, type: e.type });
        return host.own({ name: host.retainFrame(t, e.type), type: e.type });
      }
      return { name: t, type: e.type };
    }
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** The quotient range of two integer ranges, in exact integer arithmetic
 * (BigInt division truncates toward zero, as does the instruction). */
function quotientRange(left: IntegerRange, divisor: number): IntegerRange {
  const d = BigInt(divisor);
  const low = Number(BigInt(left.min) / d);
  const high = Number(BigInt(left.max) / d);
  return { min: Math.min(low, high), max: Math.max(low, high) };
}

/** The division whose ToInt32 conversion a bitwise operator performs, when
 * the operator is one of the identity conversions: `(x / c) | 0`,
 * `(x / c) ^ 0`, `(x / c) & -1`, `(x / c) << 0` and `(x / c) >> 0` for a
 * constant divisor `c`. Null for any other shape, which keeps the ToInt32
 * path (`>>>`, a shift whose count is not the identity operand, a literal
 * shift count on the right of a shifted value).
 *
 * The identity operand is the one `bitwiseIdentityOperand` names, which for
 * a shift is the count on the RIGHT: a literal on the left is the shifted
 * value, so `0 << (10 / 3)` is `0 << 3`, not `10 / 3`. */
function constantIntegerQuotient(
  e: ExprOf<"bin">,
): { division: IrExpr & { kind: "bin" }; divisor: number } | null {
  if (e.op === ">>>") return null;
  const value = bitwiseIdentityOperand(e);
  const division = value === "left" ? e.left : value === "right" ? e.right : null;
  if (division === null || division.kind !== "bin" || division.op !== "/") return null;
  if (division.right.kind !== "numLit") return null;
  const divisor = division.right.value;
  // The instruction takes an i64 constant, so the divisor must be exactly
  // representable there: 2 ** 64 is an integer double that truncates to 0
  // in the emitted literal and divides by zero at run time. A safe integer
  // is exact in a double and inside i64; a larger divisor gives the zero
  // quotient for every int32 dividend, so the real division costs nothing
  // and stays the ToInt32 path.
  if (!Number.isSafeInteger(divisor) || divisor === 0) return null;
  return { division, divisor };
}

/** The truncated quotient `(x / c)` of a dividend `x` whose integer range is
 * within int32 and a constant nonzero integer divisor `c`: ToInt32 of a real
 * quotient truncates toward zero, which integer division does for every
 * dividend and divisor, and a quotient of an int32 dividend stays inside
 * int32, so the conversion wraps nothing. The dividend is emitted by the
 * caller exactly once and passed in, so the fallback never re-evaluates it.
 * Null when the dividend's range is not proven, which keeps ToInt32 of the
 * real quotient. */
function emitIntegerQuotient(
  host: LlvmEmitterContext,
  e: ExprOf<"bin">,
  division: IrExpr & { kind: "bin" },
  divisor: number,
  numerator: LlValue,
): LlValue | null {
  const B = host.B;
  // The dividend's integer: an exact one, or the integer an element read
  // holds when it found one (`nanInteger`), with NaN reading as the zero
  // ToInt32 gives it.
  const integer: LlInteger | null = exactInteger(host, numerator, division.left);
  let range: IntegerRange | null = integer ? integer.range : null;
  let ordered: string | null = null;
  if (integer === null && numerator.nanInteger !== undefined && numerator.ordered !== undefined) {
    range = integerOrNaNRange(host, division.left);
    ordered = numerator.ordered;
  }
  if (range === null || !withinInt32(range)) return null;
  const quotient = quotientRange(range, divisor);
  // INT32_MIN / -1 is the one quotient outside int32; there ToInt32 wraps
  // and the integer division would not.
  if (!withinInt32(quotient)) return null;
  const divided = B.tmp();
  const dividend = integer ? widenInteger(host, integer) : numerator.nanInteger!;
  B.line(`${divided} = sdiv i64 ${dividend}, ${BigInt(divisor).toString()}`);
  let number = divided;
  let result = quotient;
  if (ordered !== null) {
    number = B.tmp();
    result = { min: Math.min(quotient.min, 0), max: Math.max(quotient.max, 0) };
    B.line(`${number} = select i1 ${ordered}, i64 ${divided}, i64 0`);
  }
  return integerNumber(host, number, result, e.type);
}

export function emitOperatorExpr(
  host: LlvmEmitterContext,
  e: ExprOf<"bin" | "unary" | "incDec" | "fieldIncDec" | "assignExpr" | "seqExpr">,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "bin": {
      if (e.left.type.kind === "i64" || e.left.type.kind === "u64")
        return emitNativeIntBinary(host, e);
      // UTF-8 and UTF-16 disagree on length, but agree exactly on zero.
      // A literal comparison has no second operand effects; evaluate the
      // receiver once and keep its normal ownership through the load.
      if (e.op === "===" || e.op === "!==") {
        const length =
          e.left.kind === "numLit" && e.left.value === 0
            ? e.right
            : e.right.kind === "numLit" && e.right.value === 0
              ? e.left
              : null;
        if (
          length?.kind === "strIntrinsic" &&
          length.method === "length" &&
          length.args.length === 0
        ) {
          const receiver = emitStringInputs(host, [length.receiver])[0]!;
          const pointer = B.tmp(),
            bytes = B.tmp(),
            result = B.tmp();
          B.line(
            `${pointer} = getelementptr inbounds ${host.sizeType}, ptr ${receiver.name}, i32 1`,
          );
          B.line(`${bytes} = load ${host.sizeType}, ptr ${pointer}`);
          B.line(`${result} = icmp ${e.op === "===" ? "eq" : "ne"} ${host.sizeType} ${bytes}, 0`);
          return { name: result, type: e.type };
        }
      }
      // JavaScript folds literal 0 / 0 to its positive NaN constant.
      // An unoptimized x86 division produces a negative NaN instead,
      // whose sign is observable through Buffer and typed-array writes.
      if (
        e.op === "/" &&
        e.left.kind === "numLit" &&
        e.right.kind === "numLit" &&
        e.left.value === 0 &&
        e.right.value === 0
      ) {
        return { name: f64Lit(NaN), type: e.type };
      }
      // Reference identity only reads the two pointers, so its operands can
      // borrow instead of taking a retain/release pair around one compare.
      // borrowableInputs keeps left-to-right evaluation and the owning
      // fallback for each operand.
      const identity =
        (e.op === "===" || e.op === "!==") &&
        e.left.type.kind !== "bool" &&
        host.llType(e.left.type) === "ptr";
      // A sum that only feeds the conversion of a bitwise operator can be
      // computed in 32 bits (emitWrappingSum).
      let preLeft: LlValue | null = null;
      let preRight: LlValue | null = null;
      if (isBitwiseOp(e.op)) {
        markWrappingOperands(host, e.left, e.right);
        // `(x / c) | 0` with a constant integer c and an integer x is the
        // truncated quotient: ToInt32 of a real quotient truncates toward
        // zero, which is what integer division does. The dividend is
        // evaluated once, before the path is chosen, because the fallback
        // is a ToInt32 of the same division: re-emitting it would run an
        // operand with side effects twice (`(a.push(1) / 2) | 0` appends
        // once, not twice).
        const shape = constantIntegerQuotient(e);
        if (shape !== null) {
          const dividend = host.emitExpr(shape.division.left);
          const quotient = emitIntegerQuotient(host, e, shape.division, shape.divisor, dividend);
          if (quotient !== null) return quotient;
          // The range was not proven: build the real ToInt32 operand from
          // the dividend already emitted, never from the expression again.
          const divided = B.tmp();
          B.line(`${divided} = fdiv double ${dividend.name}, ${f64Lit(shape.divisor)}`);
          const value: LlValue = { name: divided, type: shape.division.type };
          // The operand opposite the division is the neutral literal, so
          // emitting it after the dividend keeps left-to-right evaluation.
          if (shape.division === e.left) preLeft = value;
          else preRight = value;
        }
      }
      const operands = identity
        ? emitBorrowedInputs(host, [e.left, e.right])
        : [preLeft ?? host.emitExpr(e.left), preRight ?? host.emitExpr(e.right)];
      const l = operands[0]!;
      const r = operands[1]!;
      const t = B.tmp();
      // Strict frem has JS's truncating remainder semantics, including
      // signed zero, while exposing constant divisors to LLVM.
      const arith: Record<string, string> = {
        "+": "fadd",
        "-": "fsub",
        "*": "fmul",
        "/": "fdiv",
        "%": "frem",
      };
      const cmp: Record<string, string> = {
        "<": "olt",
        "<=": "ole",
        ">": "ogt",
        ">=": "oge",
        "===": "oeq",
        "!==": "une",
      };
      const bit: Record<string, "and" | "or" | "xor" | "shl" | "ashr" | "lshr"> = {
        "&": "and",
        "|": "or",
        "^": "xor",
        "<<": "shl",
        ">>": "ashr",
        ">>>": "lshr",
      };
      if ((e.op === "===" || e.op === "!==") && e.left.type.kind === "bool") {
        B.line(`${t} = icmp ${e.op === "===" ? "eq" : "ne"} i1 ${l.name}, ${r.name}`);
      } else if (
        (e.op === "===" || e.op === "!==") &&
        e.left.type.kind === "promise" &&
        e.right.type.kind === "promise"
      ) {
        host.declare(`declare zeroext i1 @scr_promise_identity_equal(ptr, ptr)`);
        const equal = e.op === "===" ? t : B.tmp();
        B.line(
          `${equal} = call zeroext i1 @scr_promise_identity_equal(ptr ${l.name}, ptr ${r.name})`,
        );
        if (e.op === "!==") B.line(`${t} = xor i1 ${equal}, true`);
      } else if (
        (e.op === "===" || e.op === "!==") &&
        e.left.type.kind === "func" &&
        e.right.type.kind === "func"
      ) {
        // A signature adapter stands for the function it adapts, so
        // function identity compares the closures' identity roots.
        const equal = e.op === "===" ? t : B.tmp();
        B.line(`${equal} = ${closureIdentityEqual(host, l.name, r.name)}`);
        if (e.op === "!==") B.line(`${t} = xor i1 ${equal}, true`);
      } else if ((e.op === "===" || e.op === "!==") && host.llType(e.left.type) === "ptr") {
        // Reference identity (JS object equality) — closures, arrays,
        // records compared as pointers, exactly the C `==`.
        B.line(`${t} = icmp ${e.op === "===" ? "eq" : "ne"} ptr ${l.name}, ${r.name}`);
      } else if (arith[e.op] !== undefined || cmp[e.op] !== undefined) {
        if (e.left.type.kind !== "f64")
          throw new LlvmUnsupportedError(`bin:${e.op}:${e.left.type.kind}`, e.loc);
        const li = exactInteger(host, l, e.left),
          ri = exactInteger(host, r, e.right);
        if (li && ri) {
          const range = e.op === "%" ? null : integerArithmeticRange(e.op, li.range, ri.range);
          if (range && withinInt32(range) && withinInt32(li.range) && withinInt32(ri.range)) {
            // Int32 operands and result: 32-bit arithmetic that cannot
            // overflow. The nsw flag survives where a truncated 64-bit
            // result would lose it, so LLVM can widen loop counters such
            // as `i = (i + 1) | 0` into 64-bit address arithmetic.
            const result = B.tmp();
            B.line(
              `${result} = ${e.op === "+" ? "add" : e.op === "-" ? "sub" : "mul"} nsw i32 ${narrowInteger(host, li)}, ${narrowInteger(host, ri)}`,
            );
            return int32Number(host, result, range, e.type);
          }
          if (
            range &&
            withinUint32(range) &&
            withinUint32(li.range) &&
            withinUint32(ri.range) &&
            (unsignedShiftArithmetic(e.left) || unsignedShiftArithmetic(e.right))
          ) {
            // A uint32 result built on a `>>>` result, such as
            // `(x >>> 1) + i`: 32-bit arithmetic that cannot wrap. Its double
            // converts from the 32 bits, which vectorizes to three
            // instructions on x86-64 without AVX-512, where the unsigned
            // 64-bit conversion takes six. Sums of counters and literals,
            // such as `i + 1`, keep the 64-bit form, whose conversion LLVM
            // folds with their uses as indexes.
            const result = B.tmp();
            B.line(
              `${result} = ${e.op === "+" ? "add" : e.op === "-" ? "sub" : "mul"} nuw i32 ${narrowInteger(host, li)}, ${narrowInteger(host, ri)}`,
            );
            const number = uint32Number(host, result, range, e.type);
            const wrapped = emitWrappingSum(host, e, l, r, li, ri);
            return wrapped === undefined ? number : { ...number, ...wrapped };
          }
          const left = widenInteger(host, li),
            right = widenInteger(host, ri);
          if (range) {
            const result = B.tmp();
            B.line(
              `${result} = ${e.op === "+" ? "add" : e.op === "-" ? "sub" : "mul"} nsw i64 ${left}, ${right}`,
            );
            const number = integerNumber(host, result, range, e.type);
            const wrapped = emitWrappingSum(host, e, l, r, li, ri);
            return wrapped === undefined ? number : { ...number, ...wrapped };
          }
          if (e.op === "%" && li.range.min >= 0 && ri.range.min > 0) {
            const range = { min: 0, max: Math.min(li.range.max, ri.range.max - 1) };
            if (withinInt32(li.range) && withinInt32(ri.range)) {
              // LLVM does not narrow the i64 remainder of two extended
              // int32s; a 32-bit one takes a shorter magic-number sequence.
              const result = B.tmp();
              B.line(`${result} = urem i32 ${narrowInteger(host, li)}, ${narrowInteger(host, ri)}`);
              return int32Number(host, result, range, e.type);
            }
            const result = B.tmp();
            B.line(`${result} = urem i64 ${left}, ${right}`);
            return integerNumber(host, result, range, e.type);
          }
          if (e.op === "%") {
            const integer = emitSignedIntegerRemainder(host, l, li, ri);
            if (integer) return integer;
          }
          if (cmp[e.op] !== undefined) {
            B.line(`${t} = icmp ${INTEGER_COMPARES[e.op]} i64 ${left}, ${right}`);
            return { name: t, type: e.type };
          }
        }
        if (e.op === "%") {
          const constant = constantDivisor(e.right, ri);
          // Sums, differences and products are usually integers.
          const computed =
            e.left.kind === "bin" && (e.left.op === "+" || e.left.op === "-" || e.left.op === "*");
          const power =
            constant === null ? null : emitPowerOfTwoRemainder(host, l, constant, li, computed);
          if (power) return power;
          // A fractional constant divisor never passes the integer check.
          const checked =
            constant !== null && !Number.isInteger(constant)
              ? null
              : emitCheckedRemainder(host, l, r, li, ri);
          if (checked) return checked;
        }
        if (e.op === "/" && isPowerOfTwoCall(e.right))
          return { name: emitPowerOfTwoQuotient(host, l.name, r.name), type: e.type };
        if (arith[e.op] !== undefined) {
          B.line(`${t} = ${arith[e.op]} double ${l.name}, ${r.name}`);
          const wrapped = emitWrappingSum(host, e, l, r, li, ri);
          // The exact integer beside the double, for index consumers.
          const wideInteger = wideArithmetic(host, e.op, l, li, r, ri);
          // The integer of an exact integer or NaN, for index and loop guards.
          const nan = emitNanArithmetic(host, e, l, r, li, ri);
          const offset = offsetIndex(e, l, r);
          if (wrapped !== undefined || wideInteger || nan || offset) {
            const value: LlValue = { name: t, type: e.type };
            if (nan) Object.assign(value, nan);
            if (wrapped !== undefined) Object.assign(value, wrapped);
            if (wideInteger) value.wideInteger = wideInteger;
            if (offset) value.offsetIndex = offset;
            return value;
          }
        } else {
          // An operand with only a wide view, such as `i + 1` or `2 * i + 1`
          // of a speculated counter: compare the integers when that gives the
          // doubles' result.
          const operands = exactCompareOperands(host, l, li, r, ri);
          if (operands) {
            B.line(`${t} = icmp ${INTEGER_COMPARES[e.op]} i64 ${operands[0]}, ${operands[1]}`);
            return { name: t, type: e.type };
          }
          const nanCoded = emitIntegerOrNaNCompare(host, e, l, li, r, ri);
          if (nanCoded) return { name: nanCoded, type: e.type };
          B.line(`${t} = fcmp ${cmp[e.op]} double ${l.name}, ${r.name}`);
        }
      } else if (bit[e.op] !== undefined) {
        if (e.left.type.kind !== "f64" || e.right.type.kind !== "f64") {
          throw new LlvmUnsupportedError(
            `bin:${e.op}:${e.left.type.kind}:${e.right.type.kind}`,
            e.loc,
          );
        }
        // `x | 0` and the other identity forms over an operand the range
        // analysis proves an int32 (a uint32 for `>>>`) return that operand:
        // the conversion is the identity and ranges exclude -0, so the
        // operand's double is the result bit for bit. Its integer views stay.
        const identity = bitwiseIdentityOperand(e);
        if (identity !== null) {
          const operand = identity === "left" ? e.left : e.right;
          const value = identity === "left" ? l : r;
          const range = host.integerRanges.get(operand);
          if (e.op === ">>>" ? withinUint32(range) : withinInt32(range)) {
            const uint32 = host.emitToUint32(value.name, operand, value.uint32);
            return {
              name: value.name,
              type: e.type,
              uint32,
              ...(value.integer ? { integer: value.integer } : {}),
            };
          }
        }
        const left = host.emitToUint32(l.name, e.left, l.uint32);
        let right = host.emitToUint32(r.name, e.right, r.uint32);
        if (e.op === "<<" || e.op === ">>" || e.op === ">>>") {
          const shift = B.tmp();
          B.line(`${shift} = and i32 ${right}, 31`);
          right = shift;
        }
        const result = B.tmp();
        B.line(`${result} = ${bit[e.op]} i32 ${left}, ${right}`);
        B.line(`${t} = ${e.op === ">>>" ? "uitofp" : "sitofp"} i32 ${result} to double`);
        return { name: t, type: e.type, uint32: result };
      } else {
        if (e.op !== "**") throw new LlvmUnsupportedError(`bin:${e.op}`, e.loc);
        return { name: emitPowF64(host, l.name, r.name, e.right), type: e.type };
      }
      return { name: t, type: e.type };
    }
    case "unary": {
      if (e.type.kind === "i64" || e.type.kind === "u64") return emitNativeIntUnary(host, e);
      if (e.op === "~") markWrappingOperands(host, e.operand);
      const v = host.emitExpr(e.operand);
      const t = B.tmp();
      if (e.op === "-") B.line(`${t} = fneg double ${v.name}`);
      else if (e.op === "!") B.line(`${t} = xor i1 ${v.name}, true`);
      else {
        const value = host.emitToUint32(v.name, e.operand, v.uint32);
        const result = B.tmp();
        B.line(`${result} = xor i32 ${value}, -1`);
        B.line(`${t} = sitofp i32 ${result} to double`);
        return { name: t, type: e.type, uint32: result };
      }
      return { name: t, type: e.type };
    }
    case "incDec": {
      // Expression-position ++/-- over an f64 binding (locals, module
      // globals, capture boxes): read, write ±1, yield old (postfix) or
      // new (prefix).
      const shadow = host.integerLoopBindings.get(e.localId);
      if (shadow !== undefined && host.speculation?.increments?.has(e)) {
        // A proven integer loop's shadow: the loop range holds every value
        // the binding takes, so the step cannot overflow.
        const old = B.tmp();
        const next = B.tmp();
        const number = B.tmp();
        B.line(`${old} = load i64, ptr ${shadow.slot}`);
        B.line(`${next} = ${e.op === "+" ? "add" : "sub"} nsw i64 ${old}, 1`);
        B.line(`store i64 ${next}, ptr ${shadow.slot}`);
        const value = e.prefix ? next : old;
        B.line(`${number} = sitofp i64 ${value} to double`);
        return {
          name: number,
          type: e.type,
          integer: {
            name: value,
            type: "i64",
            signed: true,
            range: shadow.range ?? { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER },
          },
        };
      }
      const b = host.binding(e.localId);
      if (host.int32Locals.has(e.localId)) {
        if (!host.int32LocalWrites.has(e))
          throw new InternalCompilerError(`llvm emitter bug: unproven ++/-- of ${e.localId}`);
        // The written value is proven in the local's range: no wrap.
        const old = B.tmp();
        const next = B.tmp();
        const slot = host.int32LocalSlot(e.localId, b.slot);
        B.line(`${old} = load i32, ptr ${slot}`);
        B.line(`${next} = ${e.op === "+" ? "add" : "sub"} i32 ${old}, 1`);
        B.line(`store i32 ${next}, ptr ${slot}`);
        return host.int32LocalValue(e.localId, e.prefix ? next : old, e.type);
      }
      if (b.kind === "boxed") {
        const box = host.loadBox(b.slot);
        const old = b.local!.tdz
          ? host.tdzBoxRead(box, e.type, b.local!.name)
          : host.boxGet(box, e.type);
        const next = B.tmp();
        B.line(`${next} = ${e.op === "+" ? "fadd" : "fsub"} double ${old}, ${f64Lit(1)}`);
        host.writeBindingBox(box, b.local!, next);
        return { name: e.prefix ? next : old, type: e.type };
      }
      const old = B.tmp();
      const next = B.tmp();
      B.line(`${old} = load double, ptr ${b.slot}`);
      B.line(`${next} = ${e.op === "+" ? "fadd" : "fsub"} double ${old}, ${f64Lit(1)}`);
      B.line(`store double ${next}, ptr ${b.slot}`);
      host.storeIntegerView(e.localId, { name: next, type: e.type });
      return { name: e.prefix ? next : old, type: e.type };
    }
    case "fieldIncDec": {
      // ++/-- over a class FIELD in expression position: one receiver
      // evaluation, read-modify-write, old/new snapshotted — the local
      // form over a field slot. CHECKED-DYNAMIC fields validate the
      // number OUT (dynCheck — the catchable TypeError on non-numbers),
      // compute, and box the result back into the slot; unlink-then-
      // release like fieldSet (exprs.ts's shape).
      const obj = host.emitExpr(e.obj);
      const { ptr } = host.classFieldPtr(obj.name, e.className, e.field);
      if (host.int32Slots.isField(e.className, e.field))
        throw new InternalCompilerError("llvm emitter bug: ++/-- on an int32 field");
      if (e.fieldDyn) {
        const box = B.tmp();
        B.line(`${box} = load ptr, ptr ${ptr}`);
        const helper = host.dyn.dynCheckHelper(e.type);
        const old = B.tmp();
        B.line(`${old} = call double @${helper}(ptr ${box}, ptr null)`);
        host.emitPendingCheck();
        host.emitPublishedFieldGuard(obj.name, e.className, e.field);
        const next = B.tmp();
        B.line(`${next} = ${e.op === "+" ? "fadd" : "fsub"} double ${old}, ${f64Lit(1)}`);
        host.declare(`declare ptr @scr_dyn_new_num(double)`);
        host.declare(`declare void @scr_dyn_release(ptr)`);
        const boxed = B.tmp();
        B.line(`${boxed} = call ptr @scr_dyn_new_num(double ${next})`);
        B.line(`store ptr ${boxed}, ptr ${ptr}`);
        B.line(`call void @scr_dyn_release(ptr ${box})`);
        return { name: e.prefix ? next : old, type: e.type };
      }
      host.emitPublishedFieldGuard(obj.name, e.className, e.field);
      const old = B.tmp();
      const next = B.tmp();
      B.line(`${old} = load double, ptr ${ptr}`);
      B.line(`${next} = ${e.op === "+" ? "fadd" : "fsub"} double ${old}, ${f64Lit(1)}`);
      B.line(`store double ${next}, ptr ${ptr}`);
      return { name: e.prefix ? next : old, type: e.type };
    }
    case "assignExpr": {
      // `x = e` in expression position: the binding takes its OWN
      // reference (retain for ref kinds), the temp stays the yielded
      // value — release the old value before storing the retained value.
      const self = matchStringSelfConcat(e.localId, e.value);
      if (self) return host.emitStringSelfConcatAssign(e.localId, self.left, self.suffix, true);
      const boxedAdd = host.emitBoxedJsSelfAdd(e.localId, e.value);
      if (boxedAdd) return boxedAdd;
      const b = host.binding(e.localId);
      const v = host.emitExpr(e.value);
      if (host.storeInt32Local(e.localId, v, e.value)) return v;
      if (host.storeFloatLocal(e.localId, v, e.value)) return v;
      if (b.kind === "global") host.checkGlobalTdz(e.localId);
      if (b.kind === "boxed") {
        // box_set takes ownership of the passed reference, so hand it a
        // retained copy and keep the temp's own reference for the yield.
        host.writeBindingBox(host.loadBox(b.slot), b.local!, v.name, false, true);
        return v;
      }
      if (isRefCounted(b.type)) {
        const old = B.tmp();
        B.line(`${old} = load ptr, ptr ${b.slot}`);
        if (b.kind === "global") host.releaseHeap(old, b.type);
        else host.releaseFrame(old, b.type);
        B.line(
          `store ptr ${b.kind === "global" ? host.retainHeap(v.name, v.type) : host.retainFrame(v.name, v.type)}, ptr ${b.slot}`,
        );
      } else {
        B.line(`store ${host.llType(b.type)} ${v.name}, ptr ${b.slot}`);
        host.storeIntegerView(e.localId, v, e.value);
      }
      return v;
    }
    case "seqExpr": {
      // Statements mid-expression: each emits in place (its own frame,
      // exactly statement position); the result is an ordinary temp of
      // the current frame. No jump can leave the expression's region. A
      // statement can still end the block (a call that always throws):
      // what follows then emits in a block with no predecessors, so every
      // value it reads is defined there, and LLVM deletes it.
      for (const s of e.stmts) {
        if (host.B.isTerminated()) host.B.startBlock(host.B.newLabel("seq.dead"));
        host.emitStmt(s);
      }
      if (host.B.isTerminated()) host.B.startBlock(host.B.newLabel("seq.dead"));
      return host.emitExpr(e.result);
    }
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** The immortal template of a regex literal: one static per (pattern,
 * flags) pair. Pattern/flags strings intern NOW (the literal table is still
 * open — the runtime ABI's regex-literal discipline). */
export function regexLiteralTemplate(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "regexLit" },
): string {
  const key = `${e.flags}/${e.pattern}`;
  let re = host.regexInstances.get(key);
  if (!re) {
    re = {
      sym: host.contentSymbol("sc_re_", key),
      src: host.internLiteral(e.pattern),
      fl: host.internLiteral(e.flags),
      pattern: e.pattern,
      flags: e.flags,
    };
    host.regexInstances.set(key, re);
  }
  host.journal?.entry("regex", key, re);
  return `@${re.sym}`;
}

/** The build-time replacer of a global substitution of regex literal `e`
 * with the literal `replacement` (regex-matchers.ts), registered on first
 * use. */
export function regexLiteralReplacer(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "regexLit" },
  replacement: string,
): string {
  const key = `${e.flags}/${e.pattern}\0${replacement}`;
  let rr = host.regexReplacers.get(key);
  if (!rr) {
    rr = {
      sym: host.contentSymbol("sc_rr_", key),
      pattern: e.pattern,
      flags: e.flags,
      replacement,
    };
    host.regexReplacers.set(key, rr);
  }
  host.journal?.entry("regexReplacer", key, rr);
  return `@${rr.sym}`;
}

/** A string equality or comparison between `s.charAt(i)` and a literal of
 * exactly one UTF-16 code unit: the charAt call, the unit, and whether the
 * charAt is the left operand. */
function charAtUnitTest(
  e: ExprOf<"strEq" | "strCmp">,
): { charAt: ExprOf<"strIntrinsic">; code: number; left: boolean } | null {
  let text: string;
  let other: IrExpr;
  if (e.right.kind === "strLit") {
    text = e.right.value;
    other = e.left;
  } else if (e.left.kind === "strLit") {
    text = e.left.value;
    other = e.right;
  } else {
    return null;
  }
  if (text.length !== 1) return null;
  if (other.kind !== "strIntrinsic" || other.method !== "charAt" || other.args.length !== 1)
    return null;
  return { charAt: other, code: text.charCodeAt(0), left: other === e.left };
}

/** The fcmp predicate of `s.charAt(i) op "c"` on the code unit (or of
 * `"c" op s.charAt(i)` when `charAtLeft` is false). A one-unit string
 * compares as its unit; an index out of range reads "", which is below
 * every one-unit literal, and its unit read is NaN, which the unordered
 * predicates count as below. */
function charAtUnitPredicate(op: IrStrCmpOp, charAtLeft: boolean): string {
  const flipped = charAtLeft ? op : ({ "<": ">", "<=": ">=", ">": "<", ">=": "<=" } as const)[op];
  return { "<": "ult", "<=": "ule", ">": "ogt", ">=": "oge" }[flipped];
}

export function emitStringExpr(
  host: LlvmEmitterContext,
  e: ExprOf<
    | "strConcat"
    | "strEq"
    | "strCmp"
    | "toString"
    | "strIntrinsic"
    | "regexLit"
    | "templateStrings"
    | "regexIntrinsic"
  >,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "strConcat": {
      if (
        e.left.kind === "strConcat" ||
        e.right.kind === "strConcat" ||
        numberPart(e.left) !== null
      ) {
        return emitStringParts(host, stringParts(e));
      }
      // Concat may append to a uniquely owned left temporary. A retained
      // read protects an existing binding from that in-place operation.
      const number = numberPart(e.right);
      if (number !== null && e.left.kind === "strLit") {
        const pooled = emitSmallIntStringTable(host, e.left.value, number);
        if (pooled !== null) return pooled;
      }
      const l = host.emitExpr(e.left);
      if (number !== null) {
        // The number is formatted into the result, not a temporary string.
        const x = host.emitExpr(number);
        host.declare(`declare ptr @scr_str_concat_f64(ptr, double)`);
        if (x.type.kind === "i64" || x.type.kind === "u64") {
          const signed = x.type.kind === "i64";
          const fits = emitIntFitsExactF64(host, x);
          const lfast = B.newLabel("iconcat2.f"),
            lslow = B.newLabel("iconcat2.s"),
            ljoin = B.newLabel("iconcat2.j");
          B.condBr(fits, lfast, lslow);
          B.startBlock(lfast);
          const d = B.tmp(),
            fast = B.tmp();
          B.line(`${d} = ${signed ? "sitofp" : "uitofp"} i64 ${x.name} to double`);
          B.line(`${fast} = call ptr @scr_str_concat_f64(ptr ${l.name}, double ${d})`);
          B.br(ljoin);
          B.startBlock(lslow);
          const helper = signed ? "scr_i64_to_str" : "scr_u64_to_str";
          host.declare(`declare ptr @${helper}(i64, i64)`);
          host.declare(`declare ptr @scr_str_concat(ptr, ptr)`);
          const formatted = B.tmp(),
            slow = B.tmp();
          B.line(`${formatted} = call ptr @${helper}(i64 ${x.name}, i64 10) cold`);
          B.line(`${slow} = call ptr @scr_str_concat(ptr ${l.name}, ptr ${formatted}) cold`);
          B.br(ljoin);
          B.startBlock(ljoin);
          const ownedTemp = B.tmp(),
            t = B.tmp();
          B.line(`${ownedTemp} = phi ptr [ null, %${lfast} ], [ ${formatted}, %${lslow} ]`);
          host.own({ name: ownedTemp, type: e.type });
          B.line(`${t} = phi ptr [ ${fast}, %${lfast} ], [ ${slow}, %${lslow} ]`);
          return host.own({ name: t, type: e.type });
        }
        const t = B.tmp();
        B.line(`${t} = call ptr @scr_str_concat_f64(ptr ${l.name}, double ${x.name})`);
        return host.own({ name: t, type: e.type });
      }
      const [r] = emitStringInputs(host, [e.right]);
      host.declare(`declare ptr @scr_str_concat(ptr, ptr)`);
      const t = B.tmp();
      B.line(`${t} = call ptr @scr_str_concat(ptr ${l.name}, ptr ${r!.name})`);
      return host.own({ name: t, type: e.type });
    }
    case "strEq": {
      // `s.charAt(i) === "c"` (and `s[i]`, which lowers to charAt) for a
      // one-unit literal compares the code unit: charCodeAt converts the
      // index the same way, and an index out of range answers NaN, which
      // equals no unit, as "" equals no one-unit literal.
      const unit = charAtUnitTest(e);
      if (unit !== null) {
        const code = host.emitExpr(charAtUnitRead(host, unit.charAt));
        const t = B.tmp();
        B.line(
          `${t} = fcmp ${e.negated ? "une" : "oeq"} double ${code.name}, ${f64Lit(unit.code)}`,
        );
        return { name: t, type: e.type };
      }
      const [l, r] = emitStringInputs(host, [e.left, e.right]);
      const eq = B.tmp();
      // A literal side compares its length and bytes inline.
      const literal =
        e.right.kind === "strLit"
          ? { text: e.right.value, other: l! }
          : e.left.kind === "strLit"
            ? { text: e.left.value, other: r! }
            : null;
      if (literal !== null) {
        B.line(
          `${eq} = call zeroext i1 ${host.literalEquals(literal.text)}(ptr ${literal.other.name})`,
        );
      } else {
        host.declare(`declare zeroext i1 @scr_str_eq(ptr, ptr)`);
        B.line(`${eq} = call zeroext i1 @sc_str_eq(ptr ${l!.name}, ptr ${r!.name})`);
      }
      if (!e.negated) return { name: eq, type: e.type };
      const t = B.tmp();
      B.line(`${t} = xor i1 ${eq}, true`);
      return { name: t, type: e.type };
    }
    case "strCmp": {
      // `s.charAt(i) < "c"` (and `s[i]`) for a one-unit literal compares
      // the code unit, as the equality above does.
      const unit = charAtUnitTest(e);
      if (unit !== null) {
        const code = host.emitExpr(charAtUnitRead(host, unit.charAt));
        const t = B.tmp();
        B.line(
          `${t} = fcmp ${charAtUnitPredicate(e.op, unit.left)} double ${code.name}, ${f64Lit(unit.code)}`,
        );
        return { name: t, type: e.type };
      }
      const [l, r] = emitStringInputs(host, [e.left, e.right]);
      const fn = "scr_str_cmp_u16";
      host.declare(`declare i32 @${fn}(ptr, ptr)`);
      const c = B.tmp();
      const t = B.tmp();
      const pred = { "<": "slt", "<=": "sle", ">": "sgt", ">=": "sge" }[e.op];
      // Identity short-circuits through the inlined sc_ wrapper (helperDefs).
      B.line(`${c} = call i32 @${fn.replace(/^scr_/, "sc_")}(ptr ${l!.name}, ptr ${r!.name})`);
      B.line(`${t} = icmp ${pred} i32 ${c}, 0`);
      return { name: t, type: e.type };
    }
    case "toString": {
      if (e.operand.type.kind === "f64") {
        const pooled = emitSmallIntStringTable(host, "", e.operand);
        if (pooled !== null) return pooled;
      }
      const v =
        e.operand.type.kind === "union"
          ? host.emitReadReceiver(e.operand)
          : host.emitExpr(e.operand);
      if (v.type.kind === "union") {
        // The ARM value's ToString: an inline tag switch (unit arms are
        // interned literals, string arms retain the payload, f64/bool
        // arms format — the C per-union helper at the use site). Ref
        // arms never arrive (the frontend fences those).
        const def = host.unionsById.get(v.type.unionId);
        if (!def)
          throw new InternalCompilerError(
            `llvm emitter bug: ToString of unknown union ${v.type.unionId}`,
          );
        const slot = B.slot();
        B.entryAllocas.push(`${slot} = alloca ptr`);
        const join = B.newLabel("us.j");
        host.unionTagSwitch(v.name, def, (arm) => {
          switch (arm.kind) {
            case "undefinedT":
            case "nullT": {
              const lit = host.internLiteral(arm.kind === "undefinedT" ? "undefined" : "null");
              B.line(`store ptr ${host.retainFrame(lit, e.type)}, ptr ${slot}`);
              break;
            }
            case "string":
              B.line(
                `store ptr ${host.retainFrame(host.unionPeek(v.name, def.id), e.type)}, ptr ${slot}`,
              );
              break;
            case "f64": {
              const x = host.unionGetF64(v.name);
              const r = B.tmp();
              host.declare(`declare ptr @scr_f64_to_scrstr(double)`);
              B.line(`${r} = call ptr @scr_f64_to_scrstr(double ${x})`);
              B.line(`store ptr ${r}, ptr ${slot}`);
              break;
            }
            case "bool": {
              const x = host.unionGetBool(v.name);
              const r = B.tmp();
              host.declare(`declare ptr @scr_bool_to_scrstr(i1 zeroext)`);
              B.line(`${r} = call ptr @scr_bool_to_scrstr(i1 zeroext ${x})`);
              B.line(`store ptr ${r}, ptr ${slot}`);
              break;
            }
            case "bigint": {
              const p = host.unionPeek(v.name, def.id);
              const r = B.tmp();
              host.declare(`declare ptr @scr_bigint_to_string(ptr, double)`);
              B.line(`${r} = call ptr @scr_bigint_to_string(ptr ${p}, double ${f64Lit(10)})`);
              B.line(`store ptr ${r}, ptr ${slot}`);
              break;
            }
            case "bytes": {
              // Buffer.toString() IS the utf8 decode (Node's default
              // encoding) — the `Buffer | string` chunk idiom.
              const enc = host.internLiteral("utf8");
              const p = host.unionPeek(v.name, def.id);
              const r = B.tmp();
              host.declare(`declare ptr @scr_bytes_to_str(ptr, ptr)`);
              B.line(`${r} = call ptr @scr_bytes_to_str(ptr ${p}, ptr ${enc})`);
              B.line(`store ptr ${r}, ptr ${slot}`);
              break;
            }
            default:
              throw new LlvmUnsupportedError(`toString:union:${arm.kind}`, e.loc);
          }
          B.br(join);
        });
        B.startBlock(join);
        const t = B.tmp();
        B.line(`${t} = load ptr, ptr ${slot}`);
        const result = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return result;
      }
      if (v.type.kind === "record") {
        // String(record) / `${record}`: Object.prototype.toString's
        // constant — the interned literal, retained like a strLit. A
        // TextEncoder or TextDecoder answers its Symbol.toStringTag.
        const codec = recordTextCodecClass(host.recordShape(v.type.shapeId));
        const sym = host.internLiteral(`[object ${codec ?? "Object"}]`);
        return host.own({ name: host.retainFrame(sym, e.type), type: e.type });
      }
      if (v.type.kind === "caught") {
        // String(e) / `${e}` on a catch binding: JS's String() over the
        // snapshot (scr_caught_to_string — borrows the box, +1 result).
        host.declare(`declare ptr @scr_caught_to_string(ptr)`);
        const t = B.tmp();
        B.line(`${t} = call ptr @scr_caught_to_string(ptr ${v.name})`);
        const result = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return result;
      }
      if (v.type.kind === "dyn") {
        // String(unknown): dispatch over the dyn kind (dyn.ts's sc_ds —
        // Node's String() incl. arrays-join and "[object Object]").
        const helper = host.dyn.dynToStrHelper();
        const t = B.tmp();
        B.line(`${t} = call ptr @${helper}(ptr ${v.name})`);
        const result = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return result;
      }
      const t = B.tmp();
      if (v.type.kind === "f64") {
        host.declare(`declare ptr @scr_f64_to_scrstr(double)`);
        B.line(`${t} = call ptr @scr_f64_to_scrstr(double ${v.name})`);
      } else if (v.type.kind === "bool") {
        host.declare(`declare ptr @scr_bool_to_scrstr(i1 zeroext)`);
        B.line(`${t} = call ptr @scr_bool_to_scrstr(i1 zeroext ${v.name})`);
      } else {
        throw new LlvmUnsupportedError(`toString:${v.type.kind}`, e.loc);
      }
      return host.own({ name: t, type: e.type });
    }
    case "strIntrinsic":
      return host.emitStrIntrinsic(e);
    case "regexLit": {
      // Each evaluation is a fresh RegExp over the site's shared template
      // (compiled bytecode and matcher); the +1 result is owned.
      const template = regexLiteralTemplate(host, e);
      host.declare("declare ptr @scr_regex_literal(ptr)");
      const value = B.tmp();
      B.line(`${value} = call ptr @scr_regex_literal(ptr ${template})`);
      return host.own({ name: value, type: e.type });
    }
    case "templateStrings": {
      // One immortal static string array per template SITE (the key);
      // the +1 retain is a no-op on immortals. Cooked strings intern
      // NOW (the literal table is still open).
      let inst = host.templateStringsInstances.get(e.key);
      if (!inst) {
        inst = {
          sym: host.contentSymbol("sc_tsa_", e.key),
          slots: e.cooked.map((s) => host.internLiteral(s)),
        };
        host.templateStringsInstances.set(e.key, inst);
      }
      host.journal?.entry("templateStrings", e.key, inst);
      if (!host.compactRegion)
        return host.own({ name: host.retainFrame(`@${inst.sym}`, e.type), type: e.type });
      // Class fields may hold the array as a 32-bit reference, which reaches
      // only the allocator's window: the site uses a heap copy of the
      // header, made on first use (scr_arr_window_header).
      host.declare("declare ptr @scr_arr_window_header(ptr, ptr)");
      host.declare("declare i1 @llvm.expect.i1(i1, i1)");
      const known = B.tmp(),
        missing = B.tmp(),
        likely = B.tmp(),
        made = B.tmp(),
        header = B.tmp();
      const from = B.currentLabel(),
        makeL = B.newLabel("tsa.make"),
        doneL = B.newLabel("tsa.done");
      B.line(`${known} = load atomic ptr, ptr @${inst.sym}_win acquire, align 8`);
      B.line(`${missing} = icmp eq ptr ${known}, null`);
      B.line(`${likely} = call i1 @llvm.expect.i1(i1 ${missing}, i1 false)`);
      B.line(`br i1 ${likely}, label %${makeL}, label %${doneL}`);
      B.startBlock(makeL);
      B.line(`${made} = call ptr @scr_arr_window_header(ptr @${inst.sym}, ptr @${inst.sym}_win)`);
      B.line(`br label %${doneL}`);
      B.startBlock(doneL);
      B.line(`${header} = phi ptr [ ${known}, %${from} ], [ ${made}, %${makeL} ]`);
      return host.own({ name: host.retainFrame(header, e.type), type: e.type });
    }
    case "regexIntrinsic":
      return host.emitRegexIntrinsic(e);
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** scr_arr_reserve_len reserves dense storage only up to this many slots
 * (SCR_ARR_DENSE_LIMIT, scr_array.c). */
const RESERVE_LIMIT = 2 ** 20;

/** Elements the inline slots of a small array construction
 * (scr_arr_new_small, scr_arr_new_ops_small) hold at least
 * (SCR_ARR_SMALL_SLOTS, scr_array.c). */
const SMALL_ARRAY_SLOTS = 3;

/** How many values of an array literal one scr_arr_push_many call takes
 * from the frame's buffer. */
const LITERAL_BATCH = 64;

/** The capacity scr_arr_reserve_len would reserve for `length` on an empty
 * array: the length truncated when it is at least 1 and at most
 * RESERVE_LIMIT, else 0. */
function reservedCapacity(host: LlvmEmitterContext, length: IrExpr): string {
  const B = host.B;
  const n = host.emitExpr(length);
  const atLeastOne = B.tmp(),
    withinLimit = B.tmp(),
    reserves = B.tmp(),
    slots = B.tmp(),
    capacity = B.tmp();
  B.line(`${atLeastOne} = fcmp oge double ${n.name}, ${f64Lit(1)}`);
  B.line(`${withinLimit} = fcmp ole double ${n.name}, ${f64Lit(RESERVE_LIMIT)}`);
  B.line(`${reserves} = and i1 ${atLeastOne}, ${withinLimit}`);
  B.line(`${slots} = select i1 ${reserves}, double ${n.name}, double ${f64Lit(0)}`);
  B.line(`${capacity} = fptoui double ${slots} to ${host.sizeType}`);
  return capacity;
}

/** The value of a numeric literal expression, negated forms included, or
 * null for any other expression. */
function numericLiteral(expr: IrExpr): number | null {
  if (expr.kind === "numLit") return expr.value;
  if (expr.kind === "unary" && expr.op === "-") {
    const value = numericLiteral(expr.operand);
    return value === null ? null : -value;
  }
  return null;
}

/** A block of immortal string literals, one per distinct string of `values`
 * in first-use order, and the byte offset of each value's literal in it.
 * Every literal has the layout of the module's interned ones: the immortal
 * reference count, the byte length and the capacity word (literalCapWord),
 * each a little-endian word of the target, then the bytes and a NUL, padded
 * to a word. */
function literalBlock(
  values: readonly string[],
  size: string,
): { bytes: Uint8Array; offsets: number[] } {
  const word = size === "i64" ? 8 : 4;
  const placed = new Map<string, number>();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  for (const text of values) {
    let at = placed.get(text);
    if (at === undefined) {
      at = length;
      placed.set(text, at);
      const bytes = wtf8Bytes(text);
      const cap = BigInt(word === 8 ? literalCapWord(bytes) : literalCapWord32(bytes));
      const literal = new Uint8Array(Math.ceil((3 * word + bytes.length + 1) / word) * word);
      const words = [-1n, BigInt(bytes.length), cap];
      for (let w = 0; w < 3; w++) {
        const bits = BigInt.asUintN(word * 8, words[w]!);
        for (let b = 0; b < word; b++)
          literal[w * word + b] = Number((bits >> BigInt(8 * b)) & 0xffn);
      }
      literal.set(bytes, 3 * word);
      parts.push(literal);
      length += literal.length;
    }
    offsets.push(at);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return { bytes, offsets };
}

/** The values of the number literals from `elems[start]` up to the next
 * element that is not one, when there are more of them than one batch of
 * array values holds (emitArrayValues stores up to 64 and makes one call);
 * null for a shorter run, which keeps the batch. */
function numberRun(
  elems: readonly IrExpr[],
  start: number,
  spreads: ReadonlySet<number>,
): number[] | null {
  const values: number[] = [];
  for (let i = start; i < elems.length && !spreads.has(i); i++) {
    const value = numericLiteral(elems[i]!);
    if (value === null) break;
    values.push(value);
  }
  return values.length > LITERAL_BATCH ? values : null;
}

/** The elements of `e` when they are all numeric literals whose storage is
 * the literal's data: for an int32 array each an exact int32 that is not -0
 * (the values its slots hold). */
function constantElementData(e: ExprOf<"arrayLit">, acc: ArrayAccess): number[] | null {
  if (acc !== "i32" && acc !== "f64") return null;
  const values: number[] = [];
  for (const elem of e.elems) {
    const value = numericLiteral(elem);
    if (value === null) return null;
    if (acc === "i32") {
      if (!Number.isInteger(value)) return null;
      if (value < INT32_RANGE.min || value > INT32_RANGE.max) return null;
      if (Object.is(value, -0)) return null;
    }
    values.push(value);
  }
  return values;
}

/** Fills the slots of an array this expression just constructed, with the
 * length and hole-free bound the runtime's own fill of a fresh array sets:
 * scr_arr_push_many without its stack buffer, call, and checks. A reference
 * slot is 8 bytes wide on every target, so a 32-bit one stores the address
 * zero-extended. */
function emitLiteralStore(
  host: LlvmEmitterContext,
  arr: string,
  acc: ArrayAccess,
  values: readonly LlValue[],
): void {
  const B = host.B;
  const size = host.sizeType;
  const header = (field: number): string => {
    const ptr = B.tmp();
    B.line(`${ptr} = getelementptr inbounds %ScrArr, ptr ${arr}, i32 0, i32 ${field}`);
    host.markMemoryPointer(ptr, "array:header");
    return ptr;
  };
  const dataPtr = header(SCR_ARR_FIELD.data);
  const data = B.tmp();
  B.line(`${data} = load ptr, ptr ${dataPtr}${host.fieldAliasAttachment(dataPtr)}`);
  const wideRef = acc === "ref" && size === "i32";
  const ty =
    acc === "f64"
      ? "double"
      : acc === "bool"
        ? "i8"
        : acc === "i64"
          ? "i64"
          : wideRef
            ? "i64"
            : "ptr";
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!.name;
    let stored = value;
    if (acc === "bool") {
      stored = B.tmp();
      B.line(`${stored} = zext i1 ${value} to i8`);
    } else if (wideRef) {
      stored = B.tmp();
      B.line(`${stored} = ptrtoint ptr ${value} to i64`);
    }
    const ptr = B.tmp();
    B.line(`${ptr} = getelementptr inbounds ${ty}, ptr ${data}, ${size} ${i}`);
    host.markMemoryPointer(ptr, "array:elements");
    B.line(`store ${ty} ${stored}, ptr ${ptr}${host.fieldAliasAttachment(ptr)}`);
  }
  const len = String(values.length);
  for (const field of [SCR_ARR_FIELD.len, SCR_ARR_FIELD.filled]) {
    const ptr = header(field);
    storeArrCount(host, len, ptr, host.fieldAliasAttachment(ptr));
  }
}

export function emitContainerExpr(
  host: LlvmEmitterContext,
  e: ExprOf<
    | "arrayLit"
    | "arrayNewLen"
    | "arrayGet"
    | "arrayHas"
    | "arrayState"
    | "constCell"
    | "arrIntrinsic"
    | "bytesNew"
    | "bytesIntrinsic"
    | "mapNew"
    | "mapIntrinsic"
    | "setIntrinsic"
    | "setNew"
  >,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "constCell": {
      // The index is the counter of the loop that builds the rows
      // (ir/literal-tables.ts): an integer below the column's length.
      const index = host.emitExpr(e.index);
      const size = host.sizeType;
      const integer = index.integer;
      let row: string;
      if (integer !== undefined && integer.type === size) row = integer.name;
      else {
        row = B.tmp();
        if (integer === undefined) B.line(`${row} = fptoui double ${index.name} to ${size}`);
        else
          B.line(
            `${row} = ${integer.type === "i32" ? "zext" : "trunc"} ${integer.type} ${integer.name} to ${size}`,
          );
      }
      const cell = (n: number, type: string, column: string): string => {
        const slot = B.tmp();
        const value = B.tmp();
        B.line(
          `${slot} = getelementptr inbounds [${n} x ${type}], ptr ${column}, ${size} 0, ${size} ${row}`,
        );
        B.line(`${value} = load ${type}, ptr ${slot}`);
        return value;
      };
      if (e.strings === undefined) {
        const numbers = (e.numbers ?? []).map((v) => `double ${f64Lit(v)}`);
        const n = numbers.length;
        const column = host.imageData(`internal constant [${n} x double] [${numbers.join(", ")}]`);
        return { name: cell(n, "double", column), type: e.type };
      }
      // Strings: the column is the offset of each row's literal in a block
      // of immortal literals laid out as the module's own (emit-module.ts),
      // one per distinct string. Offsets need no relocation, which a column
      // of pointers would need per row.
      const block = literalBlock(e.strings, size);
      const n = block.offsets.length;
      const offset = cell(
        n,
        "i32",
        host.imageData(
          `internal constant [${n} x i32] [${block.offsets.map((o) => `i32 ${o}`).join(", ")}]`,
        ),
      );
      const literals = host.imageData(
        `internal global [${block.bytes.length} x i8] c"${llvmBytes(block.bytes, false)}", align 8`,
      );
      const wide = size === "i64" ? B.tmp() : offset;
      if (size === "i64") B.line(`${wide} = zext i32 ${offset} to i64`);
      const literal = B.tmp();
      B.line(`${literal} = getelementptr inbounds i8, ptr ${literals}, ${size} ${wide}`);
      host.markImmortal({ name: literal, type: e.type });
      return host.own({ name: host.retainFrame(literal, e.type), type: e.type });
    }
    case "arrayLit": {
      // Batch adjacent plain elements. Spread boundaries flush the batch
      // so every source is copied before later expressions can mutate it.
      // The fresh array and pending values stay owned across evaluation.
      if (e.type.kind !== "array")
        throw new InternalCompilerError("llvm emitter bug: arrayLit of non-array type");
      const elem = e.type.elem;
      const arr = B.tmp();
      const small = host.appendedArrayLiterals.has(e);
      const spreadSet = new Set(e.spreads ?? []);
      // A module-level table of numeric literals that the IR proves is only
      // read (ir/constant-tables.ts): its header and element data both go in
      // the program image, so the program neither allocates nor copies the
      // array. A literal whose length is set right after construction keeps
      // the ordinary path.
      if (host.staticArrayTables.has(e) && !host.reservedArrayLengths.has(e)) {
        const acc = host.int32Allocations.has(e) ? "i32" : elemAccess(elem);
        const values = constantElementData(e, acc);
        if (values !== null) {
          // The header is written in the image with the rest of the table
          // (emit-module.ts): initialization stores nothing, so threads that
          // share the image never race on it. The array is immortal
          // (`rc == SIZE_MAX`), so releasing the value is a no-op.
          const { header } = host.staticArrayData(e, values, acc === "i32" ? "i32" : "double");
          return host.own({ name: header, type: e.type });
        }
      }
      // With spreads, storage starts at the plain elements before the first
      // spread, and each spread reserves exactly its source's length plus
      // the plain elements up to the next one (scr_arr_reserve_spread).
      const firstSpread = e.elems.findIndex((_, i) => spreadSet.has(i));
      const capacity = small ? 0 : (e.capacity ?? (firstSpread < 0 ? e.elems.length : firstSpread));
      // An int32 array's allocation (ir/int32-arrays.ts) constructs
      // SCR_ELEM_I32 storage; its elements are proven int32s. The empty
      // temporary of a fill that allocates an int32 array with checked
      // stores takes SCR_ELEM_I32 storage when the fill's length (which
      // evaluates without effects) is at least CHECKED_INT32_MIN_LENGTH, and
      // SCR_ELEM_F64 storage otherwise.
      const fillLength = host.checkedAllocations.get(e);
      if (fillLength !== undefined && e.elems.length === 0) {
        const length = host.emitExpr(fillLength);
        const long = B.tmp(),
          kind = B.tmp();
        B.line(`${long} = fcmp oge double ${length.name}, ${f64Lit(CHECKED_INT32_MIN_LENGTH)}`);
        B.line(`${kind} = select i1 ${long}, i32 ${SCR_ELEM_I32}, i32 0`);
        host.declare(
          small
            ? `declare ptr @scr_arr_new_small(i32)`
            : `declare ptr @scr_arr_new(i32, ${host.sizeType})`,
        );
        B.line(
          small
            ? `${arr} = call ptr @scr_arr_new_small(i32 ${kind})`
            : `${arr} = call ptr @scr_arr_new(i32 ${kind}, ${host.sizeType} ${capacity})`,
        );
        return host.own({ name: arr, type: e.type });
      }
      const int32 = host.int32Allocations.has(e);
      if (int32) {
        host.declare(
          small
            ? `declare ptr @scr_arr_new_small(i32)`
            : `declare ptr @scr_arr_new(i32, ${host.sizeType})`,
        );
        B.line(
          small
            ? `${arr} = call ptr @scr_arr_new_small(i32 ${SCR_ELEM_I32})`
            : `${arr} = call ptr @scr_arr_new(i32 ${SCR_ELEM_I32}, ${host.sizeType} ${capacity})`,
        );
      } else {
        const hint = host.reservedArrayLengths.get(e);
        if (hint !== undefined) {
          host.reservedArrayLengths.delete(e);
          host.consumedReserves.add(hint);
          const capacity = reservedCapacity(host, hint.length);
          // The small construction's inline slots hold at least
          // SMALL_ARRAY_SLOTS elements; larger capacities are sized.
          const fits = B.tmp(),
            smallArr = B.tmp(),
            sizedArr = B.tmp();
          const smallLabel = B.newLabel("arr.cap.small"),
            sizedLabel = B.newLabel("arr.cap.sized"),
            joined = B.newLabel("arr.cap.j");
          B.line(`${fits} = icmp ule ${host.sizeType} ${capacity}, ${SMALL_ARRAY_SLOTS}`);
          B.condBr(fits, smallLabel, sizedLabel);
          B.startBlock(smallLabel);
          B.line(`${smallArr} = ${arrNewCall(host.shapeHost, elem, "0", true, host.arenaSite(e))}`);
          B.br(joined);
          B.startBlock(sizedLabel);
          B.line(
            `${sizedArr} = ${arrNewCall(host.shapeHost, elem, capacity, false, host.arenaSite(e))}`,
          );
          B.br(joined);
          B.startBlock(joined);
          B.line(
            `${arr} = phi ptr [ ${smallArr}, %${smallLabel} ], [ ${sizedArr}, %${sizedLabel} ]`,
          );
        } else
          B.line(
            `${arr} = ${arrNewCall(host.shapeHost, elem, String(capacity), small, host.arenaSite(e))}`,
          );
      }
      const out = host.own({ name: arr, type: e.type });
      const acc: ArrayAccess = int32 ? "i32" : elemAccess(elem);
      // A literal whose slots the construction already reserved (no spreads,
      // and a capacity that covers every element) is filled in place: the
      // array is fresh, so it has no states, and scr_arr_new* keeps a known
      // count of slots inline or sizes for it.
      if (
        !small &&
        firstSpread < 0 &&
        e.elems.length > 0 &&
        e.elems.length <= LITERAL_BATCH &&
        acc !== "i32" &&
        (e.capacity === undefined || e.capacity >= e.elems.length) &&
        (acc !== "ref" || host.compactArrayElem?.(elem) !== true)
      ) {
        const values = e.elems.map((el) => host.emitExpr(el));
        if (acc === "ref") values.forEach((value) => host.toHeap(value));
        emitLiteralStore(host, arr, acc, values);
        return out;
      }
      let pending: LlValue[] = [];
      let buffer: string | undefined;
      const flush = (): void => {
        if (pending.length > 1 && buffer === undefined) {
          buffer = B.tmp();
          B.entryAllocas.push(
            `${buffer} = alloca [${Math.min(e.elems.length, LITERAL_BATCH)} x i64]`,
          );
        }
        if (pending.length > 0) emitArrayValues(host, arr, acc, elem, pending, false, buffer);
        pending = [];
      };
      for (let i = 0; i < e.elems.length; i++) {
        const el = e.elems[i]!;
        if (spreadSet.has(i)) {
          flush();
          const v = host.emitExpr(el);
          let plain = 0;
          for (let j = i + 1; j < e.elems.length && !spreadSet.has(j); j++) plain++;
          host.declare(`declare void @scr_arr_reserve_spread(ptr, ptr, ${host.sizeType})`);
          B.line(
            `call void @scr_arr_reserve_spread(ptr ${arr}, ptr ${v.name}, ${host.sizeType} ${plain})`,
          );
          // A literal with spreads is never an int32 allocation.
          emitRetargetedTransferCheck(host, v.name, v.type, elem);
          host.emitArrayCopyLoop(arr, v.name, runtimeAccess(acc));
          continue;
        }
        // A run of number literals too long for one batch is appended from
        // the program image in one call: the slots are the same double bits
        // the batches store, so the array is the one the batches build.
        const run = acc === "f64" || acc === "i32" ? numberRun(e.elems, i, spreadSet) : null;
        if (run !== null) {
          flush();
          const data = host.imageData(
            `internal constant [${run.length} x double] [${run.map((v) => `double ${f64Lit(v)}`).join(", ")}], align 8`,
          );
          host.declare(`declare double @scr_arr_push_many(ptr, ${host.sizeType}, ptr)`);
          B.line(
            `${B.tmp()} = call double @scr_arr_push_many(ptr ${arr}, ${host.sizeType} ${run.length}, ptr ${data})`,
          );
          i += run.length - 1;
          continue;
        }
        pending.push(host.emitExpr(el));
        if (pending.length === LITERAL_BATCH) flush();
      }
      flush();
      return out;
    }
    case "arrayNewLen": {
      // Mapper-less Array.from({ length: n }): a length-n array of
      // ABSENT slots — the interned undefined arm for unions carrying
      // one (immortal: pushing owes no retain), NULL for every other ref
      // element kind. The `i <= n - 1` bound is ToLength for the lengths
      // that terminate: fractions truncate, negative/NaN → empty.
      if (e.type.kind !== "array")
        throw new InternalCompilerError("llvm emitter bug: arrayNewLen of non-array type");
      const elem = e.type.elem;
      const n = host.emitExpr(e.length);
      const arr = B.tmp();
      B.line(`${arr} = ${arrNewCall(host.shapeHost, elem, "0")}`);
      host.declare(`declare void @scr_arr_reserve_len(ptr, double)`);
      const acc = elemAccess(elem);
      let fill =
        acc === "f64" ? f64Lit(0) : acc === "bool" ? "false" : acc === "i64" ? "0" : "null";
      if (elem.kind === "union") {
        const tag = undefinedArmTag(elem, host.unionsById);
        if (tag >= 0) fill = host.unitInstanceRef(elem.unionId, tag);
      }
      if (n.type.kind === "i64" || n.type.kind === "u64") {
        const nF64 = B.tmp();
        B.line(`${nF64} = ${n.type.kind === "i64" ? "sitofp" : "uitofp"} i64 ${n.name} to double`);
        B.line(`call void @scr_arr_reserve_len(ptr ${arr}, double ${nF64})`);
        const out = host.own({ name: arr, type: e.type });
        const iSlot = B.slot();
        B.entryAllocas.push(`${iSlot} = alloca i64`);
        B.line(`store i64 0, ptr ${iSlot}`);
        const condLbl = B.newLabel("arr.newlen.cond"),
          bodyLbl = B.newLabel("arr.newlen.body"),
          doneLbl = B.newLabel("arr.newlen.done");
        B.br(condLbl);
        B.startBlock(condLbl);
        const cur = B.tmp(),
          more = B.tmp();
        B.line(`${cur} = load i64, ptr ${iSlot}`);
        B.line(`${more} = icmp ${n.type.kind === "i64" ? "slt" : "ult"} i64 ${cur}, ${n.name}`);
        B.condBr(more, bodyLbl, doneLbl);
        B.startBlock(bodyLbl);
        host.arrPush(arr, acc, fill, elem);
        const next = B.tmp();
        B.line(`${next} = add nuw i64 ${cur}, 1`);
        B.line(`store i64 ${next}, ptr ${iSlot}`);
        B.br(condLbl);
        B.startBlock(doneLbl);
        return out;
      }
      B.line(`call void @scr_arr_reserve_len(ptr ${arr}, double ${n.name})`);
      const out = host.own({ name: arr, type: e.type });
      const bound = B.tmp();
      B.line(`${bound} = fsub double ${n.name}, ${f64Lit(1)}`);
      B.countedLoop(bound, () => host.arrPush(arr, acc, fill, elem), "ole");
      return out;
    }
    case "arrayGet": {
      // An element of an inline array field, read from the instance.
      if (e.arr.kind === "fieldGet" && e.arr.type.kind === "array") {
        const tail = inlineFieldTail(host, e.arr.className, e.arr.field);
        if (tail !== undefined) {
          const obj = host.emitStableReceiver(e.arr.obj, [e.index]);
          const idx = host.emitExpr(e.index);
          const value = emitInlineArrayGet(
            host,
            obj.name,
            e.arr.className,
            tail,
            idx,
            e.arr.type.elem,
            true,
          );
          return isRefCounted(e.arr.type.elem)
            ? host.own({ name: value, type: e.type })
            : { name: value, type: e.type };
        }
      }
      // Element reads run no user code: a projection receiver (an array in
      // a parameter's field) stays rooted while the index preserves edges.
      const arr = host.emitStableReceiver(e.arr, [e.index]);
      const idx = host.emitExpr(e.index);
      if (e.arr.type.kind !== "array")
        throw new InternalCompilerError("llvm emitter bug: arrayGet on non-array");
      // Ref-element reads return +1 (the inline dense path retains like
      // the runtime getter); own registers the owned temp in the frame.
      const elem = e.arr.type.elem;
      const inBounds = e.inBounds === true;
      if (inBounds && host.verifyCheckedFacts) {
        emitDenseBoundsFactGuard(host, arr.name, idx, e.index);
      }
      if (host.checkedInt32Array(e.arr)) {
        const proven = inBounds || host.provenDenseIndex(e.arr, e.index);
        const value = host.emitByElementKind(
          arr.name,
          "double",
          (kind) =>
            emitDenseArrayRead(
              host,
              arr.name,
              idx,
              e.index,
              kind,
              elem,
              "scr_arr_get_f64",
              true,
              proven,
            ).value,
        )!;
        return { name: value, type: e.type };
      }
      const acc = host.arrayAccess(e.arr, elem);
      const read = emitDenseArrayRead(
        host,
        arr.name,
        idx,
        e.index,
        acc,
        elem,
        `scr_arr_get_${runtimeAccess(acc)}`,
        true,
        inBounds || host.provenDenseIndex(e.arr, e.index),
      );
      if (read.int32 !== null)
        // An int32 array's element: its i32 is exact for index consumers.
        return {
          name: read.value,
          type: e.type,
          uint32: read.int32,
          integer: { name: read.int32, type: "i32", signed: true, range: INT32_RANGE },
        };
      return host.own({ name: read.value, type: e.type });
    }
    case "arrayHas": {
      // An inline array field has no holes: presence is the bounds check.
      if (e.arr.kind === "fieldGet") {
        const tail = inlineFieldTail(host, e.arr.className, e.arr.field);
        if (tail !== undefined) {
          const obj = host.emitStableReceiver(e.arr.obj, [e.index]);
          const idx = host.emitExpr(e.index);
          const name = emitInlineArrayState(host, obj.name, e.arr.className, tail, idx, "has");
          return { name, type: e.type };
        }
      }
      const arr = host.emitStableReceiver(e.arr, [e.index]);
      const idx = host.emitExpr(e.index);
      if (e.arr.type.kind !== "array")
        throw new InternalCompilerError("llvm emitter bug: arrayHas on non-array");
      const t = host.checkedInt32Array(e.arr)
        ? host.emitByElementKind(arr.name, "i1", (kind) =>
            emitDenseArrayState(host, arr.name, idx, e.index, "has", slotWidth(kind)),
          )!
        : emitDenseArrayState(
            host,
            arr.name,
            idx,
            e.index,
            "has",
            host.int32Array(e.arr) ? slotWidth("i32") : denseSlotWidth(host, e.arr.type.elem),
          );
      return { name: t, type: e.type };
    }
    case "arrayState": {
      // An inline array field has no holes: presence is the bounds check.
      if (e.arr.kind === "fieldGet") {
        const tail = inlineFieldTail(host, e.arr.className, e.arr.field);
        if (tail !== undefined) {
          const obj = host.emitStableReceiver(e.arr.obj, [e.index]);
          const idx = host.emitExpr(e.index);
          const name = emitInlineArrayState(host, obj.name, e.arr.className, tail, idx, "state");
          return { name, type: e.type };
        }
      }
      const arr = host.emitStableReceiver(e.arr, [e.index]);
      const idx = host.emitExpr(e.index);
      if (e.arr.type.kind !== "array")
        throw new InternalCompilerError("llvm emitter bug: arrayState on non-array");
      const proven = host.provenDenseIndex(e.arr, e.index);
      const t = host.checkedInt32Array(e.arr)
        ? host.emitByElementKind(arr.name, "double", (kind) =>
            emitDenseArrayState(host, arr.name, idx, e.index, "state", slotWidth(kind), proven),
          )!
        : emitDenseArrayState(
            host,
            arr.name,
            idx,
            e.index,
            "state",
            host.int32Array(e.arr) ? slotWidth("i32") : denseSlotWidth(host, e.arr.type.elem),
            proven,
          );
      return { name: t, type: e.type };
    }
    case "arrIntrinsic":
      return host.emitArrIntrinsic(e);
    case "bytesNew": {
      // Typed-array/Buffer construction; the SOURCE's static type picks
      // the runtime entry. The source is borrowed; every form hands
      // back +1. Length and checked-input forms can throw; check after
      // the result joins its ownership frame.
      if (e.type.kind !== "bytes")
        throw new InternalCompilerError("llvm emitter bug: bytesNew of non-bytes type");
      const kind = BYTES_ELEM_NUM[e.type.elem];
      if (!e.source) {
        host.declare(`declare ptr @scr_bytes_new(i32, double)`);
        const t = B.tmp();
        B.line(`${t} = call ptr @scr_bytes_new(i32 ${kind}, double ${f64Lit(0)})`);
        return host.own({ name: t, type: e.type });
      }
      const src = host.emitExpr(e.source);
      const t = B.tmp();
      if (e.source.type.kind === "f64") {
        host.declare(`declare ptr @scr_bytes_new(i32, double)`);
        B.line(`${t} = call ptr @scr_bytes_new(i32 ${kind}, double ${src.name})`);
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      if (e.source.type.kind === "bytes") {
        host.declare(`declare ptr @scr_bytes_convert(i32, ptr)`);
        B.line(`${t} = call ptr @scr_bytes_convert(i32 ${kind}, ptr ${src.name})`);
        return host.own({ name: t, type: e.type });
      }
      if (e.source.type.kind === "dyn") {
        host.declare(`declare ptr @scr_bytes_from_dyn(i32, ptr, i1 zeroext)`);
        B.line(
          `${t} = call ptr @scr_bytes_from_dyn(i32 ${kind}, ptr ${src.name}, i1 zeroext ${e.from ? "true" : "false"})`,
        );
        const out = host.own({ name: t, type: e.type });
        host.emitPendingCheck();
        return out;
      }
      if (e.source.type.kind === "array") {
        host.declare(`declare ptr @scr_bytes_from_arr(i32, ptr)`);
        B.line(`${t} = call ptr @scr_bytes_from_arr(i32 ${kind}, ptr ${src.name})`);
        return host.own({ name: t, type: e.type });
      }
      throw new InternalCompilerError(
        `llvm emitter bug: bytesNew source of kind ${e.source.type.kind}`,
      );
    }
    case "bytesIntrinsic":
      return host.emitBytesIntrinsic(e);
    case "mapNew":
      return host.emitMapNew(e);
    case "mapIntrinsic":
    case "setIntrinsic":
      return host.emitMapLikeIntrinsic(e);
    case "setNew":
      return host.emitSetNew(e);
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

export function emitRecordExpr(
  host: LlvmEmitterContext,
  e: ExprOf<
    | "fieldGet"
    | "recordGet"
    | "recordLit"
    | "recordClone"
    | "recordKeyGet"
    | "recordOvfKeys"
    | "recordOvfHas"
    | "recordNullProto"
    | "recordHas"
    | "fieldAbsent"
  >,
): LlValue {
  const B = host.B;
  switch (e.kind) {
    case "fieldGet": {
      const obj = host.emitReadReceiver(e.obj);
      if (e.take === true) {
        const { ptr, type } = host.classFieldPtr(obj.name, e.className, e.field, "compressed");
        const v = host.loadField(ptr, type, false);
        B.line(`store ptr null, ptr ${ptr}${host.fieldAliasAttachment(ptr)}`);
        return host.own({ name: v, type: e.type });
      }
      // An inline array field read as a value: a frozen array over the
      // elements (backend/llvm/inline-arrays.ts).
      const tail = inlineFieldTail(host, e.className, e.field);
      if (tail !== undefined)
        return host.own({
          name: emitInlineArrayView(host, obj.name, e.className, tail),
          type: e.type,
        });
      const { ptr, type, inline } = host.classFieldPtr(
        obj.name,
        e.className,
        e.field,
        "compressed",
      );
      if (host.int32Slots.isField(e.className, e.field)) return host.loadInt32Field(ptr, e.type);
      if (inline) return host.own({ name: host.inlineFieldUnion(ptr, type), type: e.type });
      const nullable = host.nullableFieldGet(e);
      if (nullable) {
        const p = host.loadRef(ptr);
        return host.own({ name: host.nullableToOwnedUnion(p, nullable), type: e.type });
      }
      const v = host.loadField(ptr, type, false);
      if (isRefCounted(e.type))
        return host.own({ name: host.retainFrame(v, e.type), type: e.type });
      return { name: v, type: e.type };
    }
    case "recordGet": {
      const obj = host.emitReadReceiver(e.obj);
      if (e.take === true) {
        const { ptr, type } = host.recordFieldPtr(obj.name, e.shapeId, e.field);
        const v = host.loadRecordField(ptr, type, false);
        B.line(`store ptr null, ptr ${ptr}${host.fieldAliasAttachment(ptr)}`);
        return host.own({ name: v, type: e.type });
      }
      if (host.partialFieldMissing(e.shapeId, e.field))
        return host.own(host.readPartialField(obj.name, e.shapeId, e.field, e.type));
      const { ptr, type, inline } = host.recordFieldPtr(obj.name, e.shapeId, e.field);
      if (inline) return host.own({ name: host.inlineFieldUnion(ptr, type), type: e.type });
      const v = host.loadRecordField(ptr, type, false);
      if (isRefCounted(e.type)) {
        const owned = host.retainFrame(v, e.type);
        // An optional checked-dynamic slot's ABSENT marker reads as the
        // ordinary dyn undefined, so the state never escapes its slot.
        if (
          e.type.kind === "dyn" &&
          host.recordsById.get(e.shapeId)?.fields.find((f) => f.name === e.field)?.optional === true
        ) {
          host.declare(`declare ptr @scr_dyn_undefined()`);
          const absent = B.tmp();
          const undef = B.tmp();
          const value = B.tmp();
          B.line(`${absent} = icmp eq ptr ${v}, ${host.dynAbsentRef()}`);
          B.line(`${undef} = call ptr @scr_dyn_undefined()`);
          B.line(`${value} = select i1 ${absent}, ptr ${undef}, ptr ${owned}`);
          return host.own({ name: value, type: e.type });
        }
        return host.own({ name: owned, type: e.type });
      }
      return { name: v, type: e.type };
    }
    case "recordLit": {
      // Allocate (fields zeroed), then write each field IN SOURCE ORDER —
      // JS evaluates property values in source order. Ownership of
      // refcounted values moves in; the struct is fresh, so there is
      // never an old value to release. OVERFLOW entries insert into the
      // shape's overflow map in the same interleaved order.
      if (e.type.kind !== "record")
        throw new InternalCompilerError("llvm emitter bug: recordLit of non-record type");
      const shapeId = e.type.shapeId;
      const rec = B.tmp();
      B.line(`${rec} = call ptr @${host.allocSym(mangleRecordNew(shapeId), e)}()`);
      const out = host.own({ name: rec, type: e.type });
      // A null-prototype record: SCR_MAP_NULL_PROTO on the fresh map.
      if (e.nullProto) B.line(`store i8 1, ptr ${host.recordMapFlagsPtr(rec, shapeId)}`);
      emitRecordLitFields(host, e, rec);
      return out;
    }
    case "recordClone": {
      if (e.type.kind !== "record")
        throw new InternalCompilerError("llvm emitter bug: recordClone of non-record type");
      host.recordCloneShapes.add(e.type.shapeId);
      const source = host.emitExpr(e.source);
      const rec = B.tmp();
      B.line(`${rec} = call ptr @${mangleRecordClone(e.type.shapeId)}(ptr ${source.name})`);
      const out = host.own({ name: rec, type: e.type });
      for (const f of e.overrides) {
        const v = host.emitFieldValue(f.value, host.recordFieldInline(e.type.shapeId, f.name));
        const { ptr, type, inline } = host.recordFieldPtr(rec, e.type.shapeId, f.name);
        host.replaceField(ptr, type, inline, v);
      }
      return out;
    }
    case "recordKeyGet":
      return host.emitRecordKeyGet(e);
    case "recordHas": {
      // Own-property presence: only an undefined-armed union slot can
      // lack its property, by holding the ABSENT state, and a PARTIAL
      // record view (record-views.ts) can lack a field its viewed record
      // does not declare.
      const shapeField = host.recordsById.get(e.shapeId)?.fields.find((f) => f.name === e.field);
      const fieldType = shapeField?.type;
      const dynAbsent = shapeField?.optional === true && fieldType?.kind === "dyn";
      const obj = host.emitReadReceiver(e.obj);
      if (host.shapeHost.recordViews?.partialMissing(e.shapeId, e.field) !== true) {
        const { ptr, type, inline } = host.recordFieldPtr(obj.name, e.shapeId, e.field);
        if (dynAbsent) {
          const v = host.loadField(ptr, type, inline);
          const absent = B.tmp();
          B.line(`${absent} = icmp eq ptr ${v}, ${host.dynAbsentRef()}`);
          const present = B.tmp();
          B.line(`${present} = xor i1 ${absent}, true`);
          return { name: present, type: e.type };
        }
        if (type.kind !== "union" || undefinedArmTag(type, host.unionsById) < 0)
          return { name: "true", type: e.type };
        const v = host.loadField(ptr, type, inline);
        const absent = host.fieldAbsentTest(v, type.unionId);
        const t = B.tmp();
        B.line(`${t} = xor i1 ${absent}, true`);
        return { name: t, type: e.type };
      }
      // A field some partial view of this shape lacks: ask the view first.
      // Only a present field's slot may be looked up — a partial view's
      // absent field answers no slot at all (scr_record_view_slot), and has
      // the property only once a write left it in the view's extra store.
      const position = host.recordsById.get(e.shapeId)!.fields.findIndex((f) => f.name === e.field);
      host.declare(`declare ptr @scr_record_view_slot(ptr, ${host.sizeType})`);
      host.declare(`declare ptr @scr_record_view_extra(ptr, ptr, ${host.sizeType})`);
      const isView = host.recordIsView(obj.name, e.shapeId);
      const rhFrom = B.currentLabel();
      const view = B.newLabel("rh.view");
      const done = B.newLabel("rh.done");
      // Not a view: every field of the target has its slot.
      B.condBr(isView, view, done, `, !prof !{!"branch_weights", i32 1, i32 1000}`);
      B.startBlock(view);
      const slot = B.tmp();
      B.line(
        `${slot} = call ptr @scr_record_view_slot(ptr ${obj.name}, ${host.sizeType} ${position})`,
      );
      const hasSlot = B.tmp();
      B.line(`${hasSlot} = icmp ne ptr ${slot}, null`);
      const extra = B.tmp();
      const hasExtra = B.tmp();
      B.line(
        `${extra} = call ptr @scr_record_view_extra(ptr ${obj.name}, ptr ${host.cstr(e.field)}, ${host.sizeType} ${Buffer.byteLength(e.field, "utf8")})`,
      );
      B.line(`${hasExtra} = icmp ne ptr ${extra}, null`);
      const fromView = B.tmp();
      B.line(`${fromView} = select i1 ${hasSlot}, i1 true, i1 ${hasExtra}`);
      B.br(done);
      B.startBlock(done);
      const hasView = B.tmp();
      B.line(`${hasView} = phi i1 [ true, %${rhFrom} ], [ ${fromView}, %${view} ]`);
      if (dynAbsent) {
        // A present slot still answers by its ABSENT marker, a field the
        // view lacks by the view.
        const check = B.newLabel("rh.present");
        const join = B.newLabel("rh.join");
        const from = B.currentLabel();
        B.condBr(hasView, check, join);
        B.startBlock(check);
        const { ptr, type, inline } = host.recordFieldPtr(obj.name, e.shapeId, e.field);
        const v = host.loadField(ptr, type, inline);
        const absent = B.tmp();
        B.line(`${absent} = icmp eq ptr ${v}, ${host.dynAbsentRef()}`);
        const present = B.tmp();
        B.line(`${present} = xor i1 ${absent}, true`);
        const checked = B.currentLabel();
        B.br(join);
        B.startBlock(join);
        const answer = B.tmp();
        B.line(`${answer} = phi i1 [ false, %${from} ], [ ${present}, %${checked} ]`);
        return { name: answer, type: e.type };
      }
      if (fieldType === undefined || fieldType.kind !== "union")
        return { name: hasView, type: e.type };
      const unionId = fieldType.unionId;
      if (undefinedArmTag(fieldType, host.unionsById) < 0) return { name: hasView, type: e.type };
      // The field is also undefined-armed: a present slot still answers by
      // its ABSENT state, a field the view lacks by the view.
      const check = B.newLabel("rh.present");
      const join = B.newLabel("rh.join");
      const from = B.currentLabel();
      B.condBr(hasView, check, join);
      B.startBlock(check);
      const { ptr, type, inline } = host.recordFieldPtr(obj.name, e.shapeId, e.field);
      const v = host.loadField(ptr, type, inline);
      const absent = host.fieldAbsentTest(v, unionId);
      const present = B.tmp();
      B.line(`${present} = xor i1 ${absent}, true`);
      // The field load can end in a later block (a view's slot read).
      const checked = B.currentLabel();
      B.br(join);
      B.startBlock(join);
      const answer = B.tmp();
      B.line(`${answer} = phi i1 [ false, %${from} ], [ ${present}, %${checked} ]`);
      return { name: answer, type: e.type };
    }
    case "fieldAbsent":
      return {
        name: e.unionId !== undefined ? host.absentInstanceRef(e.unionId) : host.dynAbsentRef(),
        type: e.type,
      };
    case "recordOvfHas": {
      const obj = host.emitExpr(e.obj);
      const key = host.emitExpr(e.key);
      const ovf = host.recordOvfPtr(obj.name, e.shapeId);
      host.declare(`declare zeroext i1 @scr_map_has_str(ptr, ptr)`);
      const t = B.tmp();
      B.line(`${t} = call zeroext i1 @scr_map_has_str(ptr ${ovf}, ptr ${key.name})`);
      return { name: t, type: e.type };
    }
    case "recordNullProto": {
      const obj = host.emitExpr(e.obj);
      const flags = B.tmp();
      const t = B.tmp();
      B.line(`${flags} = load i8, ptr ${host.recordMapFlagsPtr(obj.name, e.shapeId)}`);
      B.line(`${t} = icmp ne i8 ${flags}, 0`);
      return { name: t, type: e.type };
    }
    case "recordOvfKeys": {
      // The overflow map's live keys in JS own-key order — a fresh
      // string[] snapshot (+1); the record is borrowed.
      const obj = host.emitExpr(e.obj);
      const ovf = host.recordOvfPtr(obj.name, e.shapeId);
      host.declare(`declare ptr @scr_map_keys_js_order(ptr)`);
      const t = B.tmp();
      B.line(`${t} = call ptr @scr_map_keys_js_order(ptr ${ovf})`);
      return host.own({ name: t, type: e.type });
    }
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      throw new InternalCompilerError("unreachable");
    }
  }
}

/** Write a record literal's fields into the fresh record `rec`, IN SOURCE
 * ORDER (JS evaluates property values in source order). Ownership of
 * refcounted values moves in; the struct is fresh, so there is never an
 * old value to release. */
export function emitRecordLitFields(
  host: LlvmEmitterContext,
  e: IrExpr & { kind: "recordLit" },
  rec: string,
): void {
  const B = host.B;
  const shapeId = (e.type as IrType & { kind: "record" }).shapeId;
  for (const f of e.fields) {
    const v = host.emitFieldValue(
      f.value,
      f.overflow !== true && host.recordFieldInline(shapeId, f.name),
    );
    if (f.overflow) {
      const lit = host.internLiteral(f.name);
      const acc = v.type.kind === "f64" ? "f64" : v.type.kind === "bool" ? "bool" : "ref";
      if (acc === "ref") host.toHeap(v);
      const ovf = host.recordOvfPtr(rec, shapeId);
      const argTy = acc === "f64" ? "double" : acc === "bool" ? "i1 zeroext" : "ptr";
      host.declare(`declare void @scr_map_set_str_${acc}(ptr, ptr, ${argTy})`);
      B.line(
        `call void @scr_map_set_str_${acc}(ptr ${ovf}, ptr ${lit}, ${argTy === "i1 zeroext" ? "i1" : argTy} ${v.name})`,
      );
      continue;
    }
    const { ptr, type, inline } = host.recordFieldPtr(rec, shapeId, f.name);
    host.initField(ptr, type, inline, v);
  }
}
