import { BIGINT_T, F64, I64, STRING, U64 } from "../ir.js";
import { defineLibFnSignatures } from "./shared.js";

/** The int builtin call slots: conversions between the native 64-bit
 * integer kinds, doubles, BigInt and decimal text. External producers
 * declare the `ints` capability and lower their source language's fixed
 * width semantics onto these; TypeScript has no source construct that
 * reaches them.
 *
 * The pure conversions are emitted inline (sitofp/uitofp, the saturating
 * fptosi/fptoui intrinsics and bitcasts) and have no runtime symbol. The
 * BigInt and string conversions call scr_bigint.c and scr_ints.c. */
export const intSignatures = defineLibFnSignatures({
  /** Bit-preserving two's-complement reinterpretation, both directions. */
  "int.i64ToU64": { argTypes: [I64], result: U64 },
  "int.u64ToI64": { argTypes: [U64], result: I64 },
  /** IEEE round-to-nearest-even to double. */
  "int.i64ToF64": { argTypes: [I64], result: F64 },
  "int.u64ToF64": { argTypes: [U64], result: F64 },
  /** Truncate toward zero and SATURATE: out-of-range answers the bound and
   * NaN answers 0. Never an LLVM poison value. */
  "int.f64ToI64": { argTypes: [F64], result: I64 },
  "int.f64ToU64": { argTypes: [F64], result: U64 },
  /** The raw bits of a double as u64, and back. */
  "int.f64BitsToU64": { argTypes: [F64], result: U64 },
  "int.u64BitsToF64": { argTypes: [U64], result: F64 },
  /** Exact value conversions through the arbitrary-precision type; the
   * reverse direction keeps the low 64 bits (wrapping), like
   * BigInt.asIntN/asUintN. */
  "int.i64ToBigInt": { argTypes: [I64], result: BIGINT_T },
  "int.u64ToBigInt": { argTypes: [U64], result: BIGINT_T },
  "int.bigIntToI64": { argTypes: [BIGINT_T], result: I64 },
  "int.bigIntToU64": { argTypes: [BIGINT_T], result: U64 },
  /** Lowercase digits in radix 2..36 (the producer validates the radix;
   * anything else traps). A negative i64 keeps its sign. */
  "int.i64ToString": { argTypes: [I64, I64], result: STRING },
  "int.u64ToString": { argTypes: [U64, I64], result: STRING },
});
