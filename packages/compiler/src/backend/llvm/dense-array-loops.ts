/* Dense array loops: a versioned copy of an index loop over an array whose
 * length the loop never changes.
 *
 * `for (let i = 0; i < a.length; i++) b[i] = a[i] * 2` reads its bound from
 * `a`, and every element access at the counter normally tests the index
 * against the array's hole-free prefix bound (`filled`, see
 * dense-array-access.ts) before it touches the slot. When the loop provably
 * never changes `a.length` (ir/array-length-stability.ts) and never moves or
 * cuts the storage of the arrays it indexes, one test before the loop covers
 * every pass: if `a.length` is at most each indexed array's `filled` bound,
 * every counter value the loop can reach (at least 0, below `a.length`)
 * names a present value in dense storage. The fast copy then reads and
 * replaces those slots directly, which leaves LLVM a loop without
 * per-element branches (vectorizable where the body allows it). The same
 * test bounds `a.length` by 2^31 - 1, so the fast copy's counter is an int32.
 * Arrays longer than that are sparse in practice (a dense one would need
 * 16 GB of slots) and take the ordinary copy, as does every array with a
 * hole, present undefined or sparse storage below `a.length`.
 *
 * A counted loop with another invariant limit, such as `j < n` after
 * `const n = a.length` or `j < 5`, is covered the same way: the test bounds
 * the loop's exclusive limit by 2^31 - 1 and by each indexed array's
 * `filled`, and the loop must provably never change any of their lengths.
 *
 * A two-counter loop closing in on itself, such as
 * `for (let i = 1, j = k - 1; i < j; i++, j--)`, indexes only between its
 * low counter's start and its high counter's: the low counter only rises
 * and stays below the high one, which only falls. Its test bounds the low
 * start below by 0 and the high start by 2^31 - 2 and below each indexed
 * array's `filled`, both starts being exact integers.
 *
 * An index that is not the counter but whose range is proven an exact
 * integer in `[0, 2^31 - 1]` is covered too (`a[i * n + k]`, `b[k * n + j]`
 * in a triple loop). The entry test then requires its largest value to be
 * below the array's `filled`, a constant comparison when the range is
 * constant. The fast copy reads and replaces those slots directly, exactly
 * as it does at the counter; a store at such an index leaves the header
 * alone because it lands below `filled`, and an undefined store still takes
 * the ordinary copy. */

import type { IrExpr, IrLocal, IrStmt } from "../../ir/ir.js";
import type { IntegerRange, IntegerRanges } from "../../ir/integer-ranges.js";
import { preservesArrayLength } from "../../ir/array-length-stability.js";
import { everyExpr, everyExprChild, everyStmtChild, everyStmtList } from "../../ir/traverse.js";
import type { IntegerCountedForLoop, IntegerPairedForLoop } from "../../ir/integer-loops.js";
import type { LlvmEmitterContext } from "./expr-context.js";
import { loadArrCount, SCR_ARR_FIELD } from "./common.js";
import { emitCountedLoopLimitChecked, emitStartIntegerTest } from "./counted-loops.js";

export const INT32_MAX = 2147483647;

export interface DenseArrayLoop {
  /** The loop's counter binding. */
  counter: string;
  /** The array whose length bounds the counter, or null for a counted loop
   * bounded by `limit`. */
  length: (IrExpr & { kind: "varRef" }) | null;
  /** The ascending counted loop whose invariant limit bounds the counter,
   * when `length` is null. */
  limit: IntegerCountedForLoop | null;
  /** Arrays whose accesses at the counter are proven to be inside the
   * hole-free prefix in the fast copy, with a read of each binding. */
  arrays: ReadonlyMap<string, IrExpr & { kind: "varRef" }>;
  /** The counter's range on every pass of the fast copy. */
  range: IntegerRange;
  /** A two-counter loop's high counter and both starts, when the counter
   * is its low one (`length` and `limit` are then null). */
  pair: DensePair | null;
  /** Index expressions outside the counter that the entry test covers:
   * each holds an exact integer in `[0, 2^31 - 1]` at every access, and
   * its largest value is below the receiving array's `filled`. */
  provenIndexes: ReadonlySet<IrExpr>;
  /** The largest proven index of each such expression's array. */
  numericMax: ReadonlyMap<string, number>;
  /** Facts for a cursor index in the fast copy: an exact integer in int32
   * range, so its lowering needs no round trip or exactness test. */
  ranges: ReadonlyMap<IrExpr, IntegerRange>;
  /** The counter's start when the entry test must prove it an exact
   * non-negative int32 (`for (let i = lo; i < hi; i++)`). */
  start: IrExpr | null;
  /** Cursors declared outside the loop whose entry value the test bounds by
   * `start` before the fast copy reads them. */
  cursorGuards: ReadonlySet<string>;
  /** A counter access on a double-slot array, which justifies the integer
   * counter in the fast copy. */
  numericCounter: boolean;
  /** Cursors used as an index in the fast copy. One increment per pass
   * makes such an index reach at most the loop's exclusive bound, so the
   * entry test requires `bound < filled` rather than `bound <= filled`. */
  cursorIndexes: ReadonlySet<string>;
}

/** The high counter of a two-counter dense loop, and the starts its entry
 * test bounds. */
export interface DensePair {
  high: string;
  lowStart: IrExpr;
  highStart: IrExpr;
}

/** The fast copy duplicates the loop; keep the duplicated code small. */
const MAX_LOOP_NODES = 160;

/** How a matched integer loop bounds its counter below `length.length`. */
export interface DenseLoopShape {
  counter: string;
  /** The array whose length bounds the counter, or null for `limit`. */
  length: (IrExpr & { kind: "varRef" }) | null;
  /** An ascending counted loop bounded by another invariant limit. */
  limit?: IntegerCountedForLoop;
  /** The counter's start, when the entry test must prove it an exact integer
   * in int32 range before the fast copy may run (an unproven start). */
  start?: IrExpr;
  /** The shape came from a guarded counted loop the ordinary lowering does
   * not version. Such a copy is worth emitting only to remove element
   * checks, so it needs a double-slot array. */
  fromFallback?: boolean;
  /** The counter's proven range on every pass of the ordinary loop; the
   * fast copy keeps its minimum, which must be at least 0. */
  range: IntegerRange;
  /** A two-counter loop's high counter and starts. */
  pair?: DensePair;
}

/** `length.length - c` (c an integer literal, 0 when absent). */
function lengthOffset(e: IrExpr): { receiver: IrExpr & { kind: "varRef" }; offset: number } | null {
  let offset = 0;
  if (
    e.kind === "bin" &&
    e.op === "-" &&
    e.right.kind === "numLit" &&
    Number.isSafeInteger(e.right.value)
  ) {
    offset = e.right.value;
    e = e.left;
  }
  return e.kind === "arrIntrinsic" &&
    e.method === "length" &&
    e.args.length === 0 &&
    e.receiver.kind === "varRef" &&
    e.receiver.type.kind === "array"
    ? { receiver: e.receiver, offset }
    : null;
}

/** The array bounding a counted loop's counter below its length: an
 * ascending loop compared below `a.length - c`, or a descending one starting
 * at `a.length - c` (c >= 1). Another ascending loop is bounded by its own
 * invariant limit. */
export function countedDenseShape(
  loop: IrStmt & { kind: "for" },
  counted: IntegerCountedForLoop,
): DenseLoopShape | null {
  if (counted.step > 0) {
    const bound = lengthOffset(counted.limit);
    if (!bound) {
      // An unproven start (`for (let i = lo; i < hi; i++)`) can hold any
      // double: the entry test proves it an exact non-negative int32, and
      // then every pass's counter lies in [0, min(limit, 2^31 - 1)).
      // A literal negative start can never pass the entry test; a runtime
      // one (`lo`) can, so the fast copy stays a version of the loop.
      const startTested =
        counted.range.min < 0 && !(counted.start.kind === "numLit" && counted.start.value < 0);
      if (counted.range.min < 0 && !startTested) return null;
      return {
        counter: counted.localId,
        length: null,
        limit: counted,
        ...(startTested ? { start: counted.start } : {}),
        range: startTested ? { min: 0, max: counted.range.max } : counted.range,
      };
    }
    if (bound.offset < (counted.inclusive ? 1 : 0)) return null;
    if (counted.range.min < 0) return null;
    return { counter: counted.localId, length: bound.receiver, range: counted.range };
  }
  if (counted.range.min < 0) return null;
  // The start is evaluated once, before the loop; the counter only falls.
  const start = lengthOffset(counted.start);
  if (!start || start.offset < 1 || loop.init?.kind !== "varDecl") return null;
  return { counter: counted.localId, length: start.receiver, range: counted.range };
}

/** The shape of a two-counter loop whose low counter rises and high
 * counter falls: both stay between the two starts, which the entry test
 * bounds, so the fast copy's counters lie in [0, 2^31 - 2]. */
export function pairedDenseShape(loop: IntegerPairedForLoop): DenseLoopShape {
  return {
    counter: loop.low.localId,
    length: null,
    range: { min: 0, max: INT32_MAX - 1 },
    pair: { high: loop.high.localId, lowStart: loop.low.start, highStart: loop.high.start },
  };
}

interface ElementRead {
  arr: IrExpr;
  index: IrExpr;
}

/** The array and index of a call of an element-reader helper
 * (`%arr.idxOr.*`, ir/int32-arrays.ts isElementReader): `a[i]` as
 * `number | undefined`. */
function elementReaderCall(e: IrExpr): ElementRead | null {
  if (e.kind !== "call" || !e.callee.startsWith("%arr.idxOr.") || e.args.length !== 2) return null;
  return { arr: e.args[0]!, index: e.args[1]! };
}

/** The array and index of an element read as `T | undefined`: an
 * element-reader call, or its body inlined for an int32 array
 * (`arrayState(a, i) === 1 ? wrap(a[i]) : wrap(undefined)`). */
function elementRead(e: IrExpr): ElementRead | null {
  const call = elementReaderCall(e);
  if (call) return call;
  if (e.kind !== "ternary") return null;
  const cond = e.cond;
  if (cond.kind !== "bin" || cond.op !== "===") return null;
  const state = cond.left,
    present = cond.right,
    wrapped = e.then,
    missing = e.else_;
  if (state.kind !== "arrayState" || present.kind !== "numLit" || present.value !== 1) return null;
  if (wrapped.kind !== "unionWrap" || missing.kind !== "unionWrap") return null;
  const value = wrapped.value;
  if (value.kind !== "arrayGet" || missing.value.kind !== "unitLit") return null;
  const same = (x: IrExpr, y: IrExpr): boolean =>
    x.kind === "varRef" && y.kind === "varRef" && x.localId === y.localId;
  return same(state.arr, value.arr) && same(state.index, value.index)
    ? { arr: state.arr, index: state.index }
    : null;
}

/** The present-undefined stores of `a[i] = b[j]!` as lowering spells it,
 * with the element read each one stores the missing arm of:
 *
 *   const v = %arr.idxOr(b, j);
 *   if (v is undefined) a[i] = undefined; else a[i] = v is number ? v : throw;
 *
 * The read's local is declared once in the same list as the `if`, and only
 * read after it. */
function missingElementStores(body: IrStmt[]): Map<IrStmt, ElementRead> {
  const result = new Map<IrStmt, ElementRead>();
  const writes = new Map<string, number>();
  const count = (id: string): void => void writes.set(id, (writes.get(id) ?? 0) + 1);
  const expr = (e: IrExpr): boolean => {
    if (e.kind === "assignExpr" || e.kind === "incDec") count(e.localId);
    return everyExprChild(e, expr, stmt);
  };
  const stmt = (s: IrStmt): boolean => {
    if (s.kind === "varDecl" || s.kind === "assign") count(s.localId);
    return everyStmtChild(s, expr, stmt);
  };
  body.every(stmt);
  const list = (stmts: IrStmt[]): void => {
    const reads = new Map<string, ElementRead>();
    for (const s of stmts) {
      if (s.kind === "varDecl" && s.init && writes.get(s.localId) === 1) {
        const read = elementRead(s.init);
        if (read) reads.set(s.localId, read);
      }
      if (s.kind === "if") {
        const store = missingArmStore(s, reads);
        if (store) result.set(store.stmt, store.read);
      }
      // Nested loops keep a loop out of the fast copy (matchDenseArrayLoop),
      // and other statement lists leave their stores unmatched.
      if (s.kind === "block") list(s.body);
      if (s.kind === "if") {
        list(s.then);
        if (s.else_) list(s.else_);
      }
    }
  };
  list(body);
  return result;
}

/** The present-undefined store of `if (v is undefined) a[i] = undefined;
 * else a[i] = v is number ? v : throw;`, with the read `v` holds. */
function missingArmStore(
  s: IrStmt & { kind: "if" },
  reads: ReadonlyMap<string, ElementRead>,
): { stmt: IrStmt; read: ElementRead } | null {
  const cond = s.cond;
  if (cond.kind !== "unionIsTag" || cond.negated || cond.value.kind !== "varRef") return null;
  const local = cond.value.localId;
  const read = reads.get(local);
  if (!read || s.then.length !== 1 || s.else_?.length !== 1) return null;
  const store = s.then[0]!,
    other = s.else_[0]!;
  if (store.kind !== "arraySetUndefined" || other.kind !== "arraySet") return null;
  const value = other.value;
  if (value.kind !== "ternary") return null;
  const test = value.cond,
    narrowed = value.then;
  if (test.kind !== "unionIsTag" || test.negated || test.tag === cond.tag) return null;
  if (test.value.kind !== "varRef" || test.value.localId !== local) return null;
  if (narrowed.kind !== "unionNarrow" || narrowed.tag !== test.tag) return null;
  return narrowed.type.kind === "f64" ? { stmt: store, read } : null;
}

/** Whether a limit-bounded loop can only keep or extend `receiver`'s
 * hole-free prefix: the binding is read solely as the receiver of element
 * reads, element stores and `length`/`getNumber`, never escapes to another
 * binding or a call, and no length-changing method or undefined store runs.
 * A checked store at an uncovered index may grow the array, but the indices
 * the entry test covers stay present, and the loop's bound is a stable
 * value rather than the array's length. */
function preservesPrefixStability(
  nodes: readonly (IrExpr | IrStmt)[],
  receiver: string,
  unaliased: ReadonlySet<string>,
): boolean {
  const expr = (e: IrExpr): boolean => {
    switch (e.kind) {
      case "arrayGet":
      case "arrayState":
      case "arrayHas":
        // A read of any array, including another name for this one, only
        // observes the prefix.
        return expr(e.index);
      case "arrIntrinsic":
        if (e.method === "length" || e.method === "getNumber") return e.args.every(expr);
        // Any other method may resize or move storage. It is harmless only
        // on a binding no other name can hold, and never on this one.
        return (
          e.receiver.kind === "varRef" &&
          e.receiver.localId !== receiver &&
          unaliased.has(e.receiver.localId) &&
          e.args.every(expr)
        );
      case "call":
        if (e.callee.startsWith("%union.narrow.")) return e.args.every(expr);
        return e.callee.startsWith("%arr.idxOr.") && e.args.length === 2 && e.args.every(expr);
      case "dynCall":
        // A dynamic call may run arbitrary user code, including a method
        // that resizes an array it was handed.
        return false;
      default:
        return everyExprChild(e, expr, stmt);
    }
  };
  const stmt = (s: IrStmt): boolean => {
    switch (s.kind) {
      case "arraySet":
        // A defined value never removes a present element; if another name
        // for this array receives it, it can only keep or extend the prefix.
        // An element store through a field could name an alias this proof
        // cannot follow, so only bindings are accepted.
        return s.arr.kind === "varRef" && expr(s.index) && expr(s.value);
      case "arraySetUndefined":
        // Live undefined stores disqualify their array (mayStoreUndefined);
        // one that reaches here is the dead missing arm of a proven read.
        return expr(s.index);
      case "assign":
        return expr(s.value);
      case "varDecl":
        return s.init === null || expr(s.init);
      default:
        return everyStmtChild(s, expr, stmt);
    }
  };
  return nodes.every((node) => ("type" in node ? expr(node as IrExpr) : stmt(node as IrStmt)));
}

/** Cursors an ascending counted loop keeps at or below its counter: locals
 * it only increments by one. A cursor declared inside the loop must start
 * from the counter's start (or an int32 literal, or another such cursor), so
 * it stays at most the counter. One declared before the loop (a partition
 * loop's `i`) carries a runtime entry test instead: an exact integer in
 * `[0, start]`. Either way it lies below `limit` on every pass, so an
 * element access at it lies below `filled`. */
interface CursorFacts {
  /** Cursors whose declared start proves they stay at or below the counter. */
  declared: ReadonlySet<string>;
  /** Cursors declared outside the loop, used when the entry test runs. */
  guarded: ReadonlySet<string>;
}

function counterCursors(
  loop: IrStmt & { kind: "for" },
  counted: IntegerCountedForLoop,
  locals: ReadonlyMap<string, IrLocal>,
): CursorFacts {
  const startLocal = counted.start.kind === "varRef" ? counted.start.localId : null;
  interface Writes {
    declarations: number;
    init: IrExpr | null;
    increments: number;
    onlyIncrements: boolean;
  }
  const writes = new Map<string, Writes>();
  const entry = (id: string): Writes => {
    let value = writes.get(id);
    if (value === undefined) {
      value = { declarations: 0, init: null, increments: 0, onlyIncrements: true };
      writes.set(id, value);
    }
    return value;
  };
  const stepOne = (value: IrExpr, id: string): boolean =>
    (value.kind === "bin" &&
      value.op === "+" &&
      value.left.kind === "varRef" &&
      value.left.localId === id &&
      value.right.kind === "numLit" &&
      value.right.value === 1) ||
    (value.kind === "bin" &&
      value.op === "+" &&
      value.right.kind === "varRef" &&
      value.right.localId === id &&
      value.left.kind === "numLit" &&
      value.left.value === 1);
  const visitor = {
    stmt: (s: IrStmt): boolean => {
      if (s.kind === "varDecl") {
        const w = entry(s.localId);
        w.declarations++;
        w.init = s.init;
      } else if (s.kind === "assign") {
        const w = entry(s.localId);
        if (stepOne(s.value, s.localId)) w.increments++;
        else w.onlyIncrements = false;
      }
      return true;
    },
    expr: (e: IrExpr): boolean => {
      if (e.kind === "incDec") {
        const w = entry(e.localId);
        if (e.op === "+") w.increments++;
        else w.onlyIncrements = false;
      } else if (e.kind === "assignExpr") {
        const w = entry(e.localId);
        if (stepOne(e.value, e.localId)) w.increments++;
        else w.onlyIncrements = false;
      }
      return true;
    },
  };
  if (loop.init) everyStmtList([loop.init], visitor);
  everyStmtList(loop.body, visitor);
  if (loop.update) everyStmtList([loop.update], visitor);
  if (loop.cond) everyExpr(loop.cond, visitor);
  const usable = (id: string): boolean => {
    const local = locals.get(id);
    return (
      id !== counted.localId &&
      local !== undefined &&
      local.type.kind === "f64" &&
      local.mutable &&
      !local.boxed &&
      !local.tdz
    );
  };
  const declared = new Set<string>();
  const guarded = new Set<string>();
  const accepts = (value: IrExpr): boolean =>
    (value.kind === "numLit" &&
      Number.isSafeInteger(value.value) &&
      value.value >= 0 &&
      value.value <= INT32_MAX - 1) ||
    (value.kind === "varRef" &&
      (value.localId === counted.localId ||
        value.localId === startLocal ||
        declared.has(value.localId) ||
        guarded.has(value.localId)));
  for (let changed = true; changed;) {
    changed = false;
    for (const [id, w] of writes) {
      if (declared.has(id) || guarded.has(id) || !w.onlyIncrements || !usable(id)) continue;
      if (w.declarations === 1 && w.init !== null && w.increments <= 1 && accepts(w.init)) {
        declared.add(id);
        changed = true;
      } else if (w.declarations === 0 && w.increments === 1) {
        // Tested at the loop entry: `0 <= i <= start`. Without an entry
        // start test (`shape.start`) there is nothing to compare against.
        guarded.add(id);
        changed = true;
      }
    }
  }
  return { declared, guarded };
}

/** Match the fast copy of a loop of the given shape. `initialized` holds the
 * bindings definitely assigned when the loop starts; `unaliased` the local
 * arrays no other binding holds. */
export function matchDenseArrayLoop(
  loop: IrStmt & { kind: "for" },
  shape: DenseLoopShape,
  locals: ReadonlyMap<string, IrLocal>,
  unaliased: ReadonlySet<string>,
  initialized: ReadonlySet<string>,
  ranges: IntegerRanges = new Map(),
): DenseArrayLoop | null {
  const { counter, length } = shape;
  const high = shape.pair?.high ?? null;
  const isCounter = (id: string): boolean => id === counter || id === high;
  if (shape.range.min < 0 || !loop.cond) return null;
  const cursorFacts =
    shape.limit === undefined
      ? { declared: new Set<string>(), guarded: new Set<string>() }
      : counterCursors(loop, shape.limit, locals);
  const cursors = new Set<string>();
  for (const id of cursorFacts.declared) cursors.add(id);
  if (shape.start !== undefined) for (const id of cursorFacts.guarded) cursors.add(id);
  const cursorGuards = new Set<string>();
  const cursorIndexes = new Set<string>();
  /** A counter access on a double-slot array: the fast copy's counter can
   * take the integer form for it. Reference and boolean arrays keep the
   * ordinary counter lowering. */
  let numericCounter = false;
  let nodes = 0,
    nested = false;
  const candidates = new Map<string, IrExpr & { kind: "varRef" }>();
  // Arrays written, resized, or indexed other than at the counter by an
  // element write.
  const disturbed = new Set<string>();
  // Indexes other than the counter whose proven range the entry test covers,
  // and the largest such index of each array they touch.
  const provenIndexes = new Set<IrExpr>();
  const numericMax = new Map<string, number>();
  const provenRanges = new Map<IrExpr, IntegerRange>();
  /** The largest value of an index proven an exact integer in int32 range,
   * or null when the analysis keeps no such fact. */
  const numericIndex = (index: IrExpr): number | null => {
    const range = ranges.get(index);
    if (range === undefined || range === null || range.min < 0 || range.max > INT32_MAX - 1)
      return null;
    return range.max;
  };
  /** A non-counter index may skip its check only on a double-slot array:
   * a store elsewhere in the loop cannot change the slot kind it reads. */
  const doubleSlots = (id: string): boolean => {
    const local = locals.get(id);
    return local?.type.kind === "array" && local.type.elem.kind === "f64";
  };
  const access = (arr: IrExpr, index: IrExpr): void => {
    if (arr.kind !== "varRef") return;
    if (index.kind === "varRef" && isCounter(index.localId)) {
      candidates.set(arr.localId, arr);
      if (doubleSlots(arr.localId)) {
        numericCounter = true;
        // An int32-range counter can carry the fact for its access lowering.
        // A wider one (an integer array loop's uint32 index) keeps the
        // binding's own integer form.
        if (shape.range.max <= INT32_MAX - 1)
          provenRanges.set(index, { min: 0, max: INT32_MAX - 1 });
      }
      return;
    }
    if (!doubleSlots(arr.localId)) return;
    if (index.kind === "varRef" && cursors.has(index.localId)) {
      candidates.set(arr.localId, arr);
      provenIndexes.add(index);
      provenRanges.set(index, { min: 0, max: INT32_MAX - 1 });
      cursorIndexes.add(index.localId);
      if (cursorFacts.guarded.has(index.localId)) cursorGuards.add(index.localId);
      return;
    }
    const max = numericIndex(index);
    if (max === null) return;
    candidates.set(arr.localId, arr);
    provenIndexes.add(index);
    const previous = numericMax.get(arr.localId);
    numericMax.set(arr.localId, previous === undefined ? max : Math.max(previous, max));
  };
  const missing = missingElementStores(loop.body);
  // The element reads behind the guarded present-undefined stores.
  const guards: ElementRead[] = [];
  // The arrays of the other present-undefined stores. The fast copy runs
  // them, and the slot each one writes leaves the hole-free prefix.
  const undefinedStores: IrExpr[] = [];
  const expr = (e: IrExpr): boolean => {
    if (++nodes > MAX_LOOP_NODES) return false;
    if (e.kind === "assignExpr" || e.kind === "incDec") disturbed.add(e.localId);
    if (e.kind === "arrayGet") access(e.arr, e.index);
    const reader = elementReaderCall(e);
    if (reader) access(reader.arr, reader.index);
    if (e.kind === "arrIntrinsic") {
      if (e.method === "getNumber" && e.args[0]) access(e.receiver, e.args[0]);
      else if (e.method !== "length" && e.receiver.kind === "varRef")
        disturbed.add(e.receiver.localId);
    }
    return everyExprChild(e, expr, stmt);
  };
  const stmt = (s: IrStmt): boolean => {
    if (++nodes > MAX_LOOP_NODES) return false;
    if (s.kind === "for" || s.kind === "while" || s.kind === "doWhile" || s.kind === "forOf")
      nested = true;
    if (s.kind === "assign" || s.kind === "varDecl") disturbed.add(s.localId);
    if (s.kind === "arraySet") {
      access(s.arr, s.index);
      // A store below the covered bound leaves the header alone: it neither
      // extends the length nor moves the storage. An index outside the
      // counter and the proven ranges may.
      // A store of a defined value never shrinks the hole-free prefix, so a
      // checked store at an uncovered index leaves the counter's proof
      // intact. A store that may widen an int32 array would change the slot
      // kind its coalesced accesses read, so those arrays keep the old rule.
      const arrLocal = s.arr.kind === "varRef" ? locals.get(s.arr.localId) : undefined;
      const f64Array = arrLocal?.type.kind === "array" && arrLocal.type.elem.kind === "f64";
      if (
        s.arr.kind === "varRef" &&
        !(
          s.index.kind === "varRef" &&
          (isCounter(s.index.localId) || cursors.has(s.index.localId))
        ) &&
        numericIndex(s.index) === null &&
        !f64Array
      )
        disturbed.add(s.arr.localId);
    }
    if (s.kind === "arraySetUndefined") {
      // A present undefined only where it stores a missing element read
      // (`a[i] = b[j]!`) the fast copy proves present: the store never runs
      // in it. The read, not the store's index, is what the proof covers.
      const read = missing.get(s);
      const coveredRead =
        read !== undefined &&
        read.arr.kind === "varRef" &&
        ((read.index.kind === "varRef" &&
          (isCounter(read.index.localId) || cursors.has(read.index.localId))) ||
          numericIndex(read.index) !== null);
      if (!coveredRead) undefinedStores.push(s.arr);
      else {
        access(s.arr, s.index);
        guards.push(read!);
      }
    }
    return everyStmtChild(s, expr, stmt);
  };
  if (!loop.body.every(stmt) || !expr(loop.cond) || nested) {
    return null;
  }
  const nodesOfLoop = [loop.cond, ...loop.body];
  if (
    length !== null &&
    !preservesArrayLength(
      nodesOfLoop,
      { receiver: length.localId, inRange: counter, inRangeExtra: cursors },
      locals,
      unaliased,
    )
  )
    return null;
  // A store through another name, such as `const b = a` or a field, lands
  // in `a` unless one of the two bindings is a local array no other binding
  // holds.
  const mayStoreUndefined = (id: string): boolean =>
    undefinedStores.some((arr) =>
      arr.kind === "varRef"
        ? arr.localId === id || (!unaliased.has(id) && !unaliased.has(arr.localId))
        : !unaliased.has(id),
    );
  const arrays = new Map<string, IrExpr & { kind: "varRef" }>();
  for (const [id, ref] of candidates) {
    const local = locals.get(id);
    if (
      !local ||
      local.type.kind !== "array" ||
      local.boxed ||
      local.tdz ||
      disturbed.has(id) ||
      mayStoreUndefined(id) ||
      (id !== length?.localId && !initialized.has(id))
    ) {
      continue;
    }
    // Without a bounding array the entry test reads each array's `filled`
    // once. The loop's bound is a stable value, so a store may only keep or
    // grow that prefix; the binding must not escape or change length.
    if (length === null && !preservesPrefixStability(nodesOfLoop, id, unaliased)) {
      continue;
    }
    arrays.set(id, ref);
  }
  if (arrays.size === 0) return null;
  // A shape the ordinary lowering does not version (a guarded counted loop,
  // or an unproven start) earns its copy only by removing element checks.
  // Reference and boolean slots keep the base emission untouched.
  if (shape.fromFallback === true || shape.start !== undefined) {
    let doubleCovered = false;
    for (const id of arrays.keys())
      if (doubleSlots(id)) {
        doubleCovered = true;
        break;
      }
    if (!doubleCovered) return null;
  }
  // Each guarded store's read must be one the fast copy proves present.
  for (const { arr, index } of guards)
    if (
      arr.kind !== "varRef" ||
      !arrays.has(arr.localId) ||
      !(
        (index.kind === "varRef" && (isCounter(index.localId) || cursors.has(index.localId))) ||
        numericIndex(index) !== null
      )
    )
      return null;
  return {
    counter,
    length,
    limit: length === null ? (shape.limit ?? null) : null,
    arrays,
    range: { min: shape.range.min, max: Math.min(shape.range.max, INT32_MAX - 1) },
    pair: shape.pair ?? null,
    provenIndexes,
    numericMax: (() => {
      const covered = new Map<string, number>();
      for (const [id, max] of numericMax) if (arrays.has(id)) covered.set(id, max);
      return covered;
    })(),
    ranges: provenRanges,
    start: shape.start ?? null,
    cursorGuards,
    cursorIndexes,
    numericCounter,
  };
}

/** The fast copy's entry test: the bounding length (or the counted loop's
 * exclusive limit) is at most 2^31 - 1 and at most every indexed array's
 * hole-free prefix bound. */
export function emitDenseLoopGuard(host: LlvmEmitterContext, loop: DenseArrayLoop): string {
  const B = host.B;
  const size = host.sizeType;
  const header = (array: string, field: number): string => {
    const ptr = B.tmp();
    B.line(`${ptr} = getelementptr inbounds %ScrArr, ptr ${array}, i32 0, i32 ${field}`);
    host.markMemoryPointer(ptr, "array:header");
    return ptr;
  };
  /** Require the array's hole-free prefix to hold its largest proven
   * non-counter index. Constant indexes make this a comparison of two
   * loaded values, independent of the loop's own limit. */
  const numericCoverage = (valid: string, id: string, array: string): string => {
    const max = loop.numericMax.get(id);
    if (max === undefined) return valid;
    const filledPtr = header(array, SCR_ARR_FIELD.filled),
      filled = B.tmp(),
      covered = B.tmp(),
      both = B.tmp();
    B.line(`${filled} = load i32, ptr ${filledPtr}${host.fieldAliasAttachment(filledPtr)}`);
    if (size === "i64") {
      const wide = B.tmp();
      B.line(`${wide} = zext i32 ${filled} to i64`);
      B.line(`${covered} = icmp slt i64 ${max}, ${wide}`);
    } else B.line(`${covered} = icmp slt i32 ${max}, ${filled}`);
    B.line(`${both} = and i1 ${valid}, ${covered}`);
    return both;
  };
  if (loop.pair !== null) {
    let valid = emitPairedDenseGuard(host, loop, loop.pair, header);
    for (const [id, ref] of loop.arrays)
      valid = numericCoverage(valid, id, host.emitStableReceiver(ref, []).name);
    return valid;
  }
  if (loop.length === null) {
    // A limit at or below the start runs no pass, and passes the test.
    const converted = emitCountedLoopLimitChecked(host, loop.limit!);
    const limit = converted.limit;
    const small = B.tmp();
    B.line(`${small} = icmp sle i64 ${limit}, ${INT32_MAX}`);
    const finite = B.tmp();
    B.line(`${finite} = and i1 ${small}, ${converted.ok}`);
    let valid = finite;
    let startInteger: string | null = null;
    if (loop.start !== null) {
      // An unproven start holds any double: require an exact int32 that is
      // not negative before the fast copy may read elements at the counter.
      const start = emitStartIntegerTest(host, loop.start, 0, INT32_MAX - 1);
      const both = B.tmp();
      B.line(`${both} = and i1 ${valid}, ${start.ok}`);
      valid = both;
      startInteger = start.integer;
    }
    // A cursor declared before the loop (a partition loop's `i`) is
    // proven at entry: an exact int32 in [0, start]. It then stays at most
    // the counter, which the limit test below keeps below every `filled`.
    for (const id of loop.cursorGuards) {
      const entry = emitStartIntegerTest(
        host,
        {
          kind: "varRef",
          localId: id,
          type: { kind: "f64" },
          loc: { file: "", start: 0, end: 0 },
        },
        0,
        INT32_MAX - 1,
      );
      const first = B.tmp();
      B.line(`${first} = and i1 ${valid}, ${entry.ok}`);
      valid = first;
      if (startInteger !== null) {
        const below = B.tmp();
        B.line(`${below} = icmp sle i64 ${entry.integer}, ${startInteger}`);
        const second = B.tmp();
        B.line(`${second} = and i1 ${valid}, ${below}`);
        valid = second;
      }
    }
    for (const [id, ref] of loop.arrays) {
      const array = host.emitStableReceiver(ref, []);
      const filledPtr = header(array.name, SCR_ARR_FIELD.filled),
        filled = B.tmp(),
        wide = B.tmp(),
        covered = B.tmp(),
        both = B.tmp();
      B.line(`${filled} = load i32, ptr ${filledPtr}${host.fieldAliasAttachment(filledPtr)}`);
      B.line(`${wide} = zext i32 ${filled} to i64`);
      // With a cursor index the loop's bound itself may be reached (a
      // cursor incremented once per pass is at most `limit`), so the entry
      // test needs the prefix strictly longer than the bound.
      B.line(
        `${covered} = icmp ${loop.cursorIndexes.size > 0 ? "slt" : "sle"} i64 ${limit}, ${wide}`,
      );
      B.line(`${both} = and i1 ${valid}, ${covered}`);
      valid = numericCoverage(both, id, array.name);
    }
    return valid;
  }
  const length = loop.length;
  const receiver = host.emitStableReceiver(length, []);
  const lenPtr = header(receiver.name, SCR_ARR_FIELD.len),
    len = B.tmp(),
    small = B.tmp();
  loadArrCount(host, len, lenPtr, host.fieldAliasAttachment(lenPtr));
  B.line(`${small} = icmp ule ${size} ${len}, ${INT32_MAX}`);
  let valid = small;
  for (const [id, ref] of loop.arrays) {
    const array = id === length.localId ? receiver : host.emitStableReceiver(ref, []);
    const filledPtr = header(array.name, SCR_ARR_FIELD.filled),
      filled = B.tmp(),
      covered = B.tmp(),
      both = B.tmp();
    B.line(`${filled} = load i32, ptr ${filledPtr}${host.fieldAliasAttachment(filledPtr)}`);
    let bound = filled;
    if (size === "i64") {
      bound = B.tmp();
      B.line(`${bound} = zext i32 ${filled} to i64`);
    }
    B.line(`${covered} = icmp ule ${size} ${len}, ${bound}`);
    B.line(`${both} = and i1 ${valid}, ${covered}`);
    valid = numericCoverage(both, id, array.name);
  }
  return valid;
}

/** A two-counter loop's entry test: both starts are exact integers, the
 * low one at least 0 and the high one at most 2^31 - 2 and below every
 * indexed array's hole-free prefix bound. The starts are stable values
 * (matchIntegerPairedForLoop), so evaluating them here again is unobservable. */
function emitPairedDenseGuard(
  host: LlvmEmitterContext,
  loop: DenseArrayLoop,
  pair: DensePair,
  header: (array: string, field: number) => string,
): string {
  const B = host.B;
  const start = (expr: IrExpr, min: number, max: number) =>
    emitStartIntegerTest(host, expr, min, max);
  const low = start(pair.lowStart, 0, INT32_MAX - 1);
  const high = start(pair.highStart, -1, INT32_MAX - 1);
  let valid = B.tmp();
  B.line(`${valid} = and i1 ${low.ok}, ${high.ok}`);
  for (const ref of loop.arrays.values()) {
    const array = host.emitStableReceiver(ref, []);
    const filledPtr = header(array.name, SCR_ARR_FIELD.filled),
      filled = B.tmp(),
      wide = B.tmp(),
      covered = B.tmp(),
      both = B.tmp();
    B.line(`${filled} = load i32, ptr ${filledPtr}${host.fieldAliasAttachment(filledPtr)}`);
    B.line(`${wide} = zext i32 ${filled} to i64`);
    B.line(`${covered} = icmp slt i64 ${high.integer}, ${wide}`);
    B.line(`${both} = and i1 ${valid}, ${covered}`);
    valid = both;
  }
  return valid;
}
