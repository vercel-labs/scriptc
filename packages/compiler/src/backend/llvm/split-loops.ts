import { STRING, type IrExpr, type IrFunction, type IrLocal, type IrStmt } from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";
import type { LlvmEmitterContext } from "./expr-context.js";

export type StringSplit = IrExpr & { kind: "strIntrinsic" };

export function stringSplit(value: IrExpr): StringSplit | null {
  return value.kind === "strIntrinsic" && value.method === "split" ? value : null;
}

/** An indexed (`for (let i = 0; i < a.length; i++) a[i]`) loop over a
 * split result that never becomes an array. The array is replaced by the
 * split cursor: each iteration yields the next piece, released by the
 * iteration's scope, and `a.length` asks the runtime for the piece count.
 * `pieceLocalId` is the loop body's `const x = a[i]` local; it takes the
 * cursor's reference for the iteration. */
export interface IndexedSplitLoop {
  arrayLocalId: string;
  indexLocalId: string;
  pieceLocalId: string;
  split: StringSplit;
}

interface IndexedSplitMatch extends IndexedSplitLoop {
  stmt: IrStmt & { kind: "for" };
  /** The loop body's dense read of `a[i]`. */
  arrayRef: IrExpr;
  indexRef: IrExpr;
  /** The `varRef` to a cached length local used as `cond.right`, if any. */
  lengthRef: IrExpr | null;
  lengthLocalId: string | null;
}

export interface SplitStreams {
  /** Split results whose array is never built: only the source and
   * separator snapshots are kept. */
  splits: Map<string, StringSplit>;
  /** Canonical indexed loops over those splits, by statement identity. */
  indexed: Map<IrStmt & { kind: "for" }, IndexedSplitLoop>;
  /** Locals initialized from `a[i]` in one of those loops: each holds the
   * iteration's piece. */
  pieceLocals: Set<string>;
  /** Cached `const n = a.length` declarations whose only reads are `cond.right`
   * of accepted indexed split loops: skipped so the cursor does not scan twice. */
  unusedLengthDecls: Set<IrStmt>;
}

interface CachedSplitLength {
  arrayLocalId: string;
  decl: IrStmt & { kind: "varDecl" };
  kind: "f64" | "i64" | "u64";
}

function exactZeroLiteral(e: IrExpr): boolean {
  if (e.kind !== "numLit" || e.value !== 0) return false;
  if (e.type.kind === "f64") return true;
  return (e.type.kind === "i64" || e.type.kind === "u64") && e.spelling === "0";
}

function exactOneLiteral(e: IrExpr): boolean {
  if (e.kind !== "numLit" || e.value !== 1) return false;
  if (e.type.kind === "f64") return true;
  return (e.type.kind === "i64" || e.type.kind === "u64") && e.spelling === "1";
}

/** Matches `a.length` or `int.f64ToI64(a.length)` / `int.f64ToU64(a.length)`. */
function splitLengthArrayId(
  value: IrExpr,
): { arrayLocalId: string; kind: "f64" | "i64" | "u64" } | null {
  if (
    value.kind === "arrIntrinsic" &&
    value.method === "length" &&
    value.receiver.kind === "varRef"
  ) {
    return { arrayLocalId: value.receiver.localId, kind: "f64" };
  }
  if (
    value.kind === "libCall" &&
    (value.fn === "int.f64ToI64" || value.fn === "int.f64ToU64") &&
    value.args.length === 1
  ) {
    const inner = value.args[0]!;
    if (
      inner.kind === "arrIntrinsic" &&
      inner.method === "length" &&
      inner.receiver.kind === "varRef"
    ) {
      return {
        arrayLocalId: inner.receiver.localId,
        kind: value.fn === "int.f64ToI64" ? "i64" : "u64",
      };
    }
  }
  return null;
}

function isVarRef(value: IrExpr | null | undefined, localId: string): boolean {
  return value?.kind === "varRef" && value.localId === localId;
}

/** The body's dense read of the counter's element: either the checked
 * `%arr.idxOr` helper or a direct `arrayGet` (the synthetic HOF helpers
 * read a hole-guarded element that way). */
function indexedSplitRead(
  value: IrExpr,
  arrayLocalId: string,
  indexLocalId: string,
): { arrayRef: IrExpr; indexRef: IrExpr } | null {
  const indexExpr = (e: IrExpr | undefined): IrExpr | undefined =>
    e?.kind === "libCall" &&
    (e.fn === "int.i64ToF64" || e.fn === "int.u64ToF64") &&
    e.args.length === 1
      ? e.args[0]
      : e;
  if (
    value.kind === "call" &&
    value.callee.startsWith("%arr.idxOr.") &&
    isVarRef(value.args[0], arrayLocalId) &&
    isVarRef(indexExpr(value.args[1]), indexLocalId)
  )
    return { arrayRef: value.args[0]!, indexRef: indexExpr(value.args[1])! };
  if (
    value.kind === "arrayGet" &&
    isVarRef(value.arr, arrayLocalId) &&
    isVarRef(indexExpr(value.index), indexLocalId)
  )
    return { arrayRef: value.arr, indexRef: indexExpr(value.index)! };
  return null;
}

/** The canonical `for (let i = 0; i < a.length; i++) { const x = a[i]; … }`
 * shape over a candidate split result: a zero start, a one-step increment,
 * and one dense index read whose result initializes a local directly in the
 * loop body. Every other use of the counter and the array is checked by
 * findSplitStreams. */
function matchIndexedSplitLoop(
  stmt: IrStmt & { kind: "for" },
  splits: Map<string, StringSplit>,
  lengthLocals: Map<string, CachedSplitLength>,
  isBoxedUnion: (unionId: string) => boolean,
): IndexedSplitMatch | null {
  const init = stmt.init;
  if (!init || init.kind !== "varDecl" || !init.init || !exactZeroLiteral(init.init)) return null;
  const counterKind = init.init.type.kind;
  if (counterKind !== "f64" && counterKind !== "i64" && counterKind !== "u64") return null;
  const indexLocalId = init.localId;
  const cond = stmt.cond;
  if (!cond || cond.kind !== "bin" || cond.op !== "<") return null;
  if (!isVarRef(cond.left, indexLocalId) || cond.left.type.kind !== counterKind) return null;
  let arrayLocalId: string | null = null;
  let lengthRef: IrExpr | null = null;
  let lengthLocalId: string | null = null;
  const directLen = splitLengthArrayId(cond.right);
  if (directLen !== null && directLen.kind === counterKind) {
    arrayLocalId = directLen.arrayLocalId;
  } else if (cond.right.kind === "varRef") {
    const cached = lengthLocals.get(cond.right.localId);
    if (cached !== undefined && cached.kind === counterKind) {
      arrayLocalId = cached.arrayLocalId;
      lengthRef = cond.right;
      lengthLocalId = cond.right.localId;
    }
  }
  if (arrayLocalId === null) return null;
  const split = splits.get(arrayLocalId);
  if (!split) return null;
  const update = stmt.update;
  if (!update || update.kind !== "assign" || update.localId !== indexLocalId) return null;
  if (
    update.value.kind !== "bin" ||
    update.value.op !== "+" ||
    update.value.type.kind !== counterKind ||
    !isVarRef(update.value.left, indexLocalId) ||
    !exactOneLiteral(update.value.right) ||
    update.value.right.type.kind !== counterKind
  )
    return null;
  // The piece binding must be the body's first statement: the cursor's
  // piece is created for the iteration, and a `continue` taken before the
  // binding would leave it unreleased.
  const body = stmt.body[0];
  if (body?.kind !== "varDecl" || !body.init) return null;
  const read = indexedSplitRead(body.init, arrayLocalId, indexLocalId);
  if (read === null) return null;
  // The piece local's representation must be the raw string pointer the
  // cursor yields. A union that the module represents as a tagged box (a
  // string-or-undefined key of a library's Map/Set, for example) would hold
  // a ScrUnion, and storing the raw pointer there makes every consumer read
  // string bytes as union fields. Such a loop keeps the eager array.
  if (body.init.type.kind === "union" && isBoxedUnion(body.init.type.unionId)) return null;
  return {
    arrayLocalId,
    indexLocalId,
    pieceLocalId: body.localId,
    split,
    stmt,
    arrayRef: read.arrayRef,
    indexRef: read.indexRef,
    lengthRef,
    lengthLocalId,
  };
}

/** Split results that are consumed without ever building their array: one
 * `for..of` over the result or one or more canonical indexed loops, plus
 * reads of `.length`. Any other reference (a call argument, a store, a
 * capture, a write, a second binding) keeps the ordinary eager array. The
 * array would only ever have held the same pieces, so dropping it changes no
 * observable behavior; pieces are still materialized one at a time for
 * consumers that need a string object. */
export function findSplitStreams(
  fn: IrFunction,
  isBoxedUnion: (unionId: string) => boolean = () => true,
): SplitStreams {
  const result: SplitStreams = {
    splits: new Map(),
    indexed: new Map(),
    pieceLocals: new Set(),
    unusedLengthDecls: new Set(),
  };
  if (fn.async || fn.generator) return result;
  // One index of the function's locals: the matches below ask for a local per
  // split declaration, per cached length declaration and per matched loop,
  // and a linear search per ask would make the walk quadratic in the
  // function's locals.
  const localsById = new Map(fn.locals.map((local) => [local.id, local]));
  const candidates = new Map<string, StringSplit>();
  everyStmtList(fn.body, {
    expr: () => true,
    stmt: (stmt) => {
      if (stmt.kind !== "varDecl" || !stmt.init) return true;
      const split = stringSplit(stmt.init);
      if (!split) return true;
      const local = localsById.get(stmt.localId);
      if (local && !local.mutable && !local.boxed && !local.tdz)
        candidates.set(stmt.localId, split);
      return true;
    },
  });
  if (candidates.size === 0) return result;
  // Immutable single-definition locals caching `a.length` (or `int.f64ToI64(a.length)`).
  const lengthCandidates = new Map<string, CachedSplitLength>();
  const lengthDefs = new Map<string, number>();
  const badLengthLocals = new Set<string>();
  everyStmtList(fn.body, {
    expr: (value) => {
      if (value.kind === "incDec" || value.kind === "assignExpr")
        badLengthLocals.add(value.localId);
      return true;
    },
    stmt: (stmt) => {
      if (stmt.kind === "assign") badLengthLocals.add(stmt.localId);
      if (stmt.kind !== "varDecl" || !stmt.init) return true;
      const len = splitLengthArrayId(stmt.init);
      if (len === null || !candidates.has(len.arrayLocalId)) {
        badLengthLocals.add(stmt.localId);
        return true;
      }
      lengthDefs.set(stmt.localId, (lengthDefs.get(stmt.localId) ?? 0) + 1);
      const local = localsById.get(stmt.localId);
      if (local && !local.mutable && !local.boxed && !local.tdz) {
        lengthCandidates.set(stmt.localId, {
          arrayLocalId: len.arrayLocalId,
          decl: stmt,
          kind: len.kind,
        });
      }
      return true;
    },
  });
  for (const id of [...lengthCandidates.keys()]) {
    if (lengthDefs.get(id) !== 1 || badLengthLocals.has(id)) lengthCandidates.delete(id);
  }
  const matched = new Map<IrStmt & { kind: "for" }, IndexedSplitMatch>();
  everyStmtList(fn.body, {
    expr: () => true,
    stmt: (stmt) => {
      if (stmt.kind !== "for") return true;
      const match = matchIndexedSplitLoop(stmt, candidates, lengthCandidates, isBoxedUnion);
      if (match) matched.set(stmt, match);
      return true;
    },
  });
  const definitions = new Map<string, number>();
  const writes = new Set<string>();
  const captures = new Set<string>();
  const forOfConsumers = new Map<string, number>();
  const allowedArrayRefs = new Set<IrExpr>();
  const indexLocals = new Set([...matched.values()].map((match) => match.indexLocalId));
  const indexUpdates = new Set([...matched.values()].map((match) => match.stmt.update));
  const badIndexWrites = new Set<string>();
  for (const match of matched.values()) allowedArrayRefs.add(match.arrayRef);
  everyStmtList(fn.body, {
    expr: (value) => {
      if (value.kind === "closure" || value.kind === "classRef")
        for (const id of value.captures ?? []) captures.add(id);
      if (value.kind === "incDec" && candidates.has(value.localId)) writes.add(value.localId);
      // Any write to the counter invalidates the loop: the cursor always
      // yields the next piece, so a body that moves `i` would run iterations
      // the original loop skips. Statement assigns are caught below; inc/dec
      // and assignment expressions (`f(i++)`, `f(i = 3)`, `(i += 2)`) here.
      if (
        (value.kind === "incDec" || value.kind === "assignExpr") &&
        indexLocals.has(value.localId)
      )
        badIndexWrites.add(value.localId);
      if (
        value.kind === "arrIntrinsic" &&
        value.method === "length" &&
        value.receiver.kind === "varRef" &&
        candidates.has(value.receiver.localId)
      )
        allowedArrayRefs.add(value.receiver);
      return true;
    },
    stmt: (stmt) => {
      if (stmt.kind === "varDecl" && candidates.has(stmt.localId))
        definitions.set(stmt.localId, (definitions.get(stmt.localId) ?? 0) + 1);
      if (stmt.kind === "assign" && candidates.has(stmt.localId)) writes.add(stmt.localId);
      if (
        stmt.kind === "forOf" &&
        stmt.iterable.kind === "varRef" &&
        candidates.has(stmt.iterable.localId)
      ) {
        forOfConsumers.set(
          stmt.iterable.localId,
          (forOfConsumers.get(stmt.iterable.localId) ?? 0) + 1,
        );
        allowedArrayRefs.add(stmt.iterable);
      }
      return true;
    },
  });
  // Every array reference must be one the streaming form accounts for. The
  // counter may be read anywhere in the loop (the synthetic forEach helper
  // passes it to the callback), but only the loop's own update may write it.
  const escaping = new Set<string>();
  everyStmtList(fn.body, {
    expr: (value) => {
      if (value.kind === "varRef" && candidates.has(value.localId) && !allowedArrayRefs.has(value))
        escaping.add(value.localId);
      return true;
    },
    stmt: (stmt) => {
      if (stmt.kind === "assign" && indexLocals.has(stmt.localId) && !indexUpdates.has(stmt))
        badIndexWrites.add(stmt.localId);
      return true;
    },
  });
  for (const [id, split] of candidates) {
    if (definitions.get(id) !== 1 || writes.has(id) || captures.has(id) || escaping.has(id))
      continue;
    const hasLoop = [...matched.values()].some((match) => match.arrayLocalId === id);
    if (hasLoop) {
      if (forOfConsumers.get(id) !== undefined) continue;
      let valid = true;
      for (const match of matched.values()) {
        if (match.arrayLocalId !== id) continue;
        const index = localsById.get(match.indexLocalId);
        if (
          badIndexWrites.has(match.indexLocalId) ||
          captures.has(match.indexLocalId) ||
          !index ||
          index.boxed ||
          index.tdz
        ) {
          valid = false;
          break;
        }
        const piece = localsById.get(match.pieceLocalId);
        if (
          !piece ||
          piece.mutable ||
          piece.boxed ||
          piece.tdz ||
          captures.has(match.pieceLocalId)
        ) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;
      result.splits.set(id, split);
      for (const [stmt, match] of matched) {
        if (match.arrayLocalId !== id) continue;
        result.indexed.set(stmt, {
          arrayLocalId: match.arrayLocalId,
          indexLocalId: match.indexLocalId,
          pieceLocalId: match.pieceLocalId,
          split: match.split,
        });
        result.pieceLocals.add(match.pieceLocalId);
      }
      continue;
    }
    if (forOfConsumers.get(id) === 1) result.splits.set(id, split);
  }
  // Any cached length local whose only references in the function are the
  // `cond.right` of accepted indexed split loops needs no `@scr_str_split_count`.
  const acceptedLengthRefs = new Set<IrExpr>();
  const acceptedLengthLocals = new Set<string>();
  for (const [stmt, match] of matched) {
    if (!result.indexed.has(stmt) || match.lengthRef === null || match.lengthLocalId === null)
      continue;
    acceptedLengthRefs.add(match.lengthRef);
    acceptedLengthLocals.add(match.lengthLocalId);
  }
  if (acceptedLengthLocals.size > 0) {
    const readElsewhere = new Set<string>();
    everyStmtList(fn.body, {
      expr: (value) => {
        if (
          value.kind === "varRef" &&
          acceptedLengthLocals.has(value.localId) &&
          !acceptedLengthRefs.has(value)
        )
          readElsewhere.add(value.localId);
        return true;
      },
      stmt: () => true,
    });
    for (const id of acceptedLengthLocals) {
      if (captures.has(id) || readElsewhere.has(id)) continue;
      const entry = lengthCandidates.get(id);
      if (entry !== undefined) result.unusedLengthDecls.add(entry.decl);
    }
  }
  return result;
}

/** Evaluate in source order, retaining even stable bindings: body updates
 * and unique-string concatenation must not alter either snapshot. Pending
 * exceptions still see frame-owned inputs until every argument succeeds. */
export interface SplitSnapshot {
  source: string;
  separator: string;
  limit: string;
}

export function emitSplitSnapshot(host: LlvmEmitterContext, split: StringSplit): SplitSnapshot {
  const source = host.emitExpr(split.receiver);
  const separator = host.emitExpr(split.args[0]!);
  const limit = host.emitExpr(split.args[1]!);
  host.declare("declare i32 @scr_to_uint32(double)");
  const converted = host.B.tmp();
  host.B.line(`${converted} = call i32 @scr_to_uint32(double ${limit.name})`);
  return { source: source.name, separator: separator.name, limit: converted };
}

export interface StoredSplitSnapshot {
  sourceSlot: string;
  separatorSlot: string;
  limitSlot: string;
}

/** Move snapshots into the declaration's lexical scope. Their ownership
 * then participates in normal, jumping and exceptional scope cleanup. */
export function storeSplitSnapshot(
  host: LlvmEmitterContext,
  snapshot: SplitSnapshot,
): StoredSplitSnapshot {
  const sourceSlot = host.B.slot(),
    separatorSlot = host.B.slot(),
    limitSlot = host.B.slot();
  host.B.entryAllocas.push(
    `${sourceSlot} = alloca ptr`,
    `${separatorSlot} = alloca ptr`,
    `${limitSlot} = alloca i32`,
  );
  host.B.line(`store ptr ${snapshot.source}, ptr ${sourceSlot}`);
  host.B.line(`store ptr ${snapshot.separator}, ptr ${separatorSlot}`);
  host.B.line(`store i32 ${snapshot.limit}, ptr ${limitSlot}`);
  host.toFrame({ name: snapshot.source, type: STRING });
  host.toFrame({ name: snapshot.separator, type: STRING });
  return { sourceSlot, separatorSlot, limitSlot };
}

export function loadSplitSnapshot(
  host: LlvmEmitterContext,
  snapshot: StoredSplitSnapshot,
): SplitSnapshot {
  const source = host.B.tmp(),
    separator = host.B.tmp(),
    limit = host.B.tmp();
  host.B.line(`${source} = load ptr, ptr ${snapshot.sourceSlot}`);
  host.B.line(`${separator} = load ptr, ptr ${snapshot.separatorSlot}`);
  host.B.line(`${limit} = load i32, ptr ${snapshot.limitSlot}`);
  return { source, separator, limit };
}

/** Each loop entry restarts a split result, including repeated execution
 * of the single syntactic consumer. No cursor owns heap memory. */
export function emitSplitCursor(host: LlvmEmitterContext, snapshot: SplitSnapshot): string {
  const cursor = host.B.slot();
  host.B.entryAllocas.push(`${cursor} = alloca { ${host.sizeType}, i32, i32, [4 x i8] }`);
  host.declare("declare void @scr_str_split_cursor_init(ptr, i32)");
  host.B.line(`call void @scr_str_split_cursor_init(ptr ${cursor}, i32 ${snapshot.limit})`);
  return cursor;
}

export function emitSplitNext(
  host: LlvmEmitterContext,
  snapshot: SplitSnapshot,
  cursor: string,
  scratch: string,
): string {
  const piece = host.B.tmp();
  host.declare("declare ptr @scr_str_split_cursor_next(ptr, ptr, ptr, ptr)");
  host.B.line(
    `${piece} = call ptr @scr_str_split_cursor_next(ptr ${snapshot.source}, ptr ${snapshot.separator}, ptr ${cursor}, ptr ${scratch})`,
  );
  return piece;
}

export function emitSplitScratch(host: LlvmEmitterContext): string {
  const scratch = host.B.slot();
  host.B.entryAllocas.push(`${scratch} = alloca ptr`);
  host.B.line(`store ptr null, ptr ${scratch}`);
  host.ownSlot(scratch, STRING);
  return scratch;
}

export interface SplitSpan {
  bytes: string;
  length: string;
  scratch: string;
}

/** A private immutable key can stay as input bytes until a string consumer
 * needs it. Captures and writes retain the ordinary eager piece binding. */
export function canDeferSplitPiece(
  loop: IrStmt & { kind: "forOf" },
  local: IrLocal | undefined,
): boolean {
  if (!local || local.mutable || local.boxed || local.tdz) return false;
  let lookup = false;
  let safe = true;
  let remaining = 320;
  everyStmtList(loop.body, {
    expr: (value) => {
      if (--remaining < 0) {
        safe = false;
        return false;
      }
      if (
        (value.kind === "closure" || value.kind === "classRef") &&
        value.captures?.includes(loop.localId)
      )
        safe = false;
      if (
        (value.kind === "assignExpr" || value.kind === "incDec") &&
        value.localId === loop.localId
      )
        safe = false;
      if (
        value.kind === "mapIntrinsic" &&
        value.method === "get" &&
        value.receiver.type.kind === "map" &&
        value.receiver.type.key.kind === "string" &&
        value.receiver.type.value.kind !== "dyn" &&
        value.args[0]?.kind === "varRef" &&
        value.args[0].localId === loop.localId
      )
        lookup = true;
      return true;
    },
    stmt: (stmt) => {
      if (--remaining < 0) {
        safe = false;
        return false;
      }
      if (
        (stmt.kind === "assign" || stmt.kind === "varDecl" || stmt.kind === "forOf") &&
        stmt.localId === loop.localId
      )
        safe = false;
      return true;
    },
  });
  return safe && lookup;
}

export function emitSplitSpanNext(
  host: LlvmEmitterContext,
  snapshot: SplitSnapshot,
  cursor: string,
  lengthSlot: string,
): string {
  const bytes = host.B.tmp();
  host.declare("declare ptr @scr_str_split_cursor_span(ptr, ptr, ptr, ptr)");
  host.B.line(
    `${bytes} = call ptr @scr_str_split_cursor_span(ptr ${snapshot.source}, ptr ${snapshot.separator}, ptr ${cursor}, ptr ${lengthSlot})`,
  );
  return bytes;
}

/** The loop slot owns exactly one materialization, on whichever control-flow
 * path first requests it. Repeated and escaping reads retain that owner. */
export function materializeSplitPiece(
  host: LlvmEmitterContext,
  localId: string,
  span: SplitSpan,
): void {
  const B = host.B;
  const slot = host.binding(localId).slot;
  const current = B.tmp(),
    absent = B.tmp();
  B.line(`${current} = load ptr, ptr ${slot}`);
  B.line(`${absent} = icmp eq ptr ${current}, null`);
  const create = B.newLabel("split.materialize"),
    ready = B.newLabel("split.ready");
  B.condBr(absent, create, ready);
  B.startBlock(create);
  const piece = B.tmp();
  host.declare(`declare ptr @scr_str_split_materialize(ptr, ${host.sizeType}, ptr)`);
  B.line(
    `${piece} = call ptr @scr_str_split_materialize(ptr ${span.bytes}, ${host.sizeType} ${span.length}, ptr ${span.scratch})`,
  );
  B.line(`store ptr ${piece}, ptr ${slot}`);
  B.br(ready);
  B.startBlock(ready);
}
