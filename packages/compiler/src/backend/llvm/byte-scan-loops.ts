import type { IrExpr, IrLocal, IrStmt } from "../../ir/ir.js";
import type { LlvmEmitterContext } from "./expr-context.js";
import { InternalCompilerError } from "../../errors.js";
import { emitBytesData } from "./expr-bytes.js";

/* Byte-chunk scans over proven byte storage.

 * `for (let i = start; i < text.length; i++) { const c = text.charCodeAt(i);
 * if (pred(c)) … }` reads one UTF-16 unit at a time, and a `Uint8Array` scan
 * reads one byte at a time. Both run 16 lanes at once here: a whole chunk is
 * loaded, the predicate becomes a lane mask, and the mask's popcount or
 * lowest set bit is the answer, with the rest of the loop left as it is.
 *
 * The vector loop is a *prefix*: it consumes the chunks that lie wholly
 * inside the bound, adds the matches it found (or stops the counter on the
 * first one), and then the ordinary scalar loop finishes the tail. Nothing
 * after the loop can tell the difference, and the prefix never reads past
 * the bound.

 * Only the shapes whose semantics are fixed by one value are accepted: a
 * predicate over the current code unit made of comparisons with literals,
 * joined by `&&`/`||`; a counter incremented by one; and either a count
 * `acc += 1` or a `return i` as the body's only effect. Anything else keeps
 * the current loop. */

/** A union of inclusive code-unit ranges, in increasing order. */
export type ByteRanges = readonly (readonly [number, number])[];

export interface ByteScanPlan {
  kind: "count" | "find";
  counterId: string;
  /** The counted local a count loop increments. */
  accumulatorId?: string;
  /** The receiver the read and the loop bound both name. */
  receiverId: string;
  receiverKind: "string" | "bytes";
  /** Unit ranges for the predicate; every lane value outside them rejects. */
  ranges: ByteRanges;
  /** The largest code unit a lane holds: 0xff for bytes, 0xffff for units. */
  maxUnit: number;
}

function rangesFor(maxUnit: number, parts: readonly (readonly [number, number])[]): ByteRanges {
  const sorted = [...parts].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [lo, hi] of sorted) {
    if (lo > hi || hi < 0 || lo > maxUnit) continue;
    const clamped: [number, number] = [Math.max(0, lo), Math.min(maxUnit, hi)];
    const last = merged[merged.length - 1];
    if (last !== undefined && clamped[0] <= last[1] + 1) last[1] = Math.max(last[1], clamped[1]);
    else merged.push(clamped);
  }
  return merged;
}

function complement(maxUnit: number, ranges: ByteRanges): ByteRanges {
  const out: [number, number][] = [];
  let next = 0;
  for (const [lo, hi] of ranges) {
    if (lo > next) out.push([next, lo - 1]);
    next = Math.max(next, hi + 1);
  }
  if (next <= maxUnit) out.push([next, maxUnit]);
  return out;
}

function intersect(a: ByteRanges, b: ByteRanges, maxUnit: number): ByteRanges {
  const parts: [number, number][] = [];
  for (const [alo, ahi] of a)
    for (const [blo, bhi] of b) {
      const lo = Math.max(alo, blo),
        hi = Math.min(ahi, bhi);
      if (lo <= hi) parts.push([lo, hi]);
    }
  return rangesFor(maxUnit, parts);
}

/** The ranges a comparison of the read value with a literal accepts, or
 * null when the right side is not a literal. */
function comparisonRanges(
  op: Extract<IrExpr, { kind: "bin" }>["op"],
  literal: number,
  maxUnit: number,
): ByteRanges | null {
  if (!Number.isInteger(literal)) return null;
  switch (op) {
    case "===":
      return rangesFor(maxUnit, [[literal, literal]]);
    case "!==":
      return complement(maxUnit, rangesFor(maxUnit, [[literal, literal]]));
    case "<":
      return rangesFor(maxUnit, [[0, literal - 1]]);
    case "<=":
      return rangesFor(maxUnit, [[0, literal]]);
    case ">":
      return rangesFor(maxUnit, [[literal + 1, maxUnit]]);
    case ">=":
      return rangesFor(maxUnit, [[literal, maxUnit]]);
    default:
      return null;
  }
}

/** The ranges a predicate over `localId` accepts, or null when the tree is
 * not a pure comparison chain (calls, other bindings, arithmetic). */
function predicateRanges(e: IrExpr, localId: string, maxUnit: number): ByteRanges | null {
  if (e.kind === "toBool") return predicateRanges(e.operand, localId, maxUnit);
  if (e.kind === "logical") {
    const left = predicateRanges(e.left, localId, maxUnit),
      right = predicateRanges(e.right, localId, maxUnit);
    if (left === null || right === null) return null;
    if (e.op === "||") return rangesFor(maxUnit, [...left, ...right]);
    if (e.op === "&&") return intersect(left, right, maxUnit);
    return null;
  }
  if (e.kind !== "bin") return null;
  const valueIs = (x: IrExpr): boolean => x.kind === "varRef" && x.localId === localId;
  const literal = (x: IrExpr): number | null =>
    x.kind === "numLit" && typeof x.value === "number" ? x.value : null;
  if (valueIs(e.left)) {
    const lit = literal(e.right);
    return lit === null ? null : comparisonRanges(e.op, lit, maxUnit);
  }
  if (valueIs(e.right)) {
    const lit = literal(e.left);
    if (lit === null) return null;
    const flipped: Record<string, Extract<IrExpr, { kind: "bin" }>["op"]> = {
      "<": ">",
      "<=": ">=",
      ">": "<",
      ">=": "<=",
      "===": "===",
      "!==": "!==",
    };
    const op = flipped[e.op];
    return op === undefined ? null : comparisonRanges(op, lit, maxUnit);
  }
  return null;
}

/** The receiver a string or byte read names, when it is a plain binding. */
function readReceiver(
  e: IrExpr,
  counterId: string,
): { receiverId: string; kind: "string" | "bytes"; maxUnit: number } | null {
  if (e.kind !== "strIntrinsic" && e.kind !== "bytesIntrinsic") return null;
  if (e.receiver.kind !== "varRef") return null;
  if (
    e.method !== (e.kind === "strIntrinsic" ? "charCodeAt" : "get") ||
    e.args.length !== 1 ||
    e.args[0]!.kind !== "varRef" ||
    e.args[0]!.localId !== counterId
  )
    return null;
  const type = e.receiver.type;
  if (e.kind === "strIntrinsic")
    return type.kind === "string"
      ? { receiverId: e.receiver.localId, kind: "string", maxUnit: 0xffff }
      : null;
  if (type.kind !== "bytes" || (type.elem !== "u8" && type.elem !== "u8c")) return null;
  return { receiverId: e.receiver.localId, kind: "bytes", maxUnit: 0xff };
}

/** The loop's `i < receiver.length` bound, with the same receiver as the
 * read, or null. */
function boundedBySameReceiver(cond: IrExpr, receiverId: string): boolean {
  if (cond.kind !== "bin" || (cond.op !== "<" && cond.op !== "<=")) return false;
  const bound = cond.right;
  if (bound.kind !== "strIntrinsic" && bound.kind !== "bytesIntrinsic") return false;
  if (bound.method !== "length" && bound.method !== "byteLength") return false;
  return bound.receiver.kind === "varRef" && bound.receiver.localId === receiverId;
}

/** A local a write may target as the scan's accumulator. */
function accumulatorOf(
  stmt: IrStmt,
  counterId: string,
  locals: ReadonlyMap<string, IrLocal>,
): string | null {
  const local = (id: string): IrLocal | undefined => {
    const found = locals.get(id);
    return found !== undefined && found.boxed !== true && found.tdz !== true ? found : undefined;
  };
  const bump = (id: string, value: IrExpr | null): string | null => {
    if (id === counterId) return null;
    const acc = local(id);
    if (acc === undefined || acc.type.kind !== "f64") return null;
    if (value === null) return id;
    if (value.kind !== "bin" || value.op !== "+") return null;
    const one = (x: IrExpr): boolean => x.kind === "numLit" && x.value === 1;
    if (value.left.kind === "varRef" && value.left.localId === id && one(value.right)) return id;
    if (value.right.kind === "varRef" && value.right.localId === id && one(value.left)) return id;
    return null;
  };
  if (stmt.kind === "assign") return bump(stmt.localId, stmt.value);
  if (stmt.kind === "exprStmt" && stmt.expr.kind === "incDec" && stmt.expr.op === "+")
    return bump(stmt.expr.localId, null);
  return null;
}

/** The `c = read(i)` declaration a scan body starts with, or null. */
function readDecl(
  stmt: IrStmt,
  counterId: string,
): {
  localId: string;
  receiver: { receiverId: string; kind: "string" | "bytes"; maxUnit: number };
} | null {
  if (stmt.kind !== "varDecl" || stmt.init === null) return null;
  const receiver = readReceiver(stmt.init, counterId);
  return receiver === null ? null : { localId: stmt.localId, receiver };
}

/** A count or find loop this pass can scan in chunks, or null. */
export function matchByteScanLoop(
  loop: IrStmt & { kind: "for" },
  locals: ReadonlyMap<string, IrLocal>,
): ByteScanPlan | null {
  if (loop.init?.kind !== "varDecl" || loop.cond === null || loop.update?.kind !== "assign")
    return null;
  const counterId = loop.init.localId;
  const update = loop.update.value;
  if (
    loop.update.localId !== counterId ||
    update.kind !== "bin" ||
    update.op !== "+" ||
    update.left.kind !== "varRef" ||
    update.left.localId !== counterId ||
    update.right.kind !== "numLit" ||
    update.right.value !== 1
  )
    return null;
  if (
    loop.cond.kind !== "bin" ||
    loop.cond.left.kind !== "varRef" ||
    loop.cond.left.localId !== counterId
  )
    return null;
  if (loop.body.length !== 2) return null;
  const decl = readDecl(loop.body[0]!, counterId);
  const branch = loop.body[1]!;
  if (decl === null || branch.kind !== "if" || branch.else_ !== null) return null;
  if (!boundedBySameReceiver(loop.cond, decl.receiver.receiverId)) return null;
  const ranges = predicateRanges(branch.cond, decl.localId, decl.receiver.maxUnit);
  if (ranges === null || ranges.length === 0) return null;
  const base = {
    counterId,
    receiverId: decl.receiver.receiverId,
    receiverKind: decl.receiver.kind,
    ranges,
    maxUnit: decl.receiver.maxUnit,
  } as const;
  if (branch.then.length !== 1) return null;
  const only = branch.then[0]!;
  if (only.kind === "return") {
    const value = only.value;
    if (value?.kind === "varRef" && value.localId === counterId) return { kind: "find", ...base };
    return null;
  }
  const accumulatorId = accumulatorOf(only, counterId, locals);
  return accumulatorId === null ? null : { kind: "count", ...base, accumulatorId };
}

/** One `i8`/`i16` lane vector of a repeated literal. */
function splat(lanes: number, bits: 8 | 16, value: number): string {
  return `<${Array.from({ length: lanes }, () => `i${bits} ${value}`).join(", ")}>`;
}

/** The lane mask expression for the plan's ranges over `value`. */
function emitPredicateMask(
  host: LlvmEmitterContext,
  ranges: ByteRanges,
  value: string,
  lanes: number,
  bits: 8 | 16,
): string {
  const B = host.B;
  const type = `<${lanes} x i${bits}>`;
  let mask: string | null = null;
  for (const [lo, hi] of ranges) {
    let part: string;
    if (lo === hi) {
      const eq = B.tmp();
      B.line(`${eq} = icmp eq ${type} ${value}, ${splat(lanes, bits, lo)}`);
      part = eq;
    } else {
      const ge = B.tmp(),
        le = B.tmp(),
        both = B.tmp();
      B.line(`${ge} = icmp uge ${type} ${value}, ${splat(lanes, bits, lo)}`);
      B.line(`${le} = icmp ule ${type} ${value}, ${splat(lanes, bits, hi)}`);
      B.line(`${both} = and <${lanes} x i1> ${ge}, ${le}`);
      part = both;
    }
    if (mask === null) mask = part;
    else {
      const or = B.tmp();
      B.line(`${or} = or <${lanes} x i1> ${mask}, ${part}`);
      mask = or;
    }
  }
  if (mask === null) throw new InternalCompilerError("llvm emitter bug: empty byte scan predicate");
  const bitsName = B.tmp();
  B.line(`${bitsName} = bitcast <${lanes} x i1> ${mask} to i${lanes}`);
  return bitsName;
}

/** The data pointer and length the copy reads: inline ASCII bytes of a
 * string, its UTF-16 units, or a byte view's storage. */
function scanSource(
  host: LlvmEmitterContext,
  plan: ByteScanPlan,
  units: string | null,
): { data: string; unitBits: 8 | 16 } {
  const B = host.B;
  if (units !== null) return { data: units, unitBits: 16 };
  const slot = host.binding(plan.receiverId).slot;
  const value = B.tmp();
  B.line(`${value} = load ptr, ptr ${slot}`);
  if (plan.receiverKind === "bytes") return { data: emitBytesData(host, value), unitBits: 8 };
  const inline = B.tmp();
  B.line(`${inline} = getelementptr inbounds %ScrStr, ptr ${value}, i64 1`);
  return { data: inline, unitBits: 8 };
}

/** Emits the chunked prefix for `plan` before the loop's scalar copies: it
 * leaves the counter at the first unprocessed index and the accumulator one
 * match-count higher, or the counter on the first match. */
export function emitByteScanPrefix(
  host: LlvmEmitterContext,
  plan: ByteScanPlan,
  units: string | null,
  counterSlot: string,
  counterType: "i32" | "i64",
  limit: string,
  limitType: "i32" | "i64",
  bound: string | null,
): void {
  const B = host.B;
  /** A slot's value widened to the scan's i64 math (32-bit targets). */
  const widen = (value: string, type: "i32" | "i64"): string => {
    if (type === "i64") return value;
    const wide = B.tmp();
    B.line(`${wide} = sext i32 ${value} to i64`);
    return wide;
  };
  const narrow = (value: string): string => {
    if (counterType === "i64") return value;
    const bits = B.tmp();
    B.line(`${bits} = trunc i64 ${value} to i32`);
    return bits;
  };
  const { data, unitBits } = scanSource(host, plan, units);
  const end = widen(limit, limitType);
  // Chunks end at the receiver's element count even when the loop's bound is
  // inclusive (`i <= len`) or otherwise larger: the scalar tail handles the
  // last element, and a lane load never crosses the view.
  let limit64 = end;
  if (bound !== null) {
    host.declare(`declare i64 @llvm.smin.i64(i64, i64)`);
    const capped = B.tmp();
    B.line(`${capped} = call i64 @llvm.smin.i64(i64 ${end}, i64 ${bound})`);
    limit64 = capped;
  }
  const lanes = unitBits === 16 ? 8 : 16;
  const unitLanes = `<${lanes} x i${unitBits}>`;
  const ranges = rangesFor(unitBits === 16 ? 0xffff : 0xff, plan.ranges);
  if (ranges.length === 0) return;
  const indexSlot = B.slot();
  const totalSlot = B.slot();
  B.entryAllocas.push(`${indexSlot} = alloca i64 ; byte scan index`);
  if (plan.kind === "count") B.entryAllocas.push(`${totalSlot} = alloca i64 ; byte scan matches`);
  const startRaw = B.tmp();
  B.line(`${startRaw} = load ${counterType}, ptr ${counterSlot}`);
  const start = widen(startRaw, counterType);
  const zeroOk = B.tmp(),
    limitOk = B.tmp(),
    widthOk = B.tmp(),
    inRange = B.tmp();
  B.line(`${zeroOk} = icmp sge i64 ${start}, 0`);
  B.line(`${limitOk} = icmp sle i64 ${start}, ${limit64}`);
  B.line(`${widthOk} = icmp sge i64 ${limit64}, ${lanes}`);
  const startOk = B.tmp();
  B.line(`${startOk} = and i1 ${zeroOk}, ${limitOk}`);
  B.line(`${inRange} = and i1 ${startOk}, ${widthOk}`);
  const scan = B.newLabel("byte.scan.head"),
    done = B.newLabel("byte.scan.done");
  B.condBr(inRange, scan, done);
  B.startBlock(scan);
  B.line(`store i64 ${start}, ptr ${indexSlot}`);
  if (plan.kind === "count") B.line(`store i64 0, ptr ${totalSlot}`);
  const head = B.newLabel("byte.scan.chunk"),
    body = B.newLabel("byte.scan.body"),
    tail = B.newLabel("byte.scan.tail");
  B.br(head);
  B.startBlock(head);
  const i = B.tmp(),
    last = B.tmp(),
    more = B.tmp();
  B.line(`${i} = load i64, ptr ${indexSlot}`);
  B.line(`${last} = sub nsw i64 ${limit64}, ${lanes}`);
  B.line(`${more} = icmp sle i64 ${i}, ${last}`);
  B.condBr(more, body, tail);
  B.startBlock(body);
  const at = B.tmp(),
    vec = B.tmp();
  B.line(`${at} = getelementptr inbounds i${unitBits}, ptr ${data}, i64 ${i}`);
  B.line(`${vec} = load ${unitLanes}, ptr ${at}, align 1`);
  const mask = emitPredicateMask(host, ranges, vec, lanes, unitBits);
  if (plan.kind === "count") {
    host.declare(`declare i${lanes} @llvm.ctpop.i${lanes}(i${lanes})`);
    const pop = B.tmp(),
      wide = B.tmp(),
      total = B.tmp(),
      summed = B.tmp();
    B.line(`${pop} = call i${lanes} @llvm.ctpop.i${lanes}(i${lanes} ${mask})`);
    B.line(`${wide} = zext i${lanes} ${pop} to i64`);
    B.line(`${total} = load i64, ptr ${totalSlot}`);
    B.line(`${summed} = add i64 ${total}, ${wide}`);
    B.line(`store i64 ${summed}, ptr ${totalSlot}`);
    const next = B.tmp();
    B.line(`${next} = add nuw i64 ${i}, ${lanes}`);
    B.line(`store i64 ${next}, ptr ${indexSlot}`);
    B.br(head);
  } else {
    const none = B.tmp(),
      hit = B.newLabel("byte.scan.hit"),
      miss = B.newLabel("byte.scan.miss");
    B.line(`${none} = icmp ne i${lanes} ${mask}, 0`);
    B.condBr(none, hit, miss);
    B.startBlock(hit);
    host.declare(`declare i${lanes} @llvm.cttz.i${lanes}(i${lanes}, i1 immarg)`);
    const at0 = B.tmp(),
      offset = B.tmp(),
      offset64 = B.tmp(),
      found = B.tmp();
    B.line(`${at0} = call i${lanes} @llvm.cttz.i${lanes}(i${lanes} ${mask}, i1 false)`);
    B.line(`${offset64} = zext i${lanes} ${at0} to i64`);
    B.line(`${found} = add nuw i64 ${i}, ${offset64}`);
    B.line(`store i64 ${found}, ptr ${indexSlot}`);
    B.br(tail);
    B.startBlock(miss);
    B.line(`${offset} = add nuw i64 ${i}, ${lanes}`);
    B.line(`store i64 ${offset}, ptr ${indexSlot}`);
    B.br(head);
  }
  B.startBlock(tail);
  const finalIndex = B.tmp();
  B.line(`${finalIndex} = load i64, ptr ${indexSlot}`);
  B.line(`store ${counterType} ${narrow(finalIndex)}, ptr ${counterSlot}`);
  if (plan.kind === "count" && plan.accumulatorId !== undefined) {
    const total = B.tmp();
    B.line(`${total} = load i64, ptr ${totalSlot}`);
    const binding = host.binding(plan.accumulatorId);
    if (host.int32Locals.has(plan.accumulatorId)) {
      const bits = B.tmp(),
        current = B.tmp(),
        summed = B.tmp();
      B.line(`${bits} = trunc i64 ${total} to i32`);
      B.line(`${current} = load i32, ptr ${binding.slot}`);
      B.line(`${summed} = add i32 ${current}, ${bits}`);
      B.line(`store i32 ${summed}, ptr ${binding.slot}`);
    } else {
      const count = B.tmp(),
        current = B.tmp(),
        summed = B.tmp();
      B.line(`${count} = uitofp i64 ${total} to double`);
      B.line(`${current} = load double, ptr ${binding.slot}`);
      B.line(`${summed} = fadd double ${current}, ${count}`);
      B.line(`store double ${summed}, ptr ${binding.slot}`);
    }
  }
  B.br(done);
  B.startBlock(done);
}
