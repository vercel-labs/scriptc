import { STRING, type IrExpr } from "../../ir/ir.js";
import type { LlValue, LlvmEmitterContext } from "./expr-context.js";
import { emitStringInputs } from "./string-lifetimes.js";

const MAX_PARTS = 16;
/** Exact integer magnitude representable in IEEE-754 f64 (`2^53`). */
const F64_EXACT_INT_MAX = "9007199254740992";
/** Width of the signed exact range `[-2^53, 2^53]` (`2^54`). */
const F64_EXACT_SIGNED_SPAN = "18014398509481984";

/** True when `e` is an exact base-10 literal (`10`). Rejects native-int
 * literals whose numeric value and spelling disagree. */
function isBase10Literal(e: IrExpr): boolean {
  if (e.kind !== "numLit" || e.value !== 10) return false;
  if (e.type.kind === "f64") return true;
  return (e.type.kind === "i64" || e.type.kind === "u64") && e.spelling === "10";
}

/** Flatten only string concatenation, preserving conversion and operand
 * order. Larger trees remain operands of bounded groups, so each call uses
 * at most sixteen stack slots and does not need a heap argument array. */
export function stringParts(value: IrExpr): IrExpr[] {
  const pending = [value];
  const parts: IrExpr[] = [];
  while (pending.length > 0) {
    const part = pending.pop()!;
    if (part.kind === "strConcat" && parts.length + pending.length < MAX_PARTS - 1) {
      pending.push(part.right, part.left);
    } else {
      parts.push(part);
    }
  }
  return parts;
}

/** The numeric operand of a `String(number)` or base-10 `int.i64ToString` /
 * `int.u64ToString` concatenation part. The runtime formats exact-in-f64
 * numbers directly into the result without allocating a temporary string;
 * converting a number has no effects, so evaluating the operand in the part's
 * position keeps JavaScript order. */
export function numberPart(part: IrExpr): IrExpr | null {
  if (part.kind === "toString" && part.operand.type.kind === "f64") return part.operand;
  if (
    part.kind === "libCall" &&
    (part.fn === "int.i64ToString" || part.fn === "int.u64ToString") &&
    part.args.length === 2 &&
    isBase10Literal(part.args[1]!)
  ) {
    return part.args[0]!;
  }
  return null;
}

/** Evaluate string parts, and the operands of number parts, left to right. */
export function emitConcatInputs(
  host: LlvmEmitterContext,
  parts: readonly IrExpr[],
  relinquished?: IrExpr & { kind: "varRef" },
): LlValue[] {
  return emitStringInputs(
    host,
    parts.map((part) => numberPart(part) ?? part),
    relinquished,
  );
}

/** Emit the 2-instruction check that a 64-bit integer fits exactly in f64
 * (`[-2^53, 2^53]` for `i64`, `[0, 2^53]` for `u64`). */
export function emitIntFitsExactF64(host: LlvmEmitterContext, value: LlValue): string {
  const B = host.B;
  const fits = B.tmp();
  if (value.type.kind === "i64") {
    const shifted = B.tmp();
    B.line(`${shifted} = add i64 ${value.name}, ${F64_EXACT_INT_MAX}`);
    B.line(`${fits} = icmp ule i64 ${shifted}, ${F64_EXACT_SIGNED_SPAN}`);
  } else {
    B.line(`${fits} = icmp ule i64 ${value.name}, ${F64_EXACT_INT_MAX}`);
  }
  return fits;
}

/** scr_str_concat_mixed over evaluated inputs: number values (f64, or
 * exact-in-f64 i64/u64) select the numeric operand, strings are borrowed.
 * Out-of-f64-range 64-bit integers fall back to `scr_{i,u}64_to_str` so full
 * 64-bit decimal precision is preserved. `head` is a string the caller owns,
 * or null. Returns the +1 result. */
export function emitMixedConcat(
  host: LlvmEmitterContext,
  head: string | null,
  values: readonly LlValue[],
  moveHead = false,
): string {
  const B = host.B;
  const count = values.length;
  const strings = B.slot(),
    numbers = B.slot();
  B.entryAllocas.push(`${strings} = alloca [${count} x ptr]`);
  B.entryAllocas.push(`${numbers} = alloca [${count} x double]`);
  values.forEach((value, i) => {
    const slot = B.tmp();
    B.line(`${slot} = getelementptr [${count} x ptr], ptr ${strings}, i32 0, i32 ${i}`);
    if (value.type.kind === "f64") {
      const number = B.tmp();
      B.line(`store ptr null, ptr ${slot}`);
      B.line(`${number} = getelementptr [${count} x double], ptr ${numbers}, i32 0, i32 ${i}`);
      B.line(`store double ${value.name}, ptr ${number}`);
    } else if (value.type.kind === "i64" || value.type.kind === "u64") {
      const signed = value.type.kind === "i64";
      const fits = emitIntFitsExactF64(host, value);
      const lfast = B.newLabel("iconcat.f"),
        lslow = B.newLabel("iconcat.s"),
        ljoin = B.newLabel("iconcat.j");
      B.condBr(fits, lfast, lslow);
      B.startBlock(lfast);
      const d = B.tmp(),
        number = B.tmp();
      B.line(`${d} = ${signed ? "sitofp" : "uitofp"} i64 ${value.name} to double`);
      B.line(`store ptr null, ptr ${slot}`);
      B.line(`${number} = getelementptr [${count} x double], ptr ${numbers}, i32 0, i32 ${i}`);
      B.line(`store double ${d}, ptr ${number}`);
      B.br(ljoin);
      B.startBlock(lslow);
      const helper = signed ? "scr_i64_to_str" : "scr_u64_to_str";
      host.declare(`declare ptr @${helper}(i64, i64)`);
      const formatted = B.tmp();
      B.line(`${formatted} = call ptr @${helper}(i64 ${value.name}, i64 10) cold`);
      B.line(`store ptr ${formatted}, ptr ${slot}`);
      B.br(ljoin);
      B.startBlock(ljoin);
      const owned = B.tmp();
      B.line(`${owned} = phi ptr [ null, %${lfast} ], [ ${formatted}, %${lslow} ]`);
      host.own({ name: owned, type: STRING });
    } else {
      B.line(`store ptr ${value.name}, ptr ${slot}`);
    }
  });
  const fn = moveHead ? "scr_str_concat_mixed_move" : "scr_str_concat_mixed";
  host.declare(`declare ptr @${fn}(ptr, ptr, ptr, ${host.sizeType})`);
  const result = B.tmp();
  B.line(
    `${result} = call ptr @${fn}(ptr ${head ?? "null"}, ptr ${strings}, ptr ${numbers}, ${host.sizeType} ${count})`,
  );
  return result;
}

/** The runtime borrows every part without mutating it. Earlier operands
 * therefore borrow only when their owners survive all later evaluations;
 * other operands retain ordinary snapshots and exception cleanup. */
export function emitStringParts(host: LlvmEmitterContext, parts: readonly IrExpr[]): LlValue {
  if (parts.some((part) => numberPart(part) !== null)) {
    const result = emitMixedConcat(host, null, emitConcatInputs(host, parts));
    return host.own({ name: result, type: parts[0]!.type });
  }
  const values = emitStringInputs(host, parts);
  const B = host.B;
  const storage = B.slot();
  B.entryAllocas.push(`${storage} = alloca [${parts.length} x ptr]`);
  for (let i = 0; i < values.length; i++) {
    const slot = B.tmp();
    B.line(`${slot} = getelementptr [${parts.length} x ptr], ptr ${storage}, i32 0, i32 ${i}`);
    B.line(`store ptr ${values[i]!.name}, ptr ${slot}`);
  }
  host.declare(`declare ptr @scr_str_concat_parts(ptr, ${host.sizeType})`);
  const result = B.tmp();
  B.line(
    `${result} = call ptr @scr_str_concat_parts(ptr ${storage}, ${host.sizeType} ${parts.length})`,
  );
  return host.own({ name: result, type: parts[0]!.type });
}
