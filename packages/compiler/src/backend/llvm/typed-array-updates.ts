/* Element-wise typed-array updates: `c[base + i] += factor * b[base2 + i]`
 * over a counted loop, lowered to one hand-emitted vector loop.
 *
 * The scalar loop's number is a double: the element reads widen to double,
 * the multiply and add are double operations, and the store takes ToInt32 of
 * the result. LLVM vectorizes the arithmetic on baseline x86-64, but it has
 * no vector double-to-i64 conversion, so the store falls back to one scalar
 * conversion per element. This lowering converts four lanes with two-lane
 * `fptosi <2 x double> to <2 x i32>` instead: for a lane in [-2^31, 2^31) the
 * truncating conversion is ToInt32 exactly, including fractional values. A
 * vector is stored only when every lane is in that range; otherwise the
 * loop leaves the whole group to the scalar loop (the generic wrap), which
 * starts at the current index and answers with its own ToInt32.
 *
 * The entry tests are loop-invariant and keep every vector access in bounds:
 * both bases are exact integers in [0, 2^32), and `base + limit - 1` is
 * below the array's length. The pattern is the desugared compound assignment
 * (`c[idx] += x`), so the target read, the update and the store share one
 * index. */

import type { IrExpr, IrStmt, IrType } from "../../ir/ir.js";
import type { IntegerCountedForLoop } from "../../ir/integer-loops.js";
import { everyExprChild, everyStmtChild } from "../../ir/traverse.js";
import { emitBytesData, emitBytesHeaderLength } from "./expr-bytes.js";
import { emitValueIntegerTest } from "./counted-loops.js";
import { laneWidth } from "./lanes.js";
import type { LlEmitter } from "./emitter.js";

type VarRef = IrExpr & { kind: "varRef" };

export interface TypedArrayUpdatePlan {
  counter: string;
  target: { ref: VarRef; base: IrExpr; elem: "i32" };
  source: { ref: VarRef; base: IrExpr; elem: "i32" };
  factor: IrExpr;
}

const I32 = { kind: "bytes", elem: "i32" } as const;

function varRefOf(e: IrExpr | undefined, type?: IrType): VarRef | null {
  if (e?.kind !== "varRef") return null;
  if (type !== undefined) {
    if (e.type.kind !== "bytes" || type.kind !== "bytes" || e.type.elem !== type.elem) return null;
  }
  return e;
}

/** Whether `e` reads the local. */
function readsLocal(e: IrExpr, id: string): boolean {
  let reads = false;
  const visitExpr = (node: IrExpr): boolean => {
    if (node.kind === "varRef" && node.localId === id) reads = true;
    everyExprChild(node, visitExpr, () => true);
    return true;
  };
  visitExpr(e);
  return reads;
}

/** A number expression the entry may evaluate early: a literal, a local,
 * or arithmetic over the two. No call, read or assignment can move or
 * repeat. */
function pureNumber(e: IrExpr): boolean {
  switch (e.kind) {
    case "numLit":
    case "varRef":
      return e.type.kind === "f64";
    case "bin":
      return (
        e.type.kind === "f64" &&
        ["+", "-", "*", "/", "%", "**"].includes(e.op) &&
        pureNumber(e.left) &&
        pureNumber(e.right)
      );
    case "unary":
      return e.type.kind === "f64" && pureNumber(e.operand);
    default:
      return false;
  }
}

/** `base + counter` or `counter + base`, with `base` reading no counter. */
function affineBase(e: IrExpr, counter: string): IrExpr | null {
  if (e.kind !== "bin" || e.op !== "+") return null;
  const pairs: [IrExpr, IrExpr][] = [
    [e.left, e.right],
    [e.right, e.left],
  ];
  for (const [base, step] of pairs)
    if (step.kind === "varRef" && step.localId === counter && !readsLocal(base, counter))
      return base;
  return null;
}

/** The element read `receiver[base + counter]` of an i32 typed array. */
function elementRead(
  e: IrExpr,
  counter: string,
  temps: ReadonlyMap<string, IrExpr>,
): { ref: VarRef; base: IrExpr; elem: "i32" } | null {
  if (e.kind !== "bytesIntrinsic" || e.method !== "get" || e.args.length !== 1) return null;
  const ref = varRefOf(e.receiver, I32);
  if (ref === null || e.type.kind !== "f64") return null;
  const direct = temps.get(ref.localId) ?? ref;
  const receiver = varRefOf(direct, I32);
  if (receiver === null) return null;
  const index = temps.get(e.args[0]!.kind === "varRef" ? e.args[0]!.localId : "") ?? e.args[0]!;
  const base = affineBase(index, counter);
  return base === null ? null : { ref: receiver, base, elem: "i32" };
}

/** Every local the statement declares, including the desugared temporaries
 * that hold the compound assignment's array, index, old value and result. */
function declaredLocals(stmt: IrStmt): Set<string> {
  const ids = new Set<string>();
  const visit = (s: IrStmt): boolean => {
    if (s.kind === "varDecl" || s.kind === "forOf") ids.add(s.localId);
    else if (s.kind === "tryCatch" && s.catchLocalId !== null) ids.add(s.catchLocalId);
    everyStmtChild(s, () => true, visit);
    return true;
  };
  visit(stmt);
  return ids;
}

function readsAny(e: IrExpr, ids: ReadonlySet<string>): boolean {
  let reads = false;
  const visit = (node: IrExpr): boolean => {
    if (node.kind === "varRef" && ids.has(node.localId)) reads = true;
    everyExprChild(node, visit, () => true);
    return true;
  };
  visit(e);
  return reads;
}

/** The compound update the frontend emits for `c[idx] += factor * b[idx2]`:
 * five statements under one `seqExpr`, with the old value, the result and
 * the store all naming the same index temp. */
export function matchTypedArrayUpdate(
  stmt: IrStmt,
  counted: IntegerCountedForLoop,
  emitter: LlEmitter,
): TypedArrayUpdatePlan | null {
  if (emitter.mod.workers === true || emitter.debug !== null) return null;
  if (counted.step !== 1 || counted.inclusive || counted.followers.length > 0) return null;
  if (stmt.kind !== "exprStmt" || stmt.expr.kind !== "seqExpr") return null;
  const parts = stmt.expr.stmts;
  if (parts.length !== 5) return null;
  const [arrayDecl, indexDecl, oldDecl, resultDecl, store] = parts;
  if (
    arrayDecl?.kind !== "varDecl" ||
    arrayDecl.init === null ||
    indexDecl?.kind !== "varDecl" ||
    indexDecl.init === null ||
    oldDecl?.kind !== "varDecl" ||
    oldDecl.init === null ||
    resultDecl?.kind !== "varDecl" ||
    resultDecl.init === null ||
    store?.kind !== "bytesSet"
  )
    return null;
  // Every declaration stands for its initializer; the store and the old
  // read name the temporaries, never the source expressions again.
  const temps = new Map<string, IrExpr>([
    [arrayDecl.localId, arrayDecl.init],
    [indexDecl.localId, indexDecl.init],
    [oldDecl.localId, oldDecl.init],
    [resultDecl.localId, resultDecl.init],
  ]);
  // A base or factor that reads one of the body's own temporaries is not a
  // value the entry can evaluate; only outer locals, globals and literals are.
  const bodyLocals = declaredLocals(stmt);
  const pureForUpdate = (e: IrExpr): boolean => pureNumber(e) && !readsAny(e, bodyLocals);
  const target = varRefOf(temps.get(arrayDecl.localId), I32);
  if (target === null) return null;
  const index = temps.get(indexDecl.localId)!;
  const targetBase = affineBase(index, counted.localId);
  if (targetBase === null || !pureForUpdate(targetBase)) return null;
  // c[idx] = result, with the same array and index temporaries.
  if (
    varRefOf(store.arr)?.localId !== arrayDecl.localId ||
    varRefOf(store.index)?.localId !== indexDecl.localId ||
    varRefOf(store.value)?.localId !== resultDecl.localId
  )
    return null;
  // The old value is one read of the target at that index.
  const oldRead = temps.get(oldDecl.localId)!;
  if (
    oldRead.kind !== "bytesIntrinsic" ||
    oldRead.method !== "get" ||
    oldRead.args.length !== 1 ||
    varRefOf(oldRead.receiver)?.localId !== arrayDecl.localId ||
    varRefOf(oldRead.args[0])?.localId !== indexDecl.localId
  )
    return null;
  // result = old + factor * b[base2 + counter], in either operand order.
  const result = temps.get(resultDecl.localId)!;
  if (result.kind !== "bin" || result.op !== "+") return null;
  const sides: [IrExpr, IrExpr][] = [
    [result.left, result.right],
    [result.right, result.left],
  ];
  for (const [sumOld, product] of sides) {
    if (varRefOf(sumOld)?.localId !== oldDecl.localId) continue;
    if (product.kind !== "bin" || product.op !== "*") continue;
    for (const [factor, read] of [
      [product.left, product.right],
      [product.right, product.left],
    ] as const) {
      const source = elementRead(read, counted.localId, temps);
      if (source === null || !pureForUpdate(source.base)) continue;
      if (!pureForUpdate(factor) || readsLocal(factor, counted.localId)) continue;
      // The target and source bindings must not be assigned in the loop.
      if (writesBinding(stmt, target.localId) || writesBinding(stmt, source.ref.localId))
        return null;
      return {
        counter: counted.localId,
        target: { ref: target, base: targetBase, elem: "i32" },
        source,
        factor,
      };
    }
  }
  return null;
}

function writesBinding(stmt: IrStmt, id: string): boolean {
  let writes = false;
  const visitExpr = (e: IrExpr): boolean => {
    if ((e.kind === "assignExpr" || e.kind === "incDec") && e.localId === id) writes = true;
    everyExprChild(e, visitExpr, visitStmt);
    return true;
  };
  const visitStmt = (s: IrStmt): boolean => {
    if (s.kind === "assign" && s.localId === id) writes = true;
    everyStmtChild(s, visitExpr, visitStmt);
    return true;
  };
  visitStmt(stmt);
  return writes;
}

/** `<W x double>` replicating a scalar double. */
function splatDouble(emitter: LlEmitter, value: string, width: number): string {
  const B = emitter.B;
  const out = B.tmp();
  B.line(`${out} = insertelement <${width} x double> poison, double ${value}, i32 0`);
  let last = out;
  for (let i = 1; i < width; i++) {
    const next = B.tmp();
    B.line(`${next} = insertelement <${width} x double> ${last}, double ${value}, i32 ${i}`);
    last = next;
  }
  return last;
}

/** Emits the vector loop for `plan` before the scalar loop, leaving the
 * counter at the lane limit when it ran, or untouched when a test fails or a
 * vector has a lane out of int32 range. `cont` is the scalar loop's entry. */
export function emitTypedArrayUpdate(
  emitter: LlEmitter,
  plan: TypedArrayUpdatePlan,
  inductionSlot: string,
  limit: string,
  cont: string,
): void {
  const B = emitter.B;
  const width = laneWidth(emitter);
  if (width <= 1) return;
  const target = emitter.emitStableReceiver(plan.target.ref, []);
  const source = emitter.emitStableReceiver(plan.source.ref, []);
  const targetData = emitBytesData(emitter, target.name);
  const sourceData = emitBytesData(emitter, source.name);
  const targetLength = emitBytesHeaderLength(emitter, target.name);
  const sourceLength = emitBytesHeaderLength(emitter, source.name);
  const factor = emitter.emitExpr(plan.factor);
  const start = B.tmp();
  B.line(`${start} = load i64, ptr ${inductionSlot}`);
  const span = B.tmp();
  B.line(`${span} = sub i64 ${limit}, ${start}`);
  const enough = B.tmp();
  B.line(`${enough} = icmp sge i64 ${span}, ${width}`);
  // Both bases are exact integers in [0, 2^32). The loop's first index is
  // base + start, not base + 0: a counted loop may start below zero, and
  // the guard must cover the entry as well as the exit. The widest index
  // base + limit - 1 stays below 2^53.
  const targetBase = emitValueIntegerTest(
    emitter,
    emitter.emitExpr(plan.target.base),
    plan.target.base,
    0,
    2 ** 32 - 1,
  );
  const sourceBase = emitValueIntegerTest(
    emitter,
    emitter.emitExpr(plan.source.base),
    plan.source.base,
    0,
    2 ** 32 - 1,
  );
  const last = B.tmp();
  B.line(`${last} = add i64 ${limit}, -1`);
  const targetFirst = B.tmp(),
    sourceFirst = B.tmp(),
    targetEnd = B.tmp(),
    sourceEnd = B.tmp(),
    targetStartOk = B.tmp(),
    sourceStartOk = B.tmp(),
    targetIn = B.tmp(),
    sourceIn = B.tmp();
  B.line(`${targetFirst} = add nsw i64 ${targetBase.integer}, ${start}`);
  B.line(`${sourceFirst} = add nsw i64 ${sourceBase.integer}, ${start}`);
  B.line(`${targetEnd} = add nsw i64 ${targetBase.integer}, ${last}`);
  B.line(`${sourceEnd} = add nsw i64 ${sourceBase.integer}, ${last}`);
  B.line(`${targetStartOk} = icmp sge i64 ${targetFirst}, 0`);
  B.line(`${sourceStartOk} = icmp sge i64 ${sourceFirst}, 0`);
  B.line(`${targetIn} = icmp slt i64 ${targetEnd}, ${targetLength}`);
  B.line(`${sourceIn} = icmp slt i64 ${sourceEnd}, ${sourceLength}`);
  // The lanes read the source and the old target value before any lane of
  // the group is stored. That is the scalar order per element; across the
  // group it agrees when the two byte ranges do not overlap, or when both
  // names are the same view at the same base (each lane then reads exactly
  // the element it overwrites). A range that overlaps in memory keeps the
  // scalar loop's interleaving.
  const targetAddress = B.tmp(),
    sourceAddress = B.tmp(),
    targetOffset = B.tmp(),
    sourceOffset = B.tmp(),
    targetByteStart = B.tmp(),
    sourceByteStart = B.tmp(),
    spanBytes = B.tmp(),
    targetByteEnd = B.tmp(),
    sourceByteEnd = B.tmp(),
    before = B.tmp(),
    after = B.tmp(),
    disjoint = B.tmp(),
    sameData = B.tmp(),
    sameBase = B.tmp(),
    sameElement = B.tmp(),
    noOverlap = B.tmp();
  B.line(`${targetAddress} = ptrtoint ptr ${targetData} to i64`);
  B.line(`${sourceAddress} = ptrtoint ptr ${sourceData} to i64`);
  B.line(`${targetOffset} = shl i64 ${targetBase.integer}, 2`);
  B.line(`${sourceOffset} = shl i64 ${sourceBase.integer}, 2`);
  B.line(`${targetByteStart} = add i64 ${targetAddress}, ${targetOffset}`);
  B.line(`${sourceByteStart} = add i64 ${sourceAddress}, ${sourceOffset}`);
  B.line(`${spanBytes} = shl i64 ${span}, 2`);
  B.line(`${targetByteEnd} = add i64 ${targetByteStart}, ${spanBytes}`);
  B.line(`${sourceByteEnd} = add i64 ${sourceByteStart}, ${spanBytes}`);
  B.line(`${before} = icmp ule i64 ${targetByteEnd}, ${sourceByteStart}`);
  B.line(`${after} = icmp ule i64 ${sourceByteEnd}, ${targetByteStart}`);
  B.line(`${disjoint} = or i1 ${before}, ${after}`);
  B.line(`${sameData} = icmp eq ptr ${targetData}, ${sourceData}`);
  B.line(`${sameBase} = icmp eq i64 ${targetBase.integer}, ${sourceBase.integer}`);
  B.line(`${sameElement} = and i1 ${sameData}, ${sameBase}`);
  B.line(`${noOverlap} = or i1 ${disjoint}, ${sameElement}`);
  const bases = B.tmp(),
    enoughBases = B.tmp(),
    withTarget = B.tmp(),
    ok = B.tmp(),
    separated = B.tmp();
  B.line(`${bases} = and i1 ${targetBase.ok}, ${sourceBase.ok}`);
  B.line(`${enoughBases} = and i1 ${enough}, ${bases}`);
  B.line(`${withTarget} = and i1 ${enoughBases}, ${targetStartOk}`);
  const withSource = B.tmp(),
    endsOk = B.tmp();
  B.line(`${withSource} = and i1 ${withTarget}, ${sourceStartOk}`);
  B.line(`${endsOk} = and i1 ${withSource}, ${targetIn}`);
  B.line(`${separated} = and i1 ${endsOk}, ${sourceIn}`);
  B.line(`${ok} = and i1 ${separated}, ${noOverlap}`);
  const header = B.newLabel("update.c"),
    body = B.newLabel("update.b"),
    exit = B.newLabel("update.x");
  B.condBr(ok, header, cont);
  B.startBlock(header);
  const index = B.tmp(),
    next = B.tmp(),
    more = B.tmp();
  B.line(`${index} = load i64, ptr ${inductionSlot}`);
  B.line(`${next} = add nsw i64 ${index}, ${width}`);
  B.line(`${more} = icmp sle i64 ${next}, ${limit}`);
  B.condBr(more, body, exit);
  B.startBlock(body);
  // The lanes are consecutive indices, so one scalar GEP and a contiguous
  // vector load serve the group.
  const targetIndex = B.tmp(),
    sourceIndex = B.tmp(),
    targetAt = B.tmp(),
    sourceAt = B.tmp();
  B.line(`${targetIndex} = add nsw i64 ${targetBase.integer}, ${index}`);
  B.line(`${sourceIndex} = add nsw i64 ${sourceBase.integer}, ${index}`);
  B.line(`${targetAt} = getelementptr inbounds i32, ptr ${targetData}, i64 ${targetIndex}`);
  B.line(`${sourceAt} = getelementptr inbounds i32, ptr ${sourceData}, i64 ${sourceIndex}`);
  const oldBits = B.tmp(),
    sourceBits = B.tmp(),
    oldValue = B.tmp(),
    sourceValue = B.tmp(),
    product = B.tmp(),
    value = B.tmp();
  B.line(`${oldBits} = load <${width} x i32>, ptr ${targetAt}, align 1`);
  B.line(`${sourceBits} = load <${width} x i32>, ptr ${sourceAt}, align 1`);
  B.line(`${oldValue} = sitofp <${width} x i32> ${oldBits} to <${width} x double>`);
  B.line(`${sourceValue} = sitofp <${width} x i32> ${sourceBits} to <${width} x double>`);
  const factorLanes = splatDouble(emitter, factor.name, width);
  B.line(`${product} = fmul <${width} x double> ${factorLanes}, ${sourceValue}`);
  B.line(`${value} = fadd <${width} x double> ${oldValue}, ${product}`);
  const low = B.tmp(),
    high = B.tmp(),
    inRange = B.tmp(),
    all = B.tmp();
  B.line(
    `${low} = fcmp oge <${width} x double> ${value}, ${splatDouble(emitter, "-2147483648.0", width)}`,
  );
  B.line(
    `${high} = fcmp olt <${width} x double> ${value}, ${splatDouble(emitter, "2147483648.0", width)}`,
  );
  B.line(`${inRange} = and <${width} x i1> ${low}, ${high}`);
  emitter.declare(`declare i1 @llvm.vector.reduce.and.v${width}i1(<${width} x i1>)`);
  B.line(`${all} = call i1 @llvm.vector.reduce.and.v${width}i1(<${width} x i1> ${inRange})`);
  // A group with every lane in int32 range converts with one vector
  // truncation and stores; any other group leaves the rest to the scalar
  // loop, whose ToInt32 does the generic wrap.
  const store = B.newLabel("update.s"),
    converted = B.tmp();
  B.condBr(all, store, exit);
  B.startBlock(store);
  B.line(`${converted} = fptosi <${width} x double> ${value} to <${width} x i32>`);
  B.line(`store <${width} x i32> ${converted}, ptr ${targetAt}, align 1`);
  B.line(`store i64 ${next}, ptr ${inductionSlot}`);
  B.br(header);
  B.startBlock(exit);
  B.br(cont);
  B.startBlock(cont);
}
