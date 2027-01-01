/* Scalar-only string concatenation locals.
 *
 * A stable local initialized from `a + b` whose every use is `.length` or
 * `.charCodeAt(i)` needs no concatenated heap allocation: snapshot both input
 * strings for the local's lexical scope, answer `.length` as the sum of their
 * UTF-16 lengths, and answer `.charCodeAt(i)` by dispatching `i` across the
 * seam with exact ECMAScript `ToIntegerOrInfinity` semantics (NaN/-0.9 -> 0,
 * negative/-Inf/+Inf/OOB -> NaN, UTF-16 code units unchanged across seams). */

import type { IrExpr, IrFunction, IrStmt } from "../../ir/ir.js";
import { everyExprChild, everyStmtChild, everyStmtList } from "../../ir/traverse.js";
import type { CallLifetimes } from "./call-lifetimes.js";
import { f64Lit } from "./common.js";
import type { LlValue, LlvmEmitterContext } from "./expr-context.js";
import { STRING_CHAR_CODE_AT_DECL, STRING_UTF16_LEN_DECL } from "./string-reads.js";

export type ScalarConcat = IrExpr & { kind: "strConcat" };

export interface StringConcatSnapshot {
  leftSlot: string;
  rightSlot: string;
}

/** Stable locals initialized by `strConcat` whose only uses are `.length` and
 * `.charCodeAt(i)`. Escapes, captures, writes, suspension, and all other
 * string consumers keep the ordinary materialized concatenation. */
export function findScalarStringConcats(
  fn: IrFunction,
  lifetimes: CallLifetimes,
): Map<string, ScalarConcat> {
  const concats = new Map<string, ScalarConcat>();
  if (fn.async || fn.generator) return concats;
  const bindings = lifetimes.bindings.get(fn.name);
  everyStmtList(fn.body, {
    expr: () => true,
    stmt: (stmt) => {
      if (stmt.kind === "varDecl" && bindings?.has(stmt.localId) && stmt.init?.kind === "strConcat")
        concats.set(stmt.localId, stmt.init);
      return true;
    },
  });
  if (concats.size === 0) return concats;
  const invalid = new Set<string>();
  function expr(value: IrExpr): boolean {
    if (
      value.kind === "strIntrinsic" &&
      (value.method === "length" || value.method === "charCodeAt") &&
      value.receiver.kind === "varRef" &&
      concats.has(value.receiver.localId)
    ) {
      value.args.forEach(expr);
      return true;
    }
    if (value.kind === "varRef" && concats.has(value.localId)) invalid.add(value.localId);
    if (value.kind === "closure" || value.kind === "classRef")
      for (const id of value.captures ?? []) invalid.add(id);
    return everyExprChild(value, expr, stmt);
  }
  function stmt(value: IrStmt): boolean {
    return everyStmtChild(value, expr, stmt);
  }
  fn.body.forEach(stmt);
  for (const id of invalid) concats.delete(id);
  return concats;
}

/** Snapshot both input strings in source order and transfer their +1 frame
 * ownership into scope-owned slots so later appends to either source local
 * cannot mutate the snapshot. Reuses one slot pair per local across speculative
 * loop copies so a bailout after declaration reads and releases the stored
 * pointers rather than uninitialized stack slots. */
export function emitStringConcatSnapshot(
  host: LlvmEmitterContext,
  localId: string,
  concat: ScalarConcat,
): StringConcatSnapshot {
  const B = host.B;
  const left = host.emitExpr(concat.left);
  const right = host.emitExpr(concat.right);
  const existing = host.stringConcats.get(localId);
  const leftSlot = existing ? existing.leftSlot : B.slot();
  const rightSlot = existing ? existing.rightSlot : B.slot();
  if (!existing) {
    B.entryAllocas.push(
      `${leftSlot} = alloca ptr`,
      `store ptr null, ptr ${leftSlot}`,
      `${rightSlot} = alloca ptr`,
      `store ptr null, ptr ${rightSlot}`,
    );
  }
  B.line(`store ptr ${left.name}, ptr ${leftSlot}`);
  B.line(`store ptr ${right.name}, ptr ${rightSlot}`);
  host.toFrame(left);
  host.toFrame(right);
  return { leftSlot, rightSlot };
}

export function emitStringConcatRead(
  host: LlvmEmitterContext,
  value: IrExpr & { kind: "strIntrinsic" },
): LlValue | null {
  if (value.receiver.kind !== "varRef") return null;
  const snapshot = host.stringConcats.get(value.receiver.localId);
  if (!snapshot) return null;
  const B = host.B;
  host.declare(STRING_UTF16_LEN_DECL);
  if (value.method === "length") {
    const l = B.tmp(),
      r = B.tmp(),
      ll = B.tmp(),
      rl = B.tmp(),
      sum = B.tmp();
    B.line(`${l} = load ptr, ptr ${snapshot.leftSlot}`);
    B.line(`${r} = load ptr, ptr ${snapshot.rightSlot}`);
    B.line(`${ll} = call double @sc_str_utf16_len(ptr ${l})`);
    B.line(`${rl} = call double @sc_str_utf16_len(ptr ${r})`);
    B.line(`${sum} = fadd double ${ll}, ${rl}`);
    return { name: sum, type: value.type };
  }
  if (value.method !== "charCodeAt") return null;
  const arg = value.args[0] ? host.emitExpr(value.args[0]) : { name: f64Lit(0) };
  host.declare(STRING_CHAR_CODE_AT_DECL);
  host.declare("declare double @llvm.trunc.f64(double)");
  const l = B.tmp(),
    ll = B.tmp(),
    isNaN = B.tmp(),
    trunc = B.tmp(),
    idx = B.tmp(),
    inLeft = B.tmp();
  B.line(`${l} = load ptr, ptr ${snapshot.leftSlot}`);
  B.line(`${ll} = call double @sc_str_utf16_len(ptr ${l})`);
  B.line(`${isNaN} = fcmp uno double ${arg.name}, ${arg.name}`);
  B.line(`${trunc} = call double @llvm.trunc.f64(double ${arg.name})`);
  B.line(`${idx} = select i1 ${isNaN}, double 0.0, double ${trunc}`);
  B.line(`${inLeft} = fcmp olt double ${idx}, ${ll}`);
  const lleft = B.newLabel("ccat.l"),
    lright = B.newLabel("ccat.r"),
    ldone = B.newLabel("ccat.j");
  B.condBr(inLeft, lleft, lright);
  B.startBlock(lleft);
  const lv = B.tmp();
  B.line(`${lv} = call double @sc_str_char_code_at(ptr ${l}, double ${idx})`);
  B.br(ldone);
  B.startBlock(lright);
  const r = B.tmp(),
    ridx = B.tmp(),
    rv = B.tmp();
  B.line(`${r} = load ptr, ptr ${snapshot.rightSlot}`);
  B.line(`${ridx} = fsub double ${idx}, ${ll}`);
  B.line(`${rv} = call double @sc_str_char_code_at(ptr ${r}, double ${ridx})`);
  B.br(ldone);
  B.startBlock(ldone);
  const res = B.tmp();
  B.line(`${res} = phi double [ ${lv}, %${lleft} ], [ ${rv}, %${lright} ]`);
  return { name: res, type: value.type };
}
