import { STRING, type IrExpr } from "../../ir/ir.js";
import { f64Lit } from "./common.js";
import type { LlValue, LlvmEmitterContext } from "./expr-context.js";
import { emitStringInputs } from "./string-lifetimes.js";

const MAX_PARTS = 16;
const MAX_SMALL_INT_PREFIX_LEN = 16;
const MAX_SMALL_INT_TABLE_LEN = 64;
const MAX_SMALL_INT_TABLES = 16;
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

function isShortAsciiPrefix(text: string): boolean {
  if (text.length > MAX_SMALL_INT_PREFIX_LEN) return false;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

function smallConstInt(e: IrExpr, min: number, max: number): number | null {
  if (e.kind !== "numLit") return null;
  if (!Number.isInteger(e.value) || e.value < min || e.value > max) return null;
  if (e.type.kind === "f64") return e.value;
  if ((e.type.kind === "i64" || e.type.kind === "u64") && e.spelling === String(e.value)) {
    return e.value;
  }
  return null;
}

interface BoundedSmallInt {
  count: number;
  unconditional: boolean;
}

function matchBoundedSmallInt(e: IrExpr): BoundedSmallInt | null {
  if (e.kind !== "bin") return null;
  if (e.type.kind !== "f64" && e.type.kind !== "i64" && e.type.kind !== "u64") return null;
  if (e.op === "&") {
    const mask =
      smallConstInt(e.right, 0, MAX_SMALL_INT_TABLE_LEN - 1) ??
      smallConstInt(e.left, 0, MAX_SMALL_INT_TABLE_LEN - 1);
    if (mask === null) return null;
    return { count: mask + 1, unconditional: true };
  }
  if (e.op === "%") {
    const mod = smallConstInt(e.right, 1, MAX_SMALL_INT_TABLE_LEN);
    if (mod === null) return null;
    return { count: mod, unconditional: e.type.kind === "u64" };
  }
  return null;
}

/** Emit a constant-table lookup of immortal `%ScrStr` entries for
 * `prefix + String(n)` (or bare `String(n)` when `prefix === ""`) when `n` is
 * a small masked/modulo integer in `[0, count - 1]`. Unconditionally bounded
 * expressions (`& mask`, `u64 % k`) need no runtime check and return an
 * immortal string; signed/f64 `% k` guards the lookup and falls back `cold`. */
export function emitSmallIntStringTable(
  host: LlvmEmitterContext,
  prefix: string,
  numberExpr: IrExpr,
): LlValue | null {
  if (!isShortAsciiPrefix(prefix)) return null;
  const bound = matchBoundedSmallInt(numberExpr);
  if (bound === null) return null;
  const key = `${bound.count}\0${prefix}`;
  if (!host.smallIntStringTables.has(key)) {
    if (host.smallIntStringTables.size >= MAX_SMALL_INT_TABLES) return null;
    host.smallIntStringTables.add(key);
  }
  const syms: string[] = [];
  for (let i = 0; i < bound.count; i++) {
    syms.push(`ptr ${host.internLiteral(`${prefix}${i}`)}`);
  }
  const table = host.imageData(`internal constant [${bound.count} x ptr] [${syms.join(", ")}]`);
  const B = host.B;
  const x = host.emitExpr(numberExpr);

  if (bound.unconditional) {
    let idx = x.name;
    if (x.type.kind === "f64") {
      idx = B.tmp();
      B.line(`${idx} = fptosi double ${x.name} to i64`);
    }
    const slot = B.tmp(),
      loaded = B.tmp();
    B.line(
      `${slot} = getelementptr inbounds [${bound.count} x ptr], ptr ${table}, i64 0, i64 ${idx}`,
    );
    B.line(`${loaded} = load ptr, ptr ${slot}`);
    host.markImmortal({ name: loaded, type: STRING });
    return host.own({ name: loaded, type: STRING });
  }

  // Runtime-guarded path for signed `i64 % k` and `f64 % k`.
  const lfast = B.newLabel("sitbl.f"),
    lslow = B.newLabel("sitbl.s"),
    ljoin = B.newLabel("sitbl.j");
  let fastIdx: string;
  if (x.type.kind === "i64") {
    const ok = B.tmp();
    B.line(`${ok} = icmp ult i64 ${x.name}, ${bound.count}`);
    B.condBr(ok, lfast, lslow);
    fastIdx = x.name;
  } else {
    const lcheck = B.newLabel("sitbl.chk");
    const ge0 = B.tmp(),
      ltK = B.tmp(),
      inBounds = B.tmp();
    B.line(`${ge0} = fcmp oge double ${x.name}, 0.0`);
    B.line(`${ltK} = fcmp olt double ${x.name}, ${f64Lit(bound.count)}`);
    B.line(`${inBounds} = and i1 ${ge0}, ${ltK}`);
    B.condBr(inBounds, lcheck, lslow);
    B.startBlock(lcheck);
    const asInt = B.tmp(),
      back = B.tmp(),
      isInt = B.tmp();
    B.line(`${asInt} = fptosi double ${x.name} to i64`);
    B.line(`${back} = sitofp i64 ${asInt} to double`);
    B.line(`${isInt} = fcmp oeq double ${back}, ${x.name}`);
    B.condBr(isInt, lfast, lslow);
    fastIdx = asInt;
  }

  B.startBlock(lfast);
  const slot = B.tmp(),
    fast = B.tmp();
  B.line(
    `${slot} = getelementptr inbounds [${bound.count} x ptr], ptr ${table}, i64 0, i64 ${fastIdx}`,
  );
  B.line(`${fast} = load ptr, ptr ${slot}`);
  B.br(ljoin);

  B.startBlock(lslow);
  const slow = B.tmp();
  if (prefix === "") {
    if (x.type.kind === "i64") {
      host.declare("declare ptr @scr_i64_to_str(i64, i64)");
      B.line(`${slow} = call ptr @scr_i64_to_str(i64 ${x.name}, i64 10) cold`);
    } else {
      host.declare("declare ptr @scr_f64_to_scrstr(double)");
      B.line(`${slow} = call ptr @scr_f64_to_scrstr(double ${x.name}) cold`);
    }
  } else {
    const prefixSym = host.internLiteral(prefix);
    host.declare("declare ptr @scr_str_concat_f64(ptr, double)");
    if (x.type.kind === "i64") {
      const d = B.tmp();
      B.line(`${d} = sitofp i64 ${x.name} to double`);
      B.line(`${slow} = call ptr @scr_str_concat_f64(ptr ${prefixSym}, double ${d}) cold`);
    } else {
      B.line(`${slow} = call ptr @scr_str_concat_f64(ptr ${prefixSym}, double ${x.name}) cold`);
    }
  }
  B.br(ljoin);

  B.startBlock(ljoin);
  const joined = B.tmp();
  B.line(`${joined} = phi ptr [ ${fast}, %${lfast} ], [ ${slow}, %${lslow} ]`);
  return host.own({ name: joined, type: STRING });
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
