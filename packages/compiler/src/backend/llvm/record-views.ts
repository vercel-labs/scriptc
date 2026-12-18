/* Record views: one object across record layouts (decision D3).
 *
 * A checked conversion of a capsule of a native record A into another
 * record type B whose fields A also has (same names and types, any
 * offsets) answers a view: a B object, its rc word marked with the frozen
 * bit, whose record-source entry names A and A's byte offsets for B's
 * fields (scr_dyn_record_view). Every field address of a B value tests
 * the mark (recordViewFieldPtr) and takes A's slot for a view, so reads
 * and writes through either name reach the same storage, and boxing a
 * view answers A's capsule, so identity holds too. B's storage itself is
 * unchanged.
 *
 * Only the target types of such conversions carry the test. They are
 * found from the IR, before any code is emitted: B is a record type a
 * checked conversion can produce (the closure of dynCheck targets), and
 * some other record type whose values reach untyped code as live capsules
 * (the closure of live dynFrom types) has all of B's fields. A program
 * without checked conversions has none, so its code is unchanged.
 *
 * A PARTIAL view (`dynCheck.partialView`) pairs a record literal's shape A
 * with the wider record B it was asserted to, though A lacks some of B's
 * fields. The view is a B value whose record-source entry names A, with
 * the sentinel SIZE_MAX for every B field A does not declare: a slot lookup
 * answers NULL there (scr_record_view_slot), so a presence test asks the
 * view's extra-property store and an address lookup stops the program.
 * A write to such a field lands in that store (scr_record_view_extra_set),
 * and a read converts it back to the field type, so a view grows the
 * properties a program writes; the frontend's checked read of a field
 * nothing wrote throws its TypeError first.
 *
 * A partial assertion may name a type whose values the program also
 * freezes. The frozen bit of such a type's values is then shared: a MARKED
 * value (the bit, a count, no program-lifetime bit) is a view or a frozen
 * record, and the record-source table tells which
 * (scr_record_view_frozen.c). The inline test is the same; a marked value
 * asks the table out of line, so an unfrozen record that is no view pays
 * what any view target's value pays. A view has no frozen state of its
 * own: freezing it freezes the record it views, and its frozen answer is
 * that record's (`marked` below).
 *
 * A view belongs to the thread that made it. Its record-source entry lives
 * in that thread's table (scr_json.c keeps the table per script thread in
 * worker executables), so only that thread can tell that the object is a
 * view and find the record behind it. Nothing hands a view to another
 * thread by reference: a message encodes a copy of the viewed record
 * (scr_message.c shares only published objects), and a type whose values
 * can be published is never a view target (`excluded`). A program that
 * starts workers may therefore keep its partial views; ordinary views stay
 * off there (`workers`), as they were, until they are measured. */
import {
  isDirentShape,
  KEY_ORDER_FIELD,
  shapeHasAccessorSlots,
  shapeKeyOrders,
  RECORD_VIEW_LEAF_KINDS as LEAF_KINDS,
  typeKey,
  type IrModule,
  type IrRecordShape,
  type IrType,
  type IrUnionDef,
  type SrcLoc,
} from "../../ir/ir.js";
import { everyStmtList } from "../../ir/traverse.js";
import type { BlockBuilder } from "./blocks.js";

export interface RecordViews {
  /** Shape ids whose values may be views. */
  readonly targets: ReadonlySet<string>;
  /** The record shapes whose capsules convert to a view of `target`. */
  sources(target: string): readonly string[];
  /** Whether `target` may be a PARTIAL view of `source`: some of its
   * fields are absent, because `source` does not declare them (a partial
   * record literal asserted to a wider type). */
  partial(target: string, source: string): boolean;
  /** Shape ids a partial record assertion may produce a view of. */
  readonly partialTargets: ReadonlySet<string>;
  /** Whether some partial source of view target `target` lacks `field`. */
  partialMissing(target: string, field: string): boolean;
  /** The record shapes partial views view: a viewed record keeps the
   * properties its views add beside itself (scr_record_view_extra_set), so
   * its free reports to the record-source table whatever its layout. */
  readonly partialSources: ReadonlySet<string>;
  /** View targets whose values may also be frozen records: a marked value
   * of one asks the record-source table whether it is a view. */
  readonly marked: ReadonlySet<string>;
  /** The partial record assertions that get no view and whose checked
   * conversion therefore cannot succeed: the literal leaves a field
   * unwritten that cannot hold `undefined`. In source order. */
  readonly declinedPartials: readonly DeclinedPartial[];
}

/** Why a partial record assertion's target cannot be a view of its literal. */
export type PartialDeclineReason = "layout" | "frozen" | "cyclic" | "shared" | "holds";

export interface DeclinedPartial {
  readonly loc: SrcLoc;
  readonly reason: PartialDeclineReason;
}

/** What each reason says about the asserted type, for the refusal's hint. */
export const PARTIAL_DECLINE_TEXT: Record<PartialDeclineReason, string> = {
  layout:
    "the asserted type is a tuple, has an index signature or accessors, or its values keep more than one property order",
  frozen:
    "values of only one of the asserted type and the literal's own type may be frozen in this program",
  cyclic: "values of the asserted type may be part of a reference cycle",
  shared:
    "the asserted type is one arm of a union of object types or its values can be published to other threads",
  holds:
    "the literal holds a value that may reference the asserted type (a function, a class instance, an untyped value or the type itself)",
};

/** The trap of an internal reader of a field a partial view's viewed record
 * lacks (a width copy, say): a source-level read of the field threw first. */
export const PARTIAL_VIEW_ABSENT =
  "scriptc: a value asserted as a wider record has no property at this field (copy it explicitly)\n";

export const NO_RECORD_VIEWS: RecordViews = {
  targets: new Set(),
  sources: () => [],
  partial: () => false,
  partialTargets: new Set(),
  partialMissing: () => false,
  partialSources: new Set(),
  marked: new Set(),
  declinedPartials: [],
};

interface ViewOptions {
  readonly traced: (shapeId: string) => boolean;
  /** Shapes that can be no view target at all: an arm of a shape union,
   * and a type whose values can be published to other threads. */
  readonly excluded: (shapeId: string) => boolean;
  /** The program starts worker threads: it plans partial views only. */
  readonly workers?: boolean;
}

function plainShape(shape: IrRecordShape, allowEmpty = false, allowKeyOrder = false): boolean {
  return (
    !shape.tuple &&
    !shape.indexValue &&
    (allowEmpty || shape.fields.length > 0) &&
    !isDirentShape(shape) &&
    !shapeHasAccessorSlots(shape) &&
    (allowKeyOrder || shapeKeyOrders(shape).length === 1) &&
    !shape.fields.some(
      (field) => field.name.startsWith("%") && !(allowKeyOrder && field.name === KEY_ORDER_FIELD),
    )
  );
}

/** Whether every field of `target` is a field of `source` with the same
 * type (the view reads A's field with B's representation). */
function covers(source: IrRecordShape, target: IrRecordShape): boolean {
  const fields = new Map(source.fields.map((field) => [field.name, typeKey(field.type)]));
  return target.fields.every((field) => fields.get(field.name) === typeKey(field.type));
}

export function planRecordViews(mod: IrModule, options: ViewOptions): RecordViews {
  const shapes = new Map((mod.records ?? []).map((shape) => [shape.id, shape]));
  const unions = new Map((mod.unions ?? []).map((union) => [union.id, union]));
  // Targets: record types a checked conversion produces. Sources: record
  // types whose values reach untyped code as live capsules. A view arises
  // only where the two meet; elsewhere a conversion keeps its copy.
  const closure = (roots: IrType[]): Set<string> => {
    const out = new Set<string>();
    const seen = new Set<string>();
    const visit = (t: IrType): void => {
      const key = typeKey(t);
      if (seen.has(key)) return;
      seen.add(key);
      switch (t.kind) {
        case "record": {
          out.add(t.shapeId);
          for (const field of shapes.get(t.shapeId)?.fields ?? []) visit(field.type);
          return;
        }
        case "array":
          visit(t.elem);
          return;
        case "union":
          for (const arm of unions.get(t.unionId)?.arms ?? []) visit(arm);
          return;
        default:
          return;
      }
    };
    for (const root of roots) visit(root);
    return out;
  };
  // The views planned so far: target shape → the sources it may view.
  const sources = new Map<string, string[]>();
  // Whether a value of a record can hold a value of another record type:
  // through its fields, elements, map entries, union arms and overflow
  // properties, and through the record a view of it names. Class instances,
  // functions, untyped values, promises and the other kinds that can
  // reference arbitrary objects count as holding every type.
  const held = new Map<string, Set<string> | "any">();
  const holds = (shapeId: string): Set<string> | "any" => {
    const known = held.get(shapeId);
    if (known) return known;
    const out = new Set<string>();
    const seen = new Set<string>();
    const visit = (t: IrType): boolean => {
      const key = typeKey(t);
      if (seen.has(key)) return true;
      seen.add(key);
      switch (t.kind) {
        case "record": {
          out.add(t.shapeId);
          const shape = shapes.get(t.shapeId);
          if (shape?.indexValue !== undefined && !visit(shape.indexValue)) return false;
          if (!(sources.get(t.shapeId) ?? []).every((id) => visit({ kind: "record", shapeId: id })))
            return false;
          return (shape?.fields ?? []).every((field) => visit(field.type));
        }
        case "array":
        case "set":
          return visit(t.elem);
        case "map":
          return visit(t.key) && visit(t.value);
        case "union":
          return (unions.get(t.unionId)?.arms ?? []).every(visit);
        default:
          return LEAF_KINDS.has(t.kind);
      }
    };
    const result = visit({ kind: "record", shapeId }) ? out : "any";
    held.set(shapeId, result);
    return result;
  };
  const checked: IrType[] = [];
  const boxed: IrType[] = [];
  // (target B, source A) of a partial record assertion's checked cast.
  const partialPairs: { target: string; source: string; loc: SrcLoc }[] = [];
  for (const fn of mod.functions)
    everyStmtList(fn.body, {
      stmt: () => true,
      expr: (e) => {
        if (e.kind === "dynCheck") {
          checked.push(e.type);
          if (
            e.partialView === true &&
            e.type.kind === "record" &&
            e.value.kind === "dynFrom" &&
            e.value.value.type.kind === "record"
          )
            partialPairs.push({
              target: e.type.shapeId,
              source: e.value.value.type.shapeId,
              loc: e.loc,
            });
        } else if (e.kind === "dynFrom" && e.liveRef === true) boxed.push(e.value.type);
        else if (e.kind === "libCall" && /^(transform|passthrough)\.(new|init)$/.test(e.fn)) {
          // A transform or flush callback's typed completion data
          // (pinTypedDataCompletion) reaches untyped consumers as a live
          // capsule: scr_stream_push_typed boxes it for them.
          for (const arg of e.args) {
            if (arg.type.kind !== "func") continue;
            for (const param of arg.type.params)
              if (param.kind === "func" && param.params[1] !== undefined)
                boxed.push(param.params[1]);
          }
        }
        return true;
      },
    });
  if ((checked.length === 0 || boxed.length === 0) && partialPairs.length === 0)
    return NO_RECORD_VIEWS;
  const reachable = closure(checked);
  const live = closure(boxed);
  if (reachable.size === 0) return NO_RECORD_VIEWS;
  for (const id of reachable) {
    const target = shapes.get(id);
    if (!target || !plainShape(target) || target.freezable === true) continue;
    if (options.traced(id) || options.excluded(id) || options.workers === true) continue;
    const found: string[] = [];
    for (const source of shapes.values()) {
      if (source.id === id || !live.has(source.id) || !plainShape(source)) continue;
      // A view writes the source's slots through the target type, which has
      // no frozen-write guard, so a source that may be frozen keeps the copy.
      if (source.freezable === true) continue;
      if (covers(source, target)) found.push(source.id);
    }
    if (found.length > 0) sources.set(id, found);
  }
  // Partial pairs join the plan before the cycle analysis, which owns their
  // view's capsule reference like any other. A pair whose source has every
  // target field is an ordinary full view and is already planned above.
  const partials = new Map<string, Set<string>>();
  // Why a pair got no view (the first reason found).
  const declined = new Map<string, PartialDeclineReason>();
  const pairKey = (pair: { target: string; source: string }): string =>
    `${pair.target}<${pair.source}`;
  for (const pair of partialPairs) {
    const target = shapes.get(pair.target);
    const source = shapes.get(pair.source);
    if (!target || !source) continue;
    // A covered pair is an ordinary full view — except when the asserted
    // type tracks key orders: full views keep one layout, so its order slot
    // still needs the partial view's answer.
    if (covers(source, target) && !target.fields.some((f) => f.name === KEY_ORDER_FIELD)) continue;
    const decline = (reason: PartialDeclineReason): void => {
      if (!declined.has(pairKey(pair))) declined.set(pairKey(pair), reason);
    };
    // The source of a partial pair may declare no field at all (an empty
    // literal asserted to a wider type): every target field is then the
    // view's to keep.
    if (!plainShape(target, false, true) || !plainShape(source, true, true)) {
      decline("layout");
      continue;
    }
    // A view answers the asserted type's hidden key-order slot from the
    // viewed record when the asserted type tracks per-instance orders; the
    // literal's shape carries that slot for it (key-order-witness.ts).
    if (
      target.fields.some((field) => field.name === KEY_ORDER_FIELD) &&
      !source.fields.some((field) => field.name === KEY_ORDER_FIELD)
    ) {
      decline("layout");
      continue;
    }
    // A source shape that tracks orders of its own keeps an index into ITS
    // table; the asserted type reads the viewed slot as an index into its
    // own table, and the two need not agree — the view would enumerate in
    // the wrong order. Such a pair keeps the named refusal.
    if (shapeKeyOrders(source).length > 1) {
      decline("layout");
      continue;
    }
    // A view writes its record's slots through the target type and is frozen
    // through either name, so both types guard their writes or neither does
    // (frozen-records.ts keeps the two in step).
    if ((target.freezable === true) !== (source.freezable === true)) {
      decline("frozen");
      continue;
    }
    if (options.traced(pair.target)) {
      decline("cyclic");
      continue;
    }
    if (options.excluded(pair.target)) {
      decline("shared");
      continue;
    }
    const list = sources.get(pair.target) ?? [];
    if (!list.includes(pair.source)) list.push(pair.source);
    sources.set(pair.target, list);
    const set = partials.get(pair.target);
    if (set) set.add(pair.source);
    else partials.set(pair.target, new Set([pair.source]));
  }
  // A view's record-source entry owns the source's capsule, an edge the
  // cycle analysis does not see. A view stays off every cycle only when its
  // source cannot hold a value of the target type, such as the view itself,
  // including through other views. Dropping a pair removes edges, so the
  // check repeats until no pair is dropped.
  for (let changed = true; changed;) {
    changed = false;
    held.clear();
    for (const [id, list] of sources) {
      const kept = list.filter((source) => {
        const sourceHolds = holds(source);
        return sourceHolds !== "any" && !sourceHolds.has(id);
      });
      if (kept.length === list.length) continue;
      changed = true;
      if (kept.length > 0) sources.set(id, kept);
      else sources.delete(id);
      const partial = partials.get(id);
      if (!partial) continue;
      for (const source of [...partial]) {
        if (kept.includes(source)) continue;
        partial.delete(source);
        declined.set(pairKey({ target: id, source }), "holds");
      }
      if (partial.size === 0) partials.delete(id);
    }
  }
  // A declined pair's conversion is the ordinary checked one, which reads
  // every target field from the literal's capsule: it throws whenever the
  // literal leaves out a field that cannot hold `undefined`.
  const declinedPartials: DeclinedPartial[] = [];
  // One report per assertion: a function lowered more than once repeats it.
  const reported = new Set<string>();
  for (const pair of partialPairs) {
    const reason = declined.get(pairKey(pair));
    if (reason === undefined) continue;
    const at = `${pair.loc.file}:${pair.loc.start}:${pair.loc.end}`;
    if (reported.has(at)) continue;
    const written = new Set((shapes.get(pair.source)?.fields ?? []).map((field) => field.name));
    const fails = (shapes.get(pair.target)?.fields ?? []).some(
      (field) => !written.has(field.name) && !admitsUndefined(field.type, unions),
    );
    if (!fails) continue;
    reported.add(at);
    declinedPartials.push({ loc: pair.loc, reason });
  }
  if (sources.size === 0)
    return declinedPartials.length === 0
      ? NO_RECORD_VIEWS
      : { ...NO_RECORD_VIEWS, declinedPartials };
  const targets = new Set(sources.keys());
  // The target fields some partial source lacks: their presence test is a
  // runtime view probe, and their slot lookup traps.
  const missing = new Map<string, Set<string>>();
  for (const [id, list] of partials) {
    const absent = new Set<string>();
    const target = shapes.get(id);
    for (const source of list) {
      const declared = new Set((shapes.get(source)?.fields ?? []).map((field) => field.name));
      for (const field of target?.fields ?? [])
        if (!declared.has(field.name)) absent.add(field.name);
    }
    missing.set(id, absent);
  }
  const marked = new Set<string>();
  for (const id of targets) if (shapes.get(id)?.freezable === true) marked.add(id);
  const partialSources = new Set<string>();
  for (const list of partials.values()) for (const source of list) partialSources.add(source);
  return {
    targets,
    sources: (target) => sources.get(target) ?? [],
    partial: (target, source) => partials.get(target)?.has(source) === true,
    partialTargets: new Set(partials.keys()),
    partialMissing: (target, field) => missing.get(target)?.has(field) === true,
    partialSources,
    marked,
    declinedPartials,
  };
}

/** Whether a checked conversion into `type` accepts `undefined`. */
function admitsUndefined(type: IrType, unions: ReadonlyMap<string, IrUnionDef>): boolean {
  switch (type.kind) {
    case "dyn":
    case "jsval":
    case "undefinedT":
    case "void":
      return true;
    case "union":
      return (unions.get(type.unionId)?.arms ?? []).some((arm) => admitsUndefined(arm, unions));
    default:
      return false;
  }
}

/** Lines setting `dest` (i1) to whether the record `obj` of a view target
 * type is MARKED: its rc word carries the frozen bit (scr_rc.h
 * SCR_RC_FROZEN) beside a count, with no program-lifetime bit (an immortal
 * word included). Every view is marked. Where no value of the type can be
 * frozen, a marked value is a view; where one can (RecordViews.marked), it
 * is a view or a frozen record, and recordViewTest asks which. */
export function recordViewTestLines(sizeType: "i32" | "i64", obj: string, dest: string): string[] {
  // The frozen bit with a count and no program-lifetime bit: one range.
  const [bit, span] =
    sizeType === "i64" ? ["4611686018427387904", "4294967296"] : ["1073741824", "1073741824"];
  return [
    `  ${dest}.w = load ${sizeType}, ptr ${obj}`,
    `  ${dest}.d = sub ${sizeType} ${dest}.w, ${bit}`,
    `  ${dest} = icmp ult ${sizeType} ${dest}.d, ${span}`,
  ];
}

/** Whether the record `obj` of view target shape is a view (an i1). A type
 * whose values may be frozen (`marked`) asks the record-source table about
 * a marked value (scr_record_marked_is_view), out of line. */
export function recordViewTest(
  B: BlockBuilder,
  sizeType: "i32" | "i64",
  obj: string,
  declare: (decl: string) => void,
  marked: boolean,
): string {
  const bit = B.tmp();
  for (const line of recordViewTestLines(sizeType, obj, bit)) B.line(line.trimStart());
  if (!marked) return bit;
  declare(`declare zeroext i1 @scr_record_marked_is_view(ptr)`);
  const from = B.currentLabel();
  const ask = B.newLabel("rv.marked");
  const join = B.newLabel("rv.tested");
  B.condBr(bit, ask, join, `, !prof !{!"branch_weights", i32 1, i32 1000}`);
  B.startBlock(ask);
  const view = B.tmp();
  B.line(`${view} = call zeroext i1 @scr_record_marked_is_view(ptr ${obj})`);
  B.br(join);
  B.startBlock(join);
  const answer = B.tmp();
  B.line(`${answer} = phi i1 [ false, %${from} ], [ ${view}, %${ask} ]`);
  return answer;
}

/** The address of field `position` (declaration index) of the record
 * `obj` of view-target shape `struct`: the slot itself, or the viewed
 * record's slot when `obj` is a view. Optimized builds test the mark
 * inline and look the slot up out of line; unoptimized builds, which give
 * every value a frame slot, make the address one call.
 *
 * `partial` names a shape a PARTIAL view may present: its viewed record can
 * lack the field, and the slot lookup answers NULL there (scr_record_view_slot),
 * so the address stops with `scr_trap` and `cstr(PARTIAL_VIEW_ABSENT)`. The
 * message is the program's own constant; the runtime carries none.
 *
 * `marked` names a shape whose values may also be frozen: a marked value's
 * lookup answers the viewed record's slot for a view and the value's own
 * slot for a frozen record (scr_record_marked_slot). */
export function recordViewFieldPtr(
  B: BlockBuilder,
  sizeType: "i32" | "i64",
  struct: string,
  obj: string,
  slotIndex: number,
  position: number,
  declare: (decl: string) => void,
  outOfLine: boolean,
  cstr: (text: string) => string,
  partial = false,
  marked = false,
): string {
  if (outOfLine) {
    const field = marked ? "scr_record_marked_field" : "scr_record_view_field";
    declare(`declare ptr @${field}(ptr, ${sizeType}, ${sizeType})`);
    const ptr = B.tmp();
    B.line(
      `${ptr} = call ptr @${field}(ptr ${obj}, ${sizeType} ptrtoint (ptr getelementptr (%${struct}, ptr null, i32 0, i32 ${slotIndex}) to ${sizeType}), ${sizeType} ${position})`,
    );
    if (!partial) return ptr;
    const absent = B.tmp();
    B.line(`${absent} = icmp eq ptr ${ptr}, null`);
    const trap = B.newLabel("rv.absent");
    const join = B.newLabel("rv.present");
    B.condBr(absent, trap, join, `, !prof !{!"branch_weights", i32 1, i32 1000}`);
    B.startBlock(trap);
    absentTrapLines(B, cstr, declare);
    B.startBlock(join);
    return ptr;
  }
  const own = B.tmp();
  B.line(`${own} = getelementptr inbounds %${struct}, ptr ${obj}, i64 0, i32 ${slotIndex}`);
  const isView = B.tmp();
  for (const line of recordViewTestLines(sizeType, obj, isView)) B.line(line.trimStart());
  const from = B.currentLabel();
  const view = B.newLabel("rv.view");
  const join = B.newLabel("rv.join");
  // Views are rare: the slot lookup stays out of line.
  B.condBr(isView, view, join, `, !prof !{!"branch_weights", i32 1, i32 1000}`);
  B.startBlock(view);
  const viewed = B.tmp();
  if (marked) {
    declare(`declare ptr @scr_record_marked_slot(ptr, ${sizeType}, ptr)`);
    B.line(
      `${viewed} = call ptr @scr_record_marked_slot(ptr ${obj}, ${sizeType} ${position}, ptr ${own})`,
    );
  } else {
    declare(`declare ptr @scr_record_view_slot(ptr, ${sizeType})`);
    B.line(`${viewed} = call ptr @scr_record_view_slot(ptr ${obj}, ${sizeType} ${position})`);
  }
  let viewFrom = view;
  if (partial) {
    const absent = B.tmp();
    B.line(`${absent} = icmp eq ptr ${viewed}, null`);
    const trap = B.newLabel("rv.absent");
    const present = B.newLabel("rv.present");
    B.condBr(absent, trap, present);
    B.startBlock(trap);
    absentTrapLines(B, cstr, declare);
    viewFrom = present;
    B.startBlock(present);
  }
  B.br(join);
  B.startBlock(join);
  const ptr = B.tmp();
  B.line(`${ptr} = phi ptr [ ${own}, %${from} ], [ ${viewed}, %${viewFrom} ]`);
  return ptr;
}

/** The block of an address lookup of a field a partial view lacks: the
 * program stops with its own message (PARTIAL_VIEW_ABSENT) and does not
 * return. */
export function absentTrapLines(
  B: BlockBuilder,
  cstr: (text: string) => string,
  declare: (decl: string) => void,
): void {
  declare(`declare void @scr_trap(ptr)`);
  B.line(`call void @scr_trap(ptr ${cstr(PARTIAL_VIEW_ABSENT)})`);
  B.terminate("unreachable");
}
