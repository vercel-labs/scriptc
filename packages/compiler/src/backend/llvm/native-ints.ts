/* LLVM emission for the native fixed-width integer kinds (`i64`, `u64`).
 *
 * These kinds belong to non-TypeScript producers. Their arithmetic is
 * defined exactly (docs/content/docs/ir-format.mdx, "Native integers") and
 * deliberately avoids every spot where LLVM's integer operations are
 * undefined:
 *
 * - `+ - *` wrap (no nsw/nuw flags).
 * - `/` and `%` guard a zero divisor with a runtime trap, and the one
 *   overflow quotient (`INT64_MIN / -1`, `INT64_MIN % -1`) takes its own
 *   branch, so no sdiv/srem of that pair is ever executed.
 * - Shifts are total: a count of 64 or more (including a negative count
 *   read as unsigned) yields 0, or the sign fill for `i64 >>`.
 *
 * The emitter folds nothing here; a later LLVM pass may, because every
 * operation is defined for all inputs.
 */
import { InternalCompilerError } from "../../errors.js";
import type { IrExpr } from "../../ir/ir.js";
import { SCR_ARR_FIELD } from "./common.js";
import type { ExprOf, LibCallExpr, LlValue, LlvmEmitterContext } from "./expr-context.js";
import { inlineFieldTail } from "./inline-arrays.js";
import {
  STRING_CHAR_CODE_AT_DECL,
  STRING_CHAR_CODE_AT_I64_MARKER,
  STRING_UTF16_LEN_DECL,
  STRING_UTF16_LEN_I64_MARKER,
} from "./string-reads.js";
import { LlvmUnsupportedError } from "./unsupported.js";

/** INT64_MIN as LLVM prints it. */
const INT64_MIN = "-9223372036854775808";

/** Continues in a fresh block when `ok` holds; otherwise traps with
 * `message` (which must end in a newline, like the runtime's other traps). */
function trapUnless(host: LlvmEmitterContext, ok: string, message: string): void {
  const B = host.B;
  host.declare(`declare void @scr_trap(ptr)`);
  const bad = B.newLabel("int.trap");
  const pass = B.newLabel("int.ok");
  B.condBr(ok, pass, bad);
  B.startBlock(bad);
  B.line(`call void @scr_trap(ptr ${host.cstr(message)})`);
  B.terminate("unreachable");
  B.startBlock(pass);
}

/** The two operands of a native-integer `bin`, which must carry the same
 * kind. */
function sameKindOperands(
  host: LlvmEmitterContext,
  e: ExprOf<"bin">,
): { left: LlValue; right: LlValue; kind: "i64" | "u64" } {
  const kind = e.left.type.kind;
  if ((kind !== "i64" && kind !== "u64") || e.right.type.kind !== kind)
    throw new InternalCompilerError(
      `llvm emitter bug: native-integer bin ${kind} ${e.op} ${e.right.type.kind}`,
    );
  return { left: host.emitExpr(e.left), right: host.emitExpr(e.right), kind };
}

/** `bin` over two native 64-bit integers. Emits only defined operations. */
export function emitNativeIntBinary(host: LlvmEmitterContext, e: ExprOf<"bin">): LlValue {
  const B = host.B;
  const { left, right, kind } = sameKindOperands(host, e);
  const l = left.name;
  const r = right.name;
  const t = B.tmp();
  if (e.op === "+" || e.op === "-" || e.op === "*") {
    const op = e.op === "+" ? "add" : e.op === "-" ? "sub" : "mul";
    B.line(`${t} = ${op} i64 ${l}, ${r}`);
    return { name: t, type: e.type };
  }
  if (e.op === "&" || e.op === "|" || e.op === "^") {
    const op = e.op === "&" ? "and" : e.op === "|" ? "or" : "xor";
    B.line(`${t} = ${op} i64 ${l}, ${r}`);
    return { name: t, type: e.type };
  }
  if (e.op === "/" || e.op === "%") {
    return emitDivideOrRemainder(host, e, l, r, kind);
  }
  if (e.op === "<<" || e.op === ">>") {
    return emitShift(host, e, l, r, kind);
  }
  if (
    e.op === "<" ||
    e.op === "<=" ||
    e.op === ">" ||
    e.op === ">=" ||
    e.op === "===" ||
    e.op === "!=="
  ) {
    let predicate: string;
    if (e.op === "===") predicate = "eq";
    else if (e.op === "!==") predicate = "ne";
    else if (kind === "i64")
      predicate = { "<": "slt", "<=": "sle", ">": "sgt", ">=": "sge" }[e.op]!;
    else predicate = { "<": "ult", "<=": "ule", ">": "ugt", ">=": "uge" }[e.op]!;
    B.line(`${t} = icmp ${predicate} i64 ${l}, ${r}`);
    return { name: t, type: e.type };
  }
  throw new LlvmUnsupportedError(`bin:${e.op}:${kind}`, e.loc);
}

/** Defined `/` and `%`: a zero divisor traps, and INT64_MIN with -1 answers
 * its closed-world result without executing the overflowing instruction. */
function emitDivideOrRemainder(
  host: LlvmEmitterContext,
  e: ExprOf<"bin">,
  l: string,
  r: string,
  kind: "i64" | "u64",
): LlValue {
  const B = host.B;
  const divide = e.op === "/";
  trapUnless(
    host,
    (() => {
      const zero = B.tmp();
      B.line(`${zero} = icmp ne i64 ${r}, 0`);
      return zero;
    })(),
    "scriptc: integer divide by zero\n",
  );
  if (kind === "u64") {
    const t = B.tmp();
    B.line(`${t} = ${divide ? "udiv" : "urem"} i64 ${l}, ${r}`);
    return { name: t, type: e.type };
  }
  const isMin = B.tmp();
  const isNegOne = B.tmp();
  const overflow = B.tmp();
  B.line(`${isMin} = icmp eq i64 ${l}, ${INT64_MIN}`);
  B.line(`${isNegOne} = icmp eq i64 ${r}, -1`);
  B.line(`${overflow} = and i1 ${isMin}, ${isNegOne}`);
  const special = B.newLabel("int.overflow");
  const ordinary = B.newLabel("int.divide");
  const join = B.newLabel("int.divide.join");
  B.condBr(overflow, special, ordinary);
  B.startBlock(special);
  B.br(join);
  B.startBlock(ordinary);
  const quotient = B.tmp();
  B.line(`${quotient} = ${divide ? "sdiv" : "srem"} i64 ${l}, ${r}`);
  B.br(join);
  B.startBlock(join);
  const t = B.tmp();
  // INT64_MIN / -1 wraps to INT64_MIN; INT64_MIN % -1 is 0.
  B.line(
    `${t} = phi i64 [ ${divide ? INT64_MIN : "0"}, %${special} ], [ ${quotient}, %${ordinary} ]`,
  );
  return { name: t, type: e.type };
}

/** Total shifts: a count at or above the width answers 0 (or the sign fill
 * for a signed right shift), never an LLVM poison value. */
function emitShift(
  host: LlvmEmitterContext,
  e: ExprOf<"bin">,
  l: string,
  r: string,
  kind: "i64" | "u64",
): LlValue {
  const B = host.B;
  const wide = B.tmp();
  B.line(`${wide} = icmp uge i64 ${r}, 64`);
  const widened = B.newLabel("int.shift.wide");
  const narrow = B.newLabel("int.shift.narrow");
  const join = B.newLabel("int.shift.join");
  B.condBr(wide, widened, narrow);
  B.startBlock(widened);
  // A signed `>>` of a negative value by at least the width is all sign.
  let wideValue = "0";
  if (e.op === ">>" && kind === "i64") {
    wideValue = B.tmp();
    B.line(`${wideValue} = ashr i64 ${l}, 63`);
  }
  B.br(join);
  B.startBlock(narrow);
  const shifted = B.tmp();
  const op = e.op === "<<" ? "shl" : kind === "i64" ? "ashr" : "lshr";
  B.line(`${shifted} = ${op} i64 ${l}, ${r}`);
  B.br(join);
  B.startBlock(join);
  const t = B.tmp();
  B.line(`${t} = phi i64 [ ${wideValue}, %${widened} ], [ ${shifted}, %${narrow} ]`);
  return { name: t, type: e.type };
}

/** `unary` over a native 64-bit integer: `-` wraps, `~` is the 64-bit
 * complement. `!` is refused by validation, so reaching it is an emitter
 * bug. */
export function emitNativeIntUnary(host: LlvmEmitterContext, e: ExprOf<"unary">): LlValue {
  const B = host.B;
  if (e.type.kind !== "i64" && e.type.kind !== "u64")
    throw new InternalCompilerError(`llvm emitter bug: native-int unary ${e.type.kind}`);
  const v = host.emitExpr(e.operand);
  const t = B.tmp();
  if (e.op === "-") {
    B.line(`${t} = sub i64 0, ${v.name}`);
  } else if (e.op === "~") {
    B.line(`${t} = xor i64 ${v.name}, -1`);
  } else {
    throw new LlvmUnsupportedError(`unary:${e.op}:${e.type.kind}`, e.loc);
  }
  return { name: t, type: e.type };
}

/** Unwrap `int.i64ToF64(x)` when converting a signed native integer index to
 * double only to pass it to an integer-indexed string read. */
function unwrapSignedIntAsF64(e: IrExpr): IrExpr | null {
  if (e.kind === "libCall" && e.fn === "int.i64ToF64" && e.args.length === 1) {
    return e.args[0]!;
  }
  return null;
}

/** Direct i64/u64 lowering for `int.f64ToI64`/`int.f64ToU64` applied to
 * non-negative integer-producing container intrinsics (`arr.length`,
 * `str.length`, `str.charCodeAt`), avoiding double round-trips and
 * saturating float-to-int conversions. */
function emitDirectF64ToInt(
  host: LlvmEmitterContext,
  inner: IrExpr,
  outType: LibCallExpr["type"],
): LlValue | null {
  const B = host.B;
  if (
    inner.kind === "arrIntrinsic" &&
    inner.method === "length" &&
    inner.args.length === 0 &&
    inner.receiver.type.kind === "array"
  ) {
    // Streamed split arrays and inline array fields have no %ScrArr header;
    // delegate them to emitArrIntrinsic's virtual-container paths.
    if (
      inner.receiver.kind === "varRef" &&
      host.privateSplitLocals.has(inner.receiver.localId) &&
      host.storedSplits.has(inner.receiver.localId)
    )
      return null;
    if (
      inner.receiver.kind === "fieldGet" &&
      inlineFieldTail(host, inner.receiver.className, inner.receiver.field) !== undefined
    )
      return null;
    const r = host.emitReadReceiver(inner.receiver);
    const lenPtr = B.tmp(),
      len32 = B.tmp(),
      len64 = B.tmp();
    B.line(
      `${lenPtr} = getelementptr inbounds %ScrArr, ptr ${r.name}, i32 0, i32 ${SCR_ARR_FIELD.len}`,
    );
    host.markMemoryPointer(lenPtr, "array:header");
    B.line(`${len32} = load i32, ptr ${lenPtr}${host.fieldAliasAttachment(lenPtr)}`);
    B.line(`${len64} = zext i32 ${len32} to i64`);
    return { name: len64, type: outType };
  }
  if (inner.kind === "strIntrinsic" && inner.method === "length" && inner.args.length === 0) {
    // Suffix string cursors and scalar string slices track their virtual view
    // separately from the base %ScrStr header; delegate them to emitStrIntrinsic.
    if (
      inner.receiver.kind === "varRef" &&
      (host.stringCursors.has(inner.receiver.localId) ||
        host.stringSlices.has(inner.receiver.localId))
    )
      return null;
    const cachedLen = host.stringLengthReads.get(inner);
    if (cachedLen !== undefined) return { name: cachedLen, type: outType };
    const r = host.emitReadReceiver(inner.receiver);
    host.declare(STRING_UTF16_LEN_DECL);
    host.declare(STRING_UTF16_LEN_I64_MARKER);
    host.declare(`declare i64 @llvm.fptosi.sat.i64.f64(double)`);
    const t = B.tmp();
    B.line(`${t} = call i64 @sc_str_utf16_len_i64(ptr ${r.name})`);
    return { name: t, type: outType };
  }
  if (inner.kind === "strIntrinsic" && inner.method === "charCodeAt" && inner.args.length === 1) {
    if (
      inner.receiver.kind === "varRef" &&
      (host.stringCursors.has(inner.receiver.localId) ||
        host.stringSlices.has(inner.receiver.localId))
    )
      return null;
    const idxExpr = unwrapSignedIntAsF64(inner.args[0]!);
    if (idxExpr !== null && idxExpr.type.kind === "i64") {
      const r = host.emitStableReceiver(inner.receiver, [idxExpr]);
      const idx = host.emitExpr(idxExpr);
      host.declare(STRING_CHAR_CODE_AT_DECL);
      host.declare(STRING_CHAR_CODE_AT_I64_MARKER);
      host.declare(`declare i64 @llvm.fptosi.sat.i64.f64(double)`);
      const t = B.tmp();
      B.line(`${t} = call i64 @sc_str_char_code_at_i64(ptr ${r.name}, i64 ${idx.name})`);
      return { name: t, type: outType };
    }
  }
  return null;
}

/** The int.* conversions that are pure register operations. Returns null for
 * the calls that go through a runtime symbol (BigInt and text conversion),
 * which the generic library-call path emits from LIB_FN_SYMS. */
export function emitNativeIntLibCall(host: LlvmEmitterContext, e: LibCallExpr): LlValue | null {
  const B = host.B;
  const arg = (): string => host.emitExpr(e.args[0]!).name;
  switch (e.fn) {
    case "int.i64ToU64":
    case "int.u64ToI64":
      // Two's-complement reinterpretation: the register already holds it.
      return { name: arg(), type: e.type };
    case "int.i64ToF64": {
      const x = arg();
      const t = B.tmp();
      B.line(`${t} = sitofp i64 ${x} to double`);
      return { name: t, type: e.type };
    }
    case "int.u64ToF64": {
      const x = arg();
      const t = B.tmp();
      B.line(`${t} = uitofp i64 ${x} to double`);
      return { name: t, type: e.type };
    }
    case "int.f64ToI64": {
      const direct = emitDirectF64ToInt(host, e.args[0]!, e.type);
      if (direct !== null) return direct;
      const x = arg();
      host.declare(`declare i64 @llvm.fptosi.sat.i64.f64(double)`);
      const t = B.tmp();
      B.line(`${t} = call i64 @llvm.fptosi.sat.i64.f64(double ${x})`);
      return { name: t, type: e.type };
    }
    case "int.f64ToU64": {
      const direct = emitDirectF64ToInt(host, e.args[0]!, e.type);
      if (direct !== null) return direct;
      const x = arg();
      host.declare(`declare i64 @llvm.fptoui.sat.i64.f64(double)`);
      const t = B.tmp();
      B.line(`${t} = call i64 @llvm.fptoui.sat.i64.f64(double ${x})`);
      return { name: t, type: e.type };
    }
    case "int.f64BitsToU64": {
      const x = arg();
      const t = B.tmp();
      B.line(`${t} = bitcast double ${x} to i64`);
      return { name: t, type: e.type };
    }
    case "int.u64BitsToF64": {
      const x = arg();
      const t = B.tmp();
      B.line(`${t} = bitcast i64 ${x} to double`);
      return { name: t, type: e.type };
    }
    default:
      return null;
  }
}
