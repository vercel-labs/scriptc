import type { IrExpr, IrFunction, IrLocal, IrStmt } from "../../ir/ir.js";
import {
  integerArithmeticRange,
  withinInt32,
  withinUint32,
  type IntegerRange,
  type IntegerRanges,
  type IntegerSlotFacts,
} from "../../ir/integer-ranges.js";
import { everyExprChild, everyStmtChild } from "../../ir/traverse.js";

/** How an int32-stored local holds its value: the i32 bits of an int32
 * (`signed`) or of a uint32, and the range every write lands in. */
export interface Int32Local {
  signed: boolean;
  range: IntegerRange;
  /** The local's own i32 slot, when a fast copy keeps it in one of its own
   * instead of the function-wide slot (`int32LocalSlot`). */
  slot?: string;
  /** A parameter the body never writes: its incoming double is still
   * its value, so reads use it instead of widening the i32 again. */
  incoming?: boolean;
}

/** The range of the value an update stores. A postfix `x++`/`x--` yields the
 * old value while it stores that value plus one or minus one, so the
 * expression's own range is not the stored value's: only the shifted range
 * proves what the copy writes. A prefix form yields what it stores, and an
 * unwritten range stays unproven. */
function storedUpdateRange(
  update: IrExpr & { kind: "incDec" },
  ranges: IntegerRanges,
): IntegerRange | null {
  const yielded = ranges.get(update) ?? null;
  if (yielded === null || update.prefix) return yielded;
  return integerArithmeticRange(update.op, yielded, { min: 1, max: 1 });
}

/** Number locals whose every write is an exact int32 (or every write an
 * exact uint32), so an i32 slot can be their only storage. A read widens
 * the i32 back to the same double, which is exact because the range
 * analysis never proves -0, NaN or a fraction; integer consumers take the
 * i32 directly, and no double is carried through loops.
 *
 * A write qualifies through its proven range (analyzeIntegerRanges), or,
 * for an Int32 contract local, through the contract, which checked every
 * write with the same analysis. `++`/`--` qualify through the range of the
 * value they write. A parameter also needs a proof for its incoming value
 * (every call site, or its contract). For-of and catch bindings, captured,
 * boxed and TDZ locals keep their ordinary storage, as do async functions
 * and generators, whose locals live in frames the range analysis does not
 * follow (it proves nothing there). `excluded` names further locals the
 * caller reads through other storage. */
export function findInt32Locals(
  fn: IrFunction,
  ranges: IntegerRanges,
  facts: IntegerSlotFacts,
  excluded: ReadonlySet<string>,
): { locals: Map<string, Int32Local>; values: ReadonlySet<IrExpr> } {
  const result = new Map<string, Int32Local>();
  // The written values the proof covers; the emitter stores no other.
  const values = new Set<IrExpr>();
  if (fn.async || fn.generator || ranges.size === 0) return { locals: result, values };
  const captured = new Set(
    [...(fn.captures ?? []), ...(fn.classCaptures ?? [])].map((c) => c.localId),
  );
  const contract = (id: string): IntegerRange | null => facts.locals?.(id) ?? null;
  const writes = new Map<string, (IntegerRange | null)[]>();
  for (const local of fn.locals) {
    if (local.type.kind !== "f64" || local.boxed || local.tdz) continue;
    if (captured.has(local.id) || excluded.has(local.id)) continue;
    writes.set(local.id, []);
  }
  const params = new Set<string>();
  for (const param of fn.params) {
    const list = writes.get(param.localId);
    if (!list) continue;
    list.push(facts.params?.get(param.localId) ?? contract(param.localId));
    params.add(param.localId);
  }
  const write = (id: string, range: IntegerRange | null | undefined, value?: IrExpr): void => {
    const list = writes.get(id);
    if (!list) return;
    list.push(range ?? contract(id));
    if (value) values.add(value);
  };
  const expr = (node: IrExpr): boolean => {
    if (node.kind === "assignExpr") write(node.localId, ranges.get(node.value), node.value);
    else if (node.kind === "incDec") {
      // The analysis records the value the expression yields: the new
      // value for prefix forms, the old one for postfix forms, which store
      // the old value shifted by one.
      write(node.localId, storedUpdateRange(node, ranges), node);
    }
    return everyExprChild(node, expr, stmt);
  };
  const stmt = (node: IrStmt): boolean => {
    if (node.kind === "varDecl") {
      if (node.init) write(node.localId, ranges.get(node.init), node.init);
    } else if (node.kind === "assign") write(node.localId, ranges.get(node.value), node.value);
    else if (node.kind === "forOf") writes.get(node.localId)?.push(null);
    else if (node.kind === "tryCatch" && node.catchLocalId)
      writes.get(node.catchLocalId)?.push(null);
    return everyStmtChild(node, expr, stmt);
  };
  fn.body.every(stmt);
  for (const [id, list] of writes) {
    // An unwritten local is never read as a number.
    if (list.length === 0 || list.some((range) => range === null)) continue;
    const range = { min: Infinity, max: -Infinity };
    for (const write of list as IntegerRange[]) {
      range.min = Math.min(range.min, write.min);
      range.max = Math.max(range.max, write.max);
    }
    if (!withinInt32(range) && !withinUint32(range)) continue;
    const local: Int32Local = { signed: withinInt32(range), range };
    if (params.has(id) && list.length === 1) local.incoming = true;
    result.set(id, local);
  }
  return { locals: result, values };
}

/** Locals a loop declares and writes only from values the ranges prove in one
 * int32 or uint32 window, for a version's fast copy. The copy keeps them in
 * its own i32 slots; the checked copy keeps their doubles, where a read the
 * guard does not cover can still be NaN.
 *
 * A local qualifies when it is declared inside the loop body, is not boxed,
 * TDZ, captured or in `excluded`, and every write of it is a declaration, an
 * assignment or a `++`/`--` whose stored value the ranges prove. That is the
 * value the update writes, not the one its expression yields: a postfix
 * `d--` hands back `d` while it stores `d - 1`. */
export function findLoopInt32Locals(
  loop: IrStmt & { kind: "for" | "while" },
  body: readonly IrStmt[],
  locals: ReadonlyMap<string, IrLocal>,
  ranges: IntegerRanges,
  excluded: ReadonlySet<string>,
): { locals: Map<string, Int32Local>; values: ReadonlySet<IrExpr> } {
  const result = new Map<string, Int32Local>();
  const values = new Set<IrExpr>();
  const declared = new Set<string>();
  const writes = new Map<string, (IntegerRange | null)[]>();
  /** One write of `id`. It qualifies only through a range the analysis
   * proves for the written value, and only a qualified write may put that
   * value in the allowed set: the fast copy stores these without a check, so
   * a value whose range is unknown must never reach the set. */
  const written = (id: string, value: IrExpr | undefined, proved?: IntegerRange | null): void => {
    const ranges_: (IntegerRange | null)[] = writes.get(id) ?? [];
    const range = proved !== undefined ? proved : value ? (ranges.get(value) ?? null) : null;
    ranges_.push(range);
    writes.set(id, ranges_);
    if (value !== undefined && range !== null) values.add(value);
  };
  // The scan recurses through the whole subtree: an assignment nested in a
  // branch, a nested block or an expression writes the local just as the
  // statement-level one does, and a write the ranges cannot bound rejects the
  // local instead of leaving the copy with an unchecked truncation.
  const scanExpr = (e: IrExpr): boolean => {
    if (e.kind === "assignExpr") written(e.localId, e.value);
    // A postfix update stores the old value shifted by one, not the value
    // its own node yields; the range must cover what the copy writes.
    else if (e.kind === "incDec") written(e.localId, e, storedUpdateRange(e, ranges));
    return everyExprChild(e, scanExpr, scanStmt);
  };
  const scanStmt = (s: IrStmt): boolean => {
    if (s.kind === "varDecl") {
      declared.add(s.localId);
      written(s.localId, s.init ?? undefined);
    } else if (s.kind === "assign") written(s.localId, s.value);
    else if (s.kind === "forOf") written(s.localId, undefined);
    else if (s.kind === "tryCatch" && s.catchLocalId) written(s.catchLocalId, undefined);
    return everyStmtChild(s, scanExpr, scanStmt);
  };
  for (const statement of loop.body) scanStmt(statement);
  // A local the loop header names is not private to the copy.
  const header = new Set<string>();
  const headerExpr = (e: IrExpr): boolean => {
    if (e.kind === "varRef") header.add(e.localId);
    if (e.kind === "assignExpr" || e.kind === "incDec") header.add(e.localId);
    return true;
  };
  const headerStmt = (s: IrStmt): boolean => {
    if (s.kind === "varDecl" || s.kind === "assign" || s.kind === "forOf") header.add(s.localId);
    return true;
  };
  const stepped = loop as IrStmt & { kind: "for" };
  if (stepped.init) everyStmtChild(stepped.init, headerExpr, headerStmt);
  if (stepped.cond) everyExprChild(stepped.cond, headerExpr, headerStmt);
  if (stepped.update) everyStmtChild(stepped.update, headerExpr, headerStmt);
  // A binding the function reaches outside this loop (its value is read or
  // written elsewhere) still needs the double the rest of the function uses.
  const outside = new Set<string>();
  // The scan recurses: a read sits inside an expression of its own (a ternary,
  // a call's argument, a comma's result) and a statement can hold another
  // statement (a block, a branch, a case). Reading only the statements'
  // outermost expressions would miss the read and keep the value in an i32
  // slot the rest of the function never fills.
  const outsideExpr = (e: IrExpr): boolean => {
    if (e.kind === "varRef" || e.kind === "assignExpr" || e.kind === "incDec")
      outside.add(e.localId);
    return everyExprChild(e, outsideExpr, outsideStmt);
  };
  const outsideStmt = (s: IrStmt): boolean => {
    // The loop's own subtree is skipped, not the walk: answering false here
    // aborted the enclosing statement's siblings, so a read or assignment
    // after a versioned loop in a nested block was never seen and its local
    // was promoted into the fast copy.
    if (s === loop) return true;
    if (s.kind === "varDecl" || s.kind === "assign" || s.kind === "forOf") outside.add(s.localId);
    if (s.kind === "tryCatch" && s.catchLocalId) outside.add(s.catchLocalId);
    return everyStmtChild(s, outsideExpr, outsideStmt);
  };
  for (const statement of body)
    if (statement !== loop) everyStmtChild(statement, outsideExpr, outsideStmt);
  for (const id of declared) {
    if (header.has(id) || outside.has(id) || excluded.has(id)) continue;
    const local = locals.get(id);
    if (!local || local.type.kind !== "f64" || local.boxed || local.tdz) continue;
    const list = writes.get(id) ?? [];
    if (list.length === 0 || list.some((r) => r === null)) continue;
    let range: IntegerRange = list[0]!;
    for (const r of list.slice(1))
      range = { min: Math.min(range.min, r!.min), max: Math.max(range.max, r!.max) };
    if (withinInt32(range)) result.set(id, { signed: true, range });
    else if (withinUint32(range)) result.set(id, { signed: false, range });
  }
  return { locals: result, values };
}
