/* Record enumeration order chosen from the orders values are built in.
 *
 * Node enumerates an object's string keys as canonical array indices
 * ascending, then every other key in creation order. A record stores its
 * fields name-sorted and enumerates them through one per-shape table,
 * `IrRecordShape.declaredOrder`, which the type mapper fills with the
 * checker's property order of the first type interned to the shape. That
 * table is exact only while every value of the shape is created in that
 * order. This pass replaces it, after lowering, with the order the
 * program's construction sites actually create, when that order is one
 * order. It changes the table's contents only: storage layout, shape
 * identity and every helper's structure stay as they are, so the generated
 * code differs only in the constant order the enumeration surfaces walk.
 *
 * Witnesses, per shape:
 *  - an object literal contributes the order it writes its keys in. Spread
 *    segments contribute their source shape's order (an inheritance edge,
 *    never the desugar's field list), and a key keeps the position of its
 *    first occurrence, so an override inside a spread stays where the
 *    spread put it. A key whose earlier occurrence may be absent at run
 *    time contributes every position it can take;
 *  - a width copy or a rest binding contributes its source shape's order;
 *  - any other construction (synthesized builtin results, opaque runtime
 *    producers) pins today's table;
 *  - checked conversions from dynamic values (typed JSON.parse, values
 *    from JavaScript) contribute nothing: the record-source table keeps
 *    their own key order relative to the chosen table. A shape only they
 *    build keeps today's table, since another table would make values
 *    parsed in today's order keep a source view; a shape object literals
 *    also build takes the literals' order. Their order is unknown, so a
 *    copy out of such a shape cannot be ordered statically. A conversion
 *    builds only the records it can create from a JavaScript value: none
 *    for a boxed primitive or a class instance (a native instance whose
 *    fields its own writes fill), none for a checked function's record
 *    parameters, and none for the checked result of a typed call of a
 *    method the program may replace on its instance. Without a replacement
 *    that result is the method's own native value, boxed and checked back
 *    unchanged; a replacement's result keeps its own order in its record
 *    source, and only copies out of it follow the chosen table, as they
 *    followed today's;
 *  - a literal that starts by spreading a value of its own shape copies
 *    that value's order. While no checked conversion builds the shape,
 *    every value has the one chosen order, so the copy adds no witness;
 *  - a literal that starts by spreading a value of a shape checked
 *    conversions build (an ordered spread) gives the record it builds the
 *    value's record source, when the value has one (record.sourceSpread).
 *    Every value of a shape enumerates in its table or in the order its
 *    record source holds, so the copy has the value's order either way,
 *    and the literal resolves as if the value were in its table's order;
 *  - a write to an optional key that may be absent appends it in Node. A
 *    key no construction creates ("late-only") goes after every key a
 *    construction can create; any other moving write goes after every key.
 *    Two late-only keys are ordered only by a straight-line sequence of
 *    writes through one binding.
 *
 * The orders merge into a precedence graph per shape, topologically sorted
 * with ties broken by today's table, so a shape whose witnesses agree with
 * the table keeps it untouched. A cycle means the order depends on the
 * value: that shape, and every shape copied from it, keeps today's table
 * (and today's SC6002 warnings). Shapes that no order surface observes
 * keep today's table too. */
import type { IrExpr, IrFunction, IrRecordShape, IrStmt, IrType, SrcLoc } from "../../ir/ir.js";
import { dynUndefinedExpr, numLit, strLit, varRef } from "../../ir/build.js";
import {
  arrayOf,
  BOOL,
  DYN,
  F64,
  KEY_ORDER_FIELD,
  STRING,
  shapeHasAccessorSlots,
  shapeKeyOrders,
  typeEquals,
  UNDEFINED_T,
  VOID,
} from "../../ir/ir.js";
import {
  everyExprChild,
  everyStmtChild,
  everyTypeChild,
  transformStmtList,
} from "../../ir/traverse.js";
import type { Lowerer } from "./lowerer.js";
import type { JournalTable } from "./unit-journal.js";
import * as ts from "../ts7/adapter.js";
import { ALWAYS_THROW_LIB_FNS } from "../../ir/builtin-effects.js";
import { replaceChildExpr } from "../../ir/fields.generated.js";
import { InternalCompilerError } from "../../errors.js";
import { recordMayKeepSource, recordSourceTest } from "./record-sources.js";
import {
  keyOrderUntracedDiag,
  type KeyOrderUntracedCause,
  type ScrDiagnostic,
} from "../../diagnostics/diagnostic.js";

/** The statements a key-order helper runs for record `ref`: `walks[0]`,
 * its walk over the shape's table, or, for a shape with orderVariants, a
 * branch per order (walks[i] for order i) on the value's KEY_ORDER_FIELD.
 * `walks` follows shapeKeyOrders. */
export function perKeyOrder(
  shape: IrRecordShape,
  ref: IrExpr,
  walks: readonly IrStmt[][],
  loc: SrcLoc,
): IrStmt[] {
  let tail = walks[0]!;
  for (let i = walks.length - 1; i >= 1; i--) {
    const index: IrExpr = {
      kind: "recordGet",
      obj: ref,
      shapeId: shape.id,
      field: KEY_ORDER_FIELD,
      type: F64,
      loc,
    };
    const cond: IrExpr = {
      kind: "bin",
      op: "===",
      left: index,
      right: { kind: "numLit", value: i, type: F64, loc },
      type: BOOL,
      loc,
    };
    tail = [{ kind: "if", cond, then: walks[i]!, else_: tail, loc }];
  }
  return tail;
}

/** One property of an object literal, in source order. */
export type KeyOrderSegment =
  /** An explicit key (`definite`), or a conditional spread's key, which
   * exists only when its condition holds. */
  | { kind: "key"; name: string; definite: boolean }
  /** `...source` of a record shape; `maybeAbsent` when the whole source
   * can be undefined (`...options` of `T | undefined`). `value` is the
   * binding the literal evaluated the source into, when it has one. */
  | { kind: "spread"; shapeId: string; maybeAbsent: boolean; value?: IrExpr & { kind: "varRef" } }
  /** A spread whose keys are only known at run time. */
  | { kind: "opaque" };

/** A declared spread merge (`{ ...a, ...b }` typed as one declared shape,
 * lowerDeclaredSpreadMerge): the hidden local it fills and the sources it
 * spreads, in source order. Node's copy enumerates each source's own keys
 * as the spreads run, which the record keeps as its source when an order
 * surface observes the shape (keepDeclaredMerges). */
export interface DeclaredMergeNote {
  /** The hidden local every source's helper writes (`%declMerge`). */
  outLocalId: string;
  /** One entry per spread source, in source order. */
  sources: IrType[];
  /** Every source's keys can be read at run time and the target can keep a
   * source, so the merge can carry the copy's own order. */
  noteable: boolean;
}

/** One contributor of a width literal, in source order: a spread source's
 * binding (whose own keys the copy takes when the spread runs), or an
 * explicit key the literal creates at that position. */
export type WidthSegment =
  | { kind: "spread"; value: IrExpr & { kind: "varRef" } }
  | { kind: "key"; name: string };

/** A width literal's contributors and whether its static copy drops source
 * keys the target does not declare. */
export interface WidthNote {
  segments: readonly WidthSegment[];
  drops: boolean;
}

/** A note a unit's lowering attached, before its unit names the function
 * that holds its node (KeyOrderNotes.noteUnit). */
type PendingNote =
  | { readonly kind: "literal"; readonly node: IrExpr; readonly segments: KeyOrderSegment[] }
  | { readonly kind: "copy"; readonly node: IrExpr; readonly shapeId: string }
  | { readonly kind: "methodResult"; readonly node: IrExpr; readonly name: string }
  | { readonly kind: "merge"; readonly node: IrExpr; readonly note: DeclaredMergeNote }
  | { readonly kind: "width"; readonly node: IrExpr; readonly note: WidthNote }
  | {
      readonly kind: "sourceProbe";
      readonly node: IrExpr;
      readonly receiver: IrExpr;
      readonly key: string;
    }
  | { readonly kind: "clone"; readonly node: IrExpr }
  | { readonly kind: "observe"; readonly shapeId: string };

/** One entry of the key-order journal: an observed shape, or a note with the
 * function that holds its node and the node's position in that function's
 * walk. */
type JournalNoteOp =
  | { readonly k: "observe"; readonly s: string }
  | { readonly k: "note"; readonly f: string; readonly at: number; readonly n: JournalNote };

/** A note's payload as an entry holds it; a node it names is the position
 * of that node in the holding function's walk. */
type JournalNote =
  | { readonly k: "literal"; readonly s: readonly JournalSegment[] }
  | { readonly k: "copy"; readonly s: string }
  | { readonly k: "methodResult"; readonly n: string }
  | { readonly k: "merge"; readonly o: string; readonly s: readonly IrType[]; readonly n: boolean }
  | {
      readonly k: "width";
      readonly s: readonly (
        | { readonly k: "key"; readonly n: string }
        | { readonly k: "spread"; readonly v: number }
      )[];
      readonly d: boolean;
    }
  | { readonly k: "sourceProbe"; readonly r: number; readonly key: string }
  | { readonly k: "clone" };

/** An object-literal segment as an entry holds it. */
type JournalSegment =
  | { readonly k: "key"; readonly n: string; readonly d: boolean }
  | { readonly k: "spread"; readonly s: string; readonly a: boolean; readonly v?: number }
  | { readonly k: "opaque" };

/** `note` as a journal entry, with the nodes it names by their positions in
 * `index`, or null when one of those nodes is not in the walk. */
function encodeNote(
  note: Exclude<PendingNote, { kind: "observe" }>,
  fn: string,
  index: ReadonlyMap<object, number>,
): string | null {
  const at = index.get(note.node);
  if (at === undefined) return null;
  const position = (node: IrExpr): number | undefined => index.get(node);
  let body: JournalNote;
  switch (note.kind) {
    case "literal": {
      const segments: JournalSegment[] = [];
      for (const segment of note.segments) {
        if (segment.kind === "key")
          segments.push({ k: "key", n: segment.name, d: segment.definite });
        else if (segment.kind === "opaque") segments.push({ k: "opaque" });
        else {
          const value = segment.value === undefined ? undefined : position(segment.value);
          if (segment.value !== undefined && value === undefined) return null;
          segments.push({
            k: "spread",
            s: segment.shapeId,
            a: segment.maybeAbsent,
            ...(value === undefined ? {} : { v: value }),
          });
        }
      }
      body = { k: "literal", s: segments };
      break;
    }
    case "copy":
      body = { k: "copy", s: note.shapeId };
      break;
    case "methodResult":
      body = { k: "methodResult", n: note.name };
      break;
    case "merge":
      body = {
        k: "merge",
        o: note.note.outLocalId,
        s: note.note.sources,
        n: note.note.noteable,
      };
      break;
    case "width": {
      const segments: ({ k: "key"; n: string } | { k: "spread"; v: number })[] = [];
      for (const segment of note.note.segments) {
        if (segment.kind === "key") segments.push({ k: "key", n: segment.name });
        else {
          const value = position(segment.value);
          if (value === undefined) return null;
          segments.push({ k: "spread", v: value });
        }
      }
      body = { k: "width", s: segments, d: note.note.drops };
      break;
    }
    case "sourceProbe": {
      const receiver = position(note.receiver);
      if (receiver === undefined) return null;
      body = { k: "sourceProbe", r: receiver, key: note.key };
      break;
    }
    case "clone":
      body = { k: "clone" };
      break;
  }
  return JSON.stringify({ k: "note", f: fn, at, n: body });
}

/** The segments an entry holds, with the nodes it names resolved by
 * `at`. */
function decodeSegments(
  segments: readonly JournalSegment[],
  at: (index: number) => IrExpr,
): KeyOrderSegment[] {
  return segments.map((segment) => {
    if (segment.k === "key") return { kind: "key", name: segment.n, definite: segment.d };
    if (segment.k === "opaque") return { kind: "opaque" };
    return {
      kind: "spread",
      shapeId: segment.s,
      maybeAbsent: segment.a,
      ...(segment.v === undefined ? {} : { value: at(segment.v) as IrExpr & { kind: "varRef" } }),
    };
  });
}

/** Witness notes the lowering attaches to the IR nodes it builds. Keyed by
 * node identity, so nodes a speculative lowering discards are never walked.
 * Literals the IR rewriters rebuild (traverse.ts mapExprChildren) carry
 * their notes over (follow); a node rebuilt any other way falls back to
 * pinning. */
export class KeyOrderNotes {
  private readonly literals = new Map<IrExpr, KeyOrderSegment[]>();
  private readonly copies = new Map<IrExpr, string>();
  private readonly methodResults = new Map<IrExpr, string>();
  /** Declared spread merges, by the wrapper that builds them. */
  private readonly merges = new Map<IrExpr, DeclaredMergeNote>();
  /** Literals whose spreads copy source keys the target does not declare
   * (a width spread), with their contributors (keepWidthSpreads), and
   * every spread literal over a shape that can keep a source (same-shape
   * copies, which keep the source's undeclared keys when it has any). */
  private readonly widths = new Map<IrExpr, WidthNote>();
  /** `"k" in r` answers over a closed record whose literal key the shape
   * does not declare, with the receiver the static form evaluated
   * (keepSourceProbes). */
  private readonly sourceProbes = new Map<IrExpr, { receiver: IrExpr; key: string }>();
  /** Same-shape `{ ...r, k: v }` clones (lowerObjectLiteral's recordClone
   * fast path), which copy the source's own keys too (keepRecordClones). */
  private readonly clones = new Set<IrExpr>();
  /** Shapes a frontend order surface (keys, values/entries, inspect,
   * index-signature merges) walks. */
  readonly observed = new Set<string>();
  /** Shapes whose table this pass replaced. */
  readonly changed = new Set<string>();
  /** Declared spread merges this pass kept as a record's source
   * (keepDeclaredMerges). A kept merge holds the copy's own order, so the
   * captures that consult a kept source must be active (lowerer.ts). */
  keptDeclaredMerges = 0;
  /** Width-spread literals this pass kept as a record's source
   * (keepWidthSpreads). A kept copy holds undeclared keys, so the
   * index-signature capture must consult it (lowerer.ts). */
  keptWidthSpreads = 0;
  /** The shapes those kept merges and copies build. A declared merge, width
   * spread, or clone only keeps a source on a shape in here: the reflective
   * helpers (lower-calls.ts) answer through the kept source for these only
   * and stay static for every other shape, and the pass reads it back as a
   * spread source that can already hold one. */
  readonly keptSourceShapes = new Set<string>();
  /** SC6014 for each observed shape whose values create their keys in an
   * order this pass could not follow: the shape kept one table for every
   * value (applyKeyOrderWitnesses). */
  readonly warnings: ScrDiagnostic[] = [];

  /** What this pass itself made, which a unit's lowering cannot change: the
   * shapes it rewrote, the shapes whose record source it kept, and its
   * warnings (unit-journal.ts). */
  journalSizes(): number[] {
    return [this.changed.size, this.keptSourceShapes.size, this.warnings.length];
  }

  /** The notes the unit being lowered attached, until its unit names them
   * (beginUnit, noteUnit), or null outside a unit. */
  private pending: PendingNote[] | null = null;
  /** The notes units attached, by the function that holds each node and the
   * node's position in it (journalTable), or null when the note does not
   * encode. */
  private readonly journalLog: (string | null)[] = [];
  /** Why an entry cannot be applied, for the entries that cannot. */
  private readonly journalWhy = new Map<number, string>();
  /** The entries a record added, waiting for the functions this build keeps
   * (apply, attach). */
  private pendingAttach: string[] = [];

  /** Starts collecting the notes the next unit's lowering attaches
   * (noteUnit). */
  beginUnit(): void {
    this.pending = [];
  }

  /** The notes the lowering of `unit`, whose own function is `unitFn`, has
   * attached since beginUnit, as a table a unit's record carries
   * (unit-journal.ts). An entry names the function that holds the note's
   * node (`unit` for the unit's own, else the function's name) and the
   * node's position in the function's walk; applying the entries attaches
   * them to the functions a reused build keeps (attach). A note on a node of
   * none of `functions` leaves the unit without a record, because no entry
   * could name it. */
  noteUnit(unit: string, functions: readonly IrFunction[]): void {
    const pending = this.pending;
    this.pending = null;
    if (pending === null || pending.length === 0) return;
    const walks = functions.map((fn, slot) => {
      const nodes: (IrExpr | IrStmt)[] = [];
      const index = new Map<object, number>();
      const expr = (node: IrExpr): boolean => {
        index.set(node, nodes.length);
        nodes.push(node);
        everyExprChild(node, expr, stmt);
        return true;
      };
      const stmt = (node: IrStmt): boolean => {
        index.set(node, nodes.length);
        nodes.push(node);
        everyStmtChild(node, expr, stmt);
        return true;
      };
      for (const statement of fn.body) stmt(statement);
      return { slot, nodes, index };
    });
    for (const note of pending) {
      if (note.kind === "observe") {
        this.journalLog.push(JSON.stringify({ k: "observe", s: note.shapeId }));
        continue;
      }
      const walk = walks.find((candidate) => candidate.index.has(note.node));
      // A node of no function the unit produced is one the witness pass
      // never walks (a speculative lowering's AST the unit discarded), so
      // no record needs the note.
      if (walk === undefined) continue;
      const encoded = encodeNote(
        note,
        walk.slot === 0 ? unit : functions[walk.slot]!.name,
        walk.index,
      );
      if (encoded === null) this.journalWhy.set(this.journalLog.length, `encoding:${note.kind}`);
      this.journalLog.push(encoded);
    }
  }

  /** The notes units attached as a table a unit's record carries
   * (unit-journal.ts). `functions` finds a kept function by the name its
   * entries hold. */
  journalTable(functions: (name: string) => IrFunction | undefined): JournalTable {
    return {
      name: "keyOrder",
      size: () => this.journalLog.length,
      // The notes a record adds are the notes of its unit's lowering; this
      // build holds none of them until it applies the record.
      holds: () => false,
      agrees: () => true,
      entries: (from) => {
        const out: string[] = [];
        for (let at = from; at < this.journalLog.length; at++) {
          const text = this.journalLog[at]!;
          if (text === null) return null;
          out.push(text);
        }
        return out;
      },
      blocked: (from) => {
        for (let at = from; at < this.journalLog.length; at++) {
          const why = this.journalWhy.get(at);
          if (why !== undefined) return why;
        }
        return null;
      },
      apply: (entries) => {
        for (const entry of entries) {
          const op = JSON.parse(entry) as JournalNoteOp;
          if (op.k === "observe") this.observed.add(op.s);
          else this.pendingAttach.push(entry);
          this.journalLog.push(entry);
        }
      },
      truncate: (from) => {
        this.journalLog.length = from;
      },
      attach: () => this.attach(functions),
    };
  }

  /** Attaches the notes a record added to the functions this build keeps
   * (journalTable.attach). */
  private attach(functions: (name: string) => IrFunction | undefined): void {
    const entries = this.pendingAttach;
    this.pendingAttach = [];
    const walks = new Map<string, (IrExpr | IrStmt)[]>();
    for (const entry of entries) {
      const op = JSON.parse(entry) as JournalNoteOp;
      if (op.k === "observe") continue;
      let nodes = walks.get(op.f);
      if (nodes === undefined) {
        const fn = functions(op.f);
        if (fn === undefined)
          throw new InternalCompilerError(`key-order record names unknown function ${op.f}`);
        nodes = [];
        const expr = (node: IrExpr): boolean => {
          nodes!.push(node);
          everyExprChild(node, expr, stmt);
          return true;
        };
        const stmt = (node: IrStmt): boolean => {
          nodes!.push(node);
          everyStmtChild(node, expr, stmt);
          return true;
        };
        for (const statement of fn.body) stmt(statement);
        walks.set(op.f, nodes);
      }
      const node = nodes[op.at];
      if (node === undefined)
        throw new InternalCompilerError(
          `key-order record names no node ${op.at} of function ${op.f}`,
        );
      this.applyNote(op.n, node as IrExpr, nodes);
    }
  }

  /** Adds `note` to the node `node`, resolving the nodes it names by their
   * positions in the function's walk. */
  private applyNote(note: JournalNote, node: IrExpr, nodes: readonly (IrExpr | IrStmt)[]): void {
    const at = (index: number): IrExpr => {
      const held = nodes[index];
      if (held === undefined)
        throw new InternalCompilerError(`key-order record names no node ${index}`);
      return held as IrExpr;
    };
    switch (note.k) {
      case "literal":
        this.literals.set(node, decodeSegments(note.s, at));
        break;
      case "copy":
        this.copies.set(node, note.s);
        break;
      case "methodResult":
        this.methodResults.set(node, note.n);
        break;
      case "merge":
        this.merges.set(node, { outLocalId: note.o, sources: [...note.s], noteable: note.n });
        break;
      case "width":
        this.widths.set(node, {
          segments: note.s.map((segment): WidthSegment =>
            segment.k === "key"
              ? { kind: "key", name: segment.n }
              : { kind: "spread", value: at(segment.v) as IrExpr & { kind: "varRef" } },
          ),
          drops: note.d,
        });
        break;
      case "sourceProbe":
        this.sourceProbes.set(node, { receiver: at(note.r), key: note.key });
        break;
      case "clone":
        this.clones.add(node);
        break;
    }
  }

  private note(note: PendingNote): void {
    this.pending?.push(note);
  }

  literal(node: IrExpr, segments: KeyOrderSegment[]): IrExpr {
    this.literals.set(node, segments);
    this.note({ kind: "literal", node, segments });
    return node;
  }

  /** A record literal whose spreads copy source keys the target does not
   * declare (`drops`), with its contributors. */
  width(node: IrExpr, segments: WidthSegment[], drops: boolean): IrExpr {
    this.widths.set(node, { segments, drops });
    this.note({ kind: "width", node, note: { segments, drops } });
    return node;
  }

  widthOf(node: IrExpr): WidthNote | undefined {
    return this.widths.get(node);
  }

  /** A statically-false `"k" in r` over a closed record, which a kept
   * source can make true. */
  sourceProbe(node: IrExpr, receiver: IrExpr, key: string): IrExpr {
    this.sourceProbes.set(node, { receiver, key });
    this.note({ kind: "sourceProbe", node, receiver, key });
    return node;
  }

  sourceProbeOf(node: IrExpr): { receiver: IrExpr; key: string } | undefined {
    return this.sourceProbes.get(node);
  }

  /** A same-shape `{ ...r, k: v }` clone, which copies the source's own
   * keys as Node does. */
  clone(node: IrExpr): IrExpr {
    this.clones.add(node);
    this.note({ kind: "clone", node });
    return node;
  }

  isClone(node: IrExpr): boolean {
    return this.clones.has(node);
  }

  copy(node: IrExpr, sourceShapeId: string): IrExpr {
    this.copies.set(node, sourceShapeId);
    this.note({ kind: "copy", node, shapeId: sourceShapeId });
    return node;
  }

  /** The checked result of a typed call of method `name`, which the program
   * may replace on its instance (class-callbacks.ts classCallbackCall). */
  methodResult(node: IrExpr, name: string): IrExpr {
    this.methodResults.set(node, name);
    this.note({ kind: "methodResult", node, name });
    return node;
  }

  /** A pass rebuilt `from` as `to` (traverse.ts mapExprChildren): the
   * rebuilt node is the same construction, so it keeps the witness. */
  follow(from: IrExpr, to: IrExpr): void {
    const pending = this.pending;
    if (pending !== null)
      for (let at = 0; at < pending.length; at++) {
        const note = pending[at]!;
        if (note.kind !== "observe" && note.node === from)
          pending[at] = { ...note, node: to } as PendingNote;
      }
    const segments = this.literals.get(from);
    if (segments !== undefined) this.literals.set(to, segments);
    const source = this.copies.get(from);
    if (source !== undefined) this.copies.set(to, source);
    const method = this.methodResults.get(from);
    if (method !== undefined) this.methodResults.set(to, method);
    const merge = this.merges.get(from);
    if (merge !== undefined) this.merges.set(to, merge);
    const width = this.widths.get(from);
    if (width !== undefined) this.widths.set(to, width);
    const probe = this.sourceProbes.get(from);
    if (probe !== undefined) this.sourceProbes.set(to, probe);
    if (this.clones.has(from)) this.clones.add(to);
  }

  /** A declared spread merge's wrapper, with its result local and sources. */
  declaredMerge(node: IrExpr, note: DeclaredMergeNote): IrExpr {
    this.merges.set(node, note);
    this.note({ kind: "merge", node, note });
    return node;
  }

  declaredMergeOf(node: IrExpr): DeclaredMergeNote | undefined {
    return this.merges.get(node);
  }

  observe(type: IrType): void {
    if (type.kind !== "record" || this.observed.has(type.shapeId)) return;
    this.observed.add(type.shapeId);
    this.note({ kind: "observe", shapeId: type.shapeId });
  }

  literalOf(node: IrExpr): KeyOrderSegment[] | undefined {
    return this.literals.get(node);
  }

  copyOf(node: IrExpr): string | undefined {
    return this.copies.get(node);
  }

  /** The method whose checked result `node` is, if it is one. */
  methodResultOf(node: IrExpr): string | undefined {
    return this.methodResults.get(node);
  }
}

const isArrayIndex = (name: string): boolean => {
  const n = Number(name);
  return Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === name;
};

interface WriteSite {
  field: string;
  kind: "write" | "delete" | "clone";
  fn: string;
  binding: string | null;
  loop: string;
  pos: number;
  loc: SrcLoc;
  /** For a clone override: the binding the clone copies, and the shape that
   * binding has (when it is a record). */
  source?: string | null;
  sourceShapeId?: string;
}

interface BindingInit {
  count: number;
  fn: string;
  loop: string;
  pos: number;
  fresh: boolean;
  /** The first value the binding is initialized with. */
  value: IrExpr | null;
}

/** The operand a field or element read reads, or a member write writes. */
function memberReceiver(e: IrExpr): IrExpr | undefined {
  switch (e.kind) {
    case "recordGet":
    case "recordKeyGet":
    case "recordHas":
    case "fieldGet":
    case "fieldIncDec":
      return e.obj;
    case "arrayGet":
    case "arrayHas":
    case "arrayState":
      return e.arr;
    default:
      return undefined;
  }
}

/** The operand a member or element write writes through. */
function memberWriteReceiver(s: IrStmt): IrExpr | undefined {
  switch (s.kind) {
    case "recordSet":
    case "recordKeySet":
    case "recordKeyDelete":
      return s.obj;
    case "fieldSet":
      return s.obj;
    case "arraySet":
    case "bytesSet":
    case "arraySetLength":
    case "arraySetUndefined":
    case "arrayDelete":
      return s.arr;
    default:
      return undefined;
  }
}

interface ShapeFacts {
  literals: KeyOrderSegment[][];
  copies: { source: string; keys: Set<string>; loc: SrcLoc }[];
  /** The first construction of the shape the walk met. */
  site: SrcLoc | null;
  /** A construction in today's order (synthesized literal). */
  pinned: boolean;
  /** An opaque runtime producer: today's order, any key may be absent. */
  opaque: boolean;
  /** A checked conversion from a dynamic value. */
  runtime: boolean;
  clones: boolean;
  present: Set<string>;
  absent: Set<string>;
  deleted: Set<string>;
  writes: WriteSite[];
}

type Resolved = { order: string[] } | "unknown";

/** A literal that starts with `...value`: the sequence that evaluates the
 * value into its binding and then builds the literal, and its function. */
interface LeadingSpread {
  wrapper: IrExpr & { kind: "seqExpr" };
  literal: IrExpr & { kind: "recordLit" };
  fn: IrFunction;
}

/** `structuredClone(v)` checked back into v's own type: the copy is built
 * from v's dyn view, so it creates exactly v's keys in v's order. */
function orderPreservingClone(node: IrExpr & { kind: "dynCheck" }): boolean {
  const value = node.value;
  if (value.kind !== "libCall" || value.fn !== "dyn.structuredClone") return false;
  const source = value.args[0];
  return (
    source !== undefined && source.kind === "dynFrom" && typeEquals(source.value.type, node.type)
  );
}

const PRIMITIVE_KINDS = new Set([
  "f64",
  "bigint",
  "string",
  "bool",
  "undefinedT",
  "nullT",
  "symbol",
]);

/** A checked conversion of a boxed primitive (the `undefined` a dynamic
 * construction passes for a missing argument) answers that primitive or
 * throws: it builds no record. */
function primitiveSource(node: IrExpr & { kind: "dynCheck" }): boolean {
  return node.value.kind === "dynFrom" && PRIMITIVE_KINDS.has(node.value.value.type.kind);
}

/** Whether a census site for a method name can only read the method or
 * install a replacement whose result holds no object: a read
 * (`C.prototype.m`, `obj.m`) outside an assignment target, or an assignment
 * of a function expression whose return type is primitive. Other sites (a
 * computed write of another value, a reflection call, a property bag) may
 * install a replacement that returns a record. */
function replacesWithoutRecords(lowerer: Lowerer, site: ts.Node): boolean {
  const parent = site.parent;
  if (ts.isPropertyAccessExpression(site) || ts.isElementAccessExpression(site))
    return !(
      parent !== undefined &&
      ts.isBinaryExpression(parent) &&
      parent.left === site &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  if (!ts.isBinaryExpression(site) || site.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
    return false;
  let value = site.right;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return false;
  const signatures = lowerer.checker.getCallSignatures(lowerer.typeOf(value));
  return (
    signatures.length > 0 &&
    signatures.every((signature) =>
      primitiveOnly(lowerer.checker.getReturnTypeOfSignature(signature)),
    )
  );
}

/** A compiler helper that boxes a class's own state for JavaScript's reads:
 * its prototype data and the property and method dispatch over boxed
 * instances. */
function boxesOwnState(fnName: string): boolean {
  return (
    fnName.startsWith("%prototype.data.") ||
    fnName.startsWith("%dyn.class.") ||
    fnName.startsWith("%class.")
  );
}

/** A type whose values are primitives (or void): it holds no record. */
function primitiveOnly(type: ts.Type): boolean {
  if (type.isUnionType()) return ts.constituentTypes(type).every(primitiveOnly);
  return (
    (type.flags &
      (ts.TypeFlags.StringLike |
        ts.TypeFlags.NumberLike |
        ts.TypeFlags.BooleanLike |
        ts.TypeFlags.BigIntLike |
        ts.TypeFlags.ESSymbolLike |
        ts.TypeFlags.Null |
        ts.TypeFlags.Undefined |
        ts.TypeFlags.Void |
        ts.TypeFlags.Never)) !==
    0
  );
}

/** Chooses each in-scope record shape's enumeration table from its
 * witnesses. Runs once retained reachability has settled the historical
 * tables and derived metadata, before the order-snapshotting helper bodies
 * rebuild. */
export function applyKeyOrderWitnesses(lowerer: Lowerer, fns: readonly IrFunction[]): void {
  const notes = lowerer.keyOrder;
  const shapes = lowerer.shapes;
  const facts = new Map<string, ShapeFacts>();
  const factsOf = (shapeId: string): ShapeFacts => {
    let f = facts.get(shapeId);
    if (f === undefined) {
      f = {
        literals: [],
        copies: [],
        site: null,
        pinned: false,
        opaque: false,
        runtime: false,
        clones: false,
        present: new Set(),
        absent: new Set(),
        deleted: new Set(),
        writes: [],
      };
      facts.set(shapeId, f);
    }
    return f;
  };
  /** Partial record assertions: the literal a partial view keeps, and the
   * asserted shape whose key-order table the literal's own order indexes. */
  const viewPairs: { literal: IrExpr & { kind: "recordLit" }; target: string; loc: SrcLoc }[] = [];
  /** Partial-view target shapes: their runtime values may enumerate keys
   * in the order writes added them, so a spread copies the value's own
   * source rather than reading the shape's table. */
  const viewTargets = new Set<string>();
  /** Record literals built at each shape, whether or not the pass notes an
   * order for them: a shape a partial view adds a hidden slot to must be
   * built by nothing but those partial literals. */
  const literalCounts = new Map<string, number>();
  const observedRoots: IrType[] = [];
  /** The receivers of the program's own-key presence tests. */
  const presenceRoots: IrType[] = [];
  const inits = new Map<string, BindingInit>();
  const undefinedArmed = (t: IrType): boolean =>
    t.kind === "union" && lowerer.armTag(t.unionId, UNDEFINED_T) >= 0;
  const containsAbsent = (value: IrExpr): boolean =>
    value.kind === "fieldAbsent" ||
    (value.kind === "ternary" && (containsAbsent(value.then) || containsAbsent(value.else_)));

  /** Every record shape a type can hold, through fields, arms, elements,
   * callables, promises and class fields. */
  /** Each walk shares one `seen` set per result set, so every type graph
   * is walked once however many roots reach it.
   *
   * `produced` walks only what a checked conversion into the type can
   * build. It answers an existing native instance for a class type (a plain
   * object cannot acquire a class brand; only %Error rebuilds), so the
   * records the instance's fields hold come from the class's own writes and
   * its checked field setters, each a witness of its own. A checked
   * function's parameters receive native values: a record parameter is
   * passed out, never built, though a callback among them receives values
   * built from JavaScript again. `built` false starts the walk at a value
   * passed out (a native value boxed for JavaScript); `writes` false leaves
   * out what JavaScript could write into the containers passed out, so the
   * walk counts only what the functions among them receive. */
  const shapesIn = (
    type: IrType,
    out: Set<string>,
    seen: Set<string>,
    produced = false,
    built = true,
    writes = true,
  ): void => {
    const visit = (t: IrType, built: boolean): boolean => {
      const mark = built ? "" : "-";
      // A container JavaScript builds converts into fresh native storage, so
      // its children are built too. One passed out stays shared: JavaScript
      // writes into it (built children) and reads native values out of it,
      // such as callbacks whose parameters it then builds (children passed
      // out). Those children count in both directions.
      const child = (type: IrType): boolean => {
        if (built || writes) visit(type, true);
        if (!built) visit(type, false);
        return true;
      };
      if (t.kind === "record") {
        if (seen.has(mark + "r:" + t.shapeId)) return true;
        seen.add(mark + "r:" + t.shapeId);
        if (built) out.add(t.shapeId);
        const shape = shapes.get(t.shapeId);
        if (shape) {
          for (const f of shape.fields) child(f.type);
          if (shape.indexValue) child(shape.indexValue);
        }
        return true;
      }
      if (t.kind === "union") {
        if (seen.has(mark + "u:" + t.unionId)) return true;
        seen.add(mark + "u:" + t.unionId);
        for (const arm of lowerer.unions.get(t.unionId)?.arms ?? []) visit(arm, built);
        return true;
      }
      if (t.kind === "object") {
        if (produced && t.className !== "%Error") return true;
        if (seen.has(mark + "c:" + t.className)) return true;
        seen.add(mark + "c:" + t.className);
        for (const f of lowerer.classes.get(t.className)?.def.fields ?? []) child(f.type);
        return true;
      }
      if (produced && t.kind === "func") {
        for (const param of t.params) visit(param, !built);
        return visit(t.ret, built);
      }
      return everyTypeChild(t, child);
    };
    visit(type, built);
  };
  const opaqueShapes = new Set<string>();
  const opaqueSeen = new Set<string>();
  const runtimeShapes = new Set<string>();
  const runtimeSeen = new Set<string>();
  /** Shapes the declaration-typed boundary converts into (adopting casts):
   * their values come from package code that builds them in the
   * declaration's order, the order their table holds. */
  const declaredShapes = new Set<string>();
  const declaredSeen = new Set<string>();
  const boxedSeen = new Set<string>();
  /** The checked result of a replaceable method call while every site that
   * can replace the method installs functions that return no record. */
  const unchangedMethodResult = (node: IrExpr): boolean => {
    const name = notes.methodResultOf(node);
    if (name === undefined) return false;
    const sites = lowerer.methodAccessSites.get(name) ?? [];
    return sites.every((site) => replacesWithoutRecords(lowerer, site));
  };
  const producedBy = (type: IrType, opaque: boolean): void => {
    if (opaque) shapesIn(type, opaqueShapes, opaqueSeen);
    else shapesIn(type, runtimeShapes, runtimeSeen, true);
  };
  /** The shapes a checked conversion in this program builds, which are the
   * only values that already hold a source when this pass runs (the ones
   * this pass keeps join keptSourceShapes as it decides). Collected by the
   * walk below, which already meets every conversion. */
  const convertedShapes = new Set<string>();
  const convertedSeen = new Set<string>();

  // ── collection ──────────────────────────────────────────────────────
  let pos = 0;
  let fnName = "";
  let currentFn: IrFunction | null = null;
  /** Literals that start by spreading a binding, by their witness: where
   * each one is built. A literal's notes are shared by its rebuilt copies,
   * so `literalSites` counts every literal of each witness. */
  const leadingSpreads = new Map<KeyOrderSegment[], LeadingSpread[]>();
  /** Declared spread merges (KeyOrderNotes.declaredMerge), where each is
   * built. */
  const mergeSites: {
    wrapper: IrExpr & { kind: "seqExpr" };
    note: DeclaredMergeNote;
    fn: IrFunction;
  }[] = [];
  /** Width literals (KeyOrderNotes.width), where each is built. */
  const widthSites: (LeadingSpread & { note: WidthNote })[] = [];
  /** `"k" in r` sites a kept source can answer true (keepSourceProbes). */
  const probeSites: { node: IrExpr; fn: IrFunction }[] = [];
  /** Same-shape `{ ...r, k: v }` clones that copy the source's own keys
   * (keepRecordClones). */
  const cloneSites: { node: IrExpr; fn: IrFunction }[] = [];
  const literalSites = new Map<KeyOrderSegment[], number>();
  /** Where the first literal of each witness is written. */
  const literalLocs = new Map<readonly KeyOrderSegment[], SrcLoc>();
  const loops: number[] = [];
  let loopIds = 0;
  const loopKey = (): string => loops.join("/");
  /** Bindings initialized by another binding's reference (`const view =
   * value`, the snapshot a union-receiver write takes), so writes through
   * either count as writes through the one object. */
  const aliases = new Map<string, { target: string; fn: string }>();
  const bindingOf = (obj: IrExpr): string | null => {
    let o = obj;
    while (o.kind === "unionNarrow" || o.kind === "downcast") o = o.value;
    if (o.kind !== "varRef") return null;
    let id = o.localId;
    const seen = new Set<string>();
    for (;;) {
      const alias = aliases.get(id);
      if (!alias || alias.fn !== fnName || inits.get(id)?.count !== 1 || seen.has(id)) return id;
      seen.add(id);
      id = alias.target;
    }
  };
  const noteInit = (id: string, init: IrExpr): void => {
    const previous = inits.get(id);
    if (previous !== undefined) {
      previous.count++;
      return;
    }
    if (init.kind === "varRef") aliases.set(id, { target: init.localId, fn: fnName });
    const fresh =
      init.kind === "recordLit" ||
      init.kind === "recordClone" ||
      (init.kind === "seqExpr" && init.result.kind === "recordLit");
    inits.set(id, { count: 1, fn: fnName, loop: loopKey(), pos, fresh, value: init });
  };
  const visitExpr = (e: IrExpr): void => {
    const probe = notes.sourceProbeOf(e);
    if (probe !== undefined && currentFn !== null) {
      probeSites.push({ node: e, fn: currentFn });
      presenceRoots.push(probe.receiver.type);
    }
    if (e.kind === "call" && e.callee.startsWith("%obj.hasOwn") && e.args[0] !== undefined)
      presenceRoots.push(e.args[0].type);
    switch (e.kind) {
      case "recordLit": {
        if (e.type.kind !== "record") return;
        literalCounts.set(e.type.shapeId, (literalCounts.get(e.type.shapeId) ?? 0) + 1);
        const f = factsOf(e.type.shapeId);
        f.site ??= e.loc;
        const presentKeys = new Set<string>();
        for (const field of e.fields) {
          if (field.overflow) continue;
          if (field.value.kind === "fieldAbsent") {
            f.absent.add(field.name);
            continue;
          }
          presentKeys.add(field.name);
          f.present.add(field.name);
          if (containsAbsent(field.value)) f.absent.add(field.name);
        }
        const segments = notes.literalOf(e);
        const copy = notes.copyOf(e);
        if (segments !== undefined) {
          f.literals.push(segments);
          literalSites.set(segments, (literalSites.get(segments) ?? 0) + 1);
          if (!literalLocs.has(segments)) literalLocs.set(segments, e.loc);
        } else if (copy !== undefined)
          f.copies.push({ source: copy, keys: presentKeys, loc: e.loc });
        else f.pinned = true;
        return;
      }
      case "recordClone": {
        if (e.type.kind !== "record") return;
        if (notes.isClone(e) && currentFn !== null) cloneSites.push({ node: e, fn: currentFn });
        const f = factsOf(e.type.shapeId);
        f.site ??= e.loc;
        f.clones = true;
        const source = bindingOf(e.source);
        const sourceShapeId = e.source.type.kind === "record" ? e.source.type.shapeId : undefined;
        for (const o of e.overrides)
          f.writes.push({
            field: o.name,
            kind: "clone",
            fn: fnName,
            binding: null,
            loop: "",
            pos,
            loc: e.loc,
            source,
            ...(sourceShapeId === undefined ? {} : { sourceShapeId }),
          });
        return;
      }
      case "assignExpr":
        noteInit(e.localId, e.value);
        return;
      case "seqExpr": {
        // A declared spread merge fills one declared shape from its sources.
        const merge = notes.declaredMergeOf(e);
        if (merge !== undefined && currentFn !== null)
          mergeSites.push({ wrapper: e, note: merge, fn: currentFn });
        // A spread literal evaluates its sources into bindings first.
        const literal = e.result;
        if (literal.kind !== "recordLit" || currentFn === null) return;
        const width = notes.widthOf(literal);
        if (width !== undefined)
          widthSites.push({ wrapper: e, literal, fn: currentFn, note: width });
        const segments = notes.literalOf(literal);
        const first = segments?.[0];
        if (segments === undefined || first?.kind !== "spread" || first.value === undefined) return;
        const list = leadingSpreads.get(segments) ?? [];
        list.push({ wrapper: e, literal, fn: currentFn });
        leadingSpreads.set(segments, list);
        return;
      }
      case "jsonStringify":
      case "dynFrom":
        observedRoots.push(e.value.type);
        // A native value the program hands to JavaScript: the callbacks it
        // holds (itself, a field, an element) receive records JavaScript
        // builds. The helpers that box the program's own state for
        // JavaScript's reads (a class's prototype slots and property
        // dispatch) hand out the class's methods, whose arguments the
        // program's own calls pass as native values, as a replaceable
        // method's result above. Writes through the boxed value are left
        // out: reading a boxed value creates no record.
        if (!boxesOwnState(fnName))
          shapesIn(e.value.type, runtimeShapes, boxedSeen, true, false, false);
        return;
      case "recordKeyGet":
        observedRoots.push(e.obj.type);
        return;
      case "libCall":
        // Runtime surfaces (console, util.format, workers) that take a
        // record may walk its keys; runtime builders make new records.
        for (const arg of e.args) observedRoots.push(arg.type);
        // An always-throwing call stands in for a value (`error.nodeThrow`
        // in a narrowing ternary) and never produces one. Other calls
        // whose signature result is VOID are typed by their use site and
        // build the record at run time (`server.address()`).
        if (!ALWAYS_THROW_LIB_FNS.has(e.fn)) producedBy(e.type, true);
        return;
      case "intrinsic":
        // Intrinsics hand back values built elsewhere, except allSettled's
        // result records; console output renders through the inspect
        // helpers, which note their shapes.
        if (e.name === "promise.allSettled") producedBy(e.type, true);
        return;
      case "ffiCall":
      case "strIntrinsic":
      case "regexIntrinsic":
      case "bytesIntrinsic":
      // Promise.withResolvers records are built by the backend in a fixed
      // layout.
      case "promiseWithResolvers":
        producedBy(e.type, true);
        return;
      case "genResume": {
        // A resume builds at most its IteratorResult record ({ done, value }
        // in a fixed layout; an async generator's settles a promise of it).
        // The value it carries is the generator's own yielded or returned
        // value, which the generator's body constructs. The record-free
        // drives build nothing: `value` moves that value out, and step,
        // close and a record-free delegate answer a boolean or nothing.
        if (e.mode === "step" || e.mode === "value" || e.mode === "close") return;
        const result = e.type.kind === "promise" ? e.type.inner : e.type;
        if (result.kind === "record") opaqueShapes.add(result.shapeId);
        return;
      }
      case "dynCheck": {
        const checked = e.value;
        // A partial record assertion keeps the literal's own object: the
        // asserted type enumerates it through a view, in the order the
        // literal built its keys.
        if (e.partialView === true && e.type.kind === "record" && checked.kind === "dynFrom") {
          const literal = checked.value;
          if (literal.kind === "recordLit" && literal.type.kind === "record") {
            const targetId = e.type.shapeId;
            const sourceId = literal.type.shapeId;
            const sourceShape = shapes.get(sourceId);
            if (sourceShape !== undefined) {
              // The view keeps the literal's OWN key order: count it as a
              // construction of the asserted type in that order, so a table
              // holds every partial literal's order, not just the source
              // shape's first one.
              factsOf(targetId).literals.push(
                literal.fields
                  .filter((field) => field.name !== KEY_ORDER_FIELD)
                  .map((field) => ({ kind: "key" as const, name: field.name, definite: true })),
              );
              factsOf(targetId).site ??= literal.loc;
              viewTargets.add(targetId);
              viewPairs.push({ literal, target: targetId, loc: e.loc });
            }
            return;
          }
        }
        conversionShapes(lowerer, e.type, convertedShapes, convertedSeen);
        if (e.adopt === true) shapesIn(e.type, declaredShapes, declaredSeen);
        // Conversions that build no record: a boxed primitive, and a
        // replaceable method's result while no replacement the program can
        // install returns a record: then it is the method's own value,
        // boxed and checked back unchanged.
        else if (!orderPreservingClone(e) && !primitiveSource(e) && !unchangedMethodResult(e))
          producedBy(e.type, false);
        return;
      }
      case "dynDestrCheck":
      case "caughtCheck":
      case "caughtNarrow":
        producedBy(e.type, false);
        return;
      default:
        return;
    }
  };
  const visitStmt = (st: IrStmt): void => {
    switch (st.kind) {
      case "recordSet":
        if (st.value.kind === "fieldAbsent") factsOf(st.shapeId).deleted.add(st.field);
        factsOf(st.shapeId).writes.push({
          field: st.field,
          kind: st.value.kind === "fieldAbsent" ? "delete" : "write",
          fn: fnName,
          binding: bindingOf(st.obj),
          loop: loopKey(),
          pos,
          loc: st.loc,
        });
        return;
      case "varDecl":
        if (st.init !== null) noteInit(st.localId, st.init);
        return;
      case "assign":
        noteInit(st.localId, st.value);
        return;
      default:
        return;
    }
  };
  const expr = (e: IrExpr): boolean => {
    pos++;
    visitExpr(e);
    return everyExprChild(e, expr, stmt);
  };
  const stmt = (st: IrStmt): boolean => {
    pos++;
    visitStmt(st);
    if (st.kind === "while" || st.kind === "doWhile" || st.kind === "for" || st.kind === "forOf") {
      loops.push(++loopIds);
      everyStmtChild(st, expr, stmt);
      loops.pop();
      return true;
    }
    return everyStmtChild(st, expr, stmt);
  };
  for (const fn of fns) {
    fnName = fn.name;
    currentFn = fn;
    for (const st of fn.body) stmt(st);
  }
  for (const id of opaqueShapes) {
    const f = factsOf(id);
    f.pinned = true;
    f.opaque = true;
  }
  for (const id of runtimeShapes) factsOf(id).runtime = true;
  for (const id of declaredShapes) if (!runtimeShapes.has(id)) factsOf(id).pinned = true;

  // ── declared spread merges ──────────────────────────────────────────
  // `{ ...a, ...b }` into one declared shape writes the shape's slots in
  // declaration order (lowerDeclaredSpreadMerge), so every order surface
  // reports that order. Node's copy enumerates the sources' own keys in the
  // order the spreads run. When an order surface can observe the target
  // shape (the same observation the tables use below), the merge keeps the
  // copy's own order as the record's source (keepDeclaredMerges). A merge
  // feeding another kept merge is observed through it, so this runs until
  // no site joins.
  const keptMerges = new Set<IrExpr>();
  // ── width spreads ───────────────────────────────────────────────────
  // A width spread keeps the copy's own keys when an order surface can
  // observe its target (keepWidthSpreads). The observation is the one the
  // tables use below, before ordered spreads join it. A source can be
  // another width spread's target, so this runs until no site joins.
  const keptWidths = new Set<IrExpr>();
  const keptClones = new Set<IrExpr>();
  /** The statements each kept site's literal evaluates in (the wrapper's
   * prologue), which the per-instance order plan reads a spread's source
   * binding from after keepWidthSpreads moved the literal into a
   * declaration of its own. */
  const keptLiteralStmts = new Map<IrExpr, readonly IrStmt[]>();
  /** Shapes a kept dropping copy builds: the copy holds keys the shape has
   * no slot for, so its order is its kept source's, and the shape keeps
   * today's table (as a literal with a dropped field does without the
   * kept source). */
  const keptDropShapes = new Set<string>();
  {
    const early = new Set<string>();
    const earlySeen = new Set<string>();
    for (const id of notes.observed) shapesIn({ kind: "record", shapeId: id }, early, earlySeen);
    for (const root of observedRoots) shapesIn(root, early, earlySeen);
    const keepMerges = (): void => {
      for (let grew = true; grew;) {
        grew = false;
        for (const { wrapper, note } of mergeSites) {
          if (!note.noteable || keptMerges.has(wrapper)) continue;
          const target = wrapper.type;
          if (target.kind !== "record" || !early.has(target.shapeId)) continue;
          keptMerges.add(wrapper);
          notes.keptSourceShapes.add(target.shapeId);
          grew = true;
          for (const source of note.sources) shapesIn(source, early, earlySeen);
        }
      }
    };
    keepMerges();
    // A presence test (`"k" in r`, Object.hasOwn) observes a record's own
    // keys as an order surface does.
    for (const root of presenceRoots) shapesIn(root, early, earlySeen);
    // An observed copy shows the own keys of each record it spreads, so a
    // spread source is observed through it, transitively.
    for (let grew = true; grew;) {
      grew = false;
      for (const { literal, note } of widthSites) {
        if (literal.type.kind !== "record" || !early.has(literal.type.shapeId)) continue;
        for (const segment of note.segments) {
          if (segment.kind !== "spread") continue;
          const before = early.size;
          shapesIn(segment.value.type, early, earlySeen);
          if (early.size !== before) grew = true;
        }
      }
      // A copy narrowed from a record links to it (record-links.ts) and
      // shows the record's own keys, so the record is observed through it.
      for (const link of lowerer.recordLinks.values()) {
        if (!early.has(link.to)) continue;
        const before = early.size;
        shapesIn({ kind: "record", shapeId: link.from }, early, earlySeen);
        if (early.size !== before) grew = true;
      }
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const { wrapper, literal, note } of widthSites) {
        if (!note.drops || keptWidths.has(wrapper) || literal.type.kind !== "record") continue;
        if (!early.has(literal.type.shapeId) || !widthKeepable(lowerer, wrapper, note.segments))
          continue;
        keptWidths.add(wrapper);
        notes.keptSourceShapes.add(literal.type.shapeId);
        grew = true;
        for (const segment of note.segments)
          if (segment.kind === "spread") shapesIn(segment.value.type, early, earlySeen);
      }
    }
    // A same-shape copy (`{ ...r }`, `{ ...r, ...s }`) of a record that
    // kept undeclared keys copies them too. A copy keeps its source's own
    // keys, so a source can itself be such a copy; admit a non-dropping
    // site only when a spread source of it can actually hold a source (a
    // shape a checked conversion builds or an earlier kept copy's), so a
    // program — or a copy of a shape no conversion ever produces — stays
    // byte-identical.
    if (lowerer.recordSourcesPossible || keptWidths.size > 0) {
      for (let grew = true; grew;) {
        grew = false;
        for (const { wrapper, literal, note } of widthSites) {
          if (note.drops || keptWidths.has(wrapper) || literal.type.kind !== "record") continue;
          if (!early.has(literal.type.shapeId) || !widthKeepable(lowerer, wrapper, note.segments))
            continue;
          if (
            !note.segments.some(
              (segment) =>
                segment.kind === "spread" &&
                reachesKeptSource(lowerer, segment.value.type, convertedShapes),
            )
          )
            continue;
          keptWidths.add(wrapper);
          notes.keptSourceShapes.add(literal.type.shapeId);
          grew = true;
          for (const segment of note.segments)
            if (segment.kind === "spread") shapesIn(segment.value.type, early, earlySeen);
        }
      }
    }
    for (const { wrapper, literal, note } of widthSites) {
      if (!keptWidths.has(wrapper) || literal.type.kind !== "record") continue;
      const shapeId = literal.type.shapeId;
      notes.keptSourceShapes.add(shapeId);
      if (!note.drops) {
        // A same-shape copy keeps its own order (a spread of the literal's
        // own shape reads its source's index): its witness stays, and the
        // plan finds the source binding through the wrapper's prologue.
        keptLiteralStmts.set(literal, wrapper.stmts);
        continue;
      }
      // A kept copy that drops keys enumerates through its own kept source,
      // so like a checked conversion it contributes no order to its shape's
      // table, and the shape keeps today's table.
      const segments = notes.literalOf(literal);
      const literals = facts.get(shapeId)?.literals;
      const at = segments === undefined || literals === undefined ? -1 : literals.indexOf(segments);
      if (at >= 0) literals!.splice(at, 1);
      keptDropShapes.add(shapeId);
    }
    // Same-shape clones of a record that can keep keys copy them too, when
    // the program converts checked values or keeps a width spread and the
    // shape is observed. The source, not the clone, decides: a clone of a
    // shape no conversion produces finds no keys to keep.
    if (lowerer.recordSourcesPossible || keptWidths.size > 0) {
      for (const { node } of cloneSites) {
        if (node.kind !== "recordClone") continue;
        const cloneT = node.type;
        if (cloneT.kind !== "record" || !early.has(cloneT.shapeId)) continue;
        if (!recordMayKeepSource(lowerer, cloneT)) continue;
        if (!reachesKeptSource(lowerer, node.source.type, convertedShapes)) continue;
        keptClones.add(node);
        notes.keptSourceShapes.add(cloneT.shapeId);
      }
    }
    keepMerges();
  }
  // A program that keeps no width spread is byte-identical to main: the
  // reflective surfaces below (and the two helper finalizers in
  // lower-calls.ts, which consult keptSourceShapes) stay static there, as
  // they did before this pass.
  keepSourceProbes(lowerer, notes, probeSites, keptWidths.size > 0 || keptClones.size > 0);
  keepRecordClones(lowerer, cloneSites, keptClones);

  // ── scope ───────────────────────────────────────────────────────────
  // Only plain declared-field shapes with a table take part.
  const inScope = (shape: IrRecordShape | undefined): shape is IrRecordShape =>
    shape !== undefined &&
    !shape.tuple &&
    shape.indexValue === undefined &&
    shape.declaredOrder !== undefined &&
    !shapeHasAccessorSlots(shape);
  const tableOf = (shape: IrRecordShape): string[] =>
    shape.declaredOrder!.filter((k) => !k.startsWith("%") && !isArrayIndex(k));
  // A checked conversion builds values in their source's own order, which
  // the record-source table reproduces relative to the shape's table. A new
  // table would make every value parsed in today's order keep a source
  // view, so a shape only checked conversions build keeps today's table.
  // A shape the program also builds with object literals takes their order:
  // the literal's values have no other way to enumerate in it, and values
  // parsed from JSON those literals wrote (a message sent to a child or
  // another service of the program) arrive in it too. Parsed values in any
  // other order keep a source view, exactly as before.
  for (const f of facts.values()) if (f.runtime && f.literals.length === 0) f.pinned = true;

  // Nothing to choose: every witness agrees with today's table and no
  // optional key is written late.
  const interesting = [...facts].some(([id, f]) => {
    const shape = shapes.get(id);
    if (!inScope(shape)) return false;
    if (f.writes.some((w) => w.kind !== "delete") || f.copies.length > 0) return true;
    const table = tableOf(shape).join("\0");
    return f.literals.some((segments) => {
      const keys: string[] = [];
      for (const segment of segments) {
        if (segment.kind !== "key") return true;
        if (!isArrayIndex(segment.name)) keys.push(segment.name);
      }
      return keys.join("\0") !== table;
    });
  });
  if (!interesting) {
    keepDeclaredMerges(lowerer, notes, mergeSites, keptMerges, new Set());
    keepWidthSpreads(notes, widthSites, keptWidths, new Set());
    return;
  }

  // ── presence classes and late-write constraints ─────────────────────
  const maybeAbsent = (id: string, key: string): boolean => {
    const shape = shapes.get(id);
    const field = shape?.fields.find((x) => x.name === key);
    if (!field || !undefinedArmed(field.type)) return false;
    const f = facts.get(id);
    if (f === undefined) return true;
    return f.absent.has(key) || f.runtime || f.opaque || f.deleted.has(key);
  };
  // ── keys of a clone's source ────────────────────────────────────────
  const fnByName = new Map<string, IrFunction>();
  for (const fn of fns) if (!fnByName.has(fn.name)) fnByName.set(fn.name, fn);
  /** The binding an alias chain starts from. */
  const canonicalBinding = (binding: string): string | null => {
    let id = binding;
    const seen = new Set<string>();
    for (;;) {
      if (seen.has(id)) return null;
      seen.add(id);
      const alias = aliases.get(id);
      const init = inits.get(id);
      if (alias === undefined || init === undefined || init.count !== 1) return id;
      id = alias.target;
    }
  };
  /** Whether a binding is only ever the receiver of member reads and
   * writes: it cannot gain a key from another object or escape to code
   * this pass cannot see. */
  const containedBinding = (fn: IrFunction, id: string): boolean => {
    const refs = new Set<IrExpr>();
    const allowed = new Set<IrExpr>();
    let contained = true;
    const expr = (e: IrExpr): boolean => {
      if (!contained) return false;
      if (e.kind === "varRef" && e.localId === id) refs.add(e);
      if (e.kind === "closure" && (e.captures ?? []).includes(id)) {
        contained = false;
        return false;
      }
      const receiver = memberReceiver(e);
      if (receiver !== undefined && receiver.kind === "varRef" && receiver.localId === id)
        allowed.add(receiver);
      // A clone reads its source's keys; it never writes the source.
      if (e.kind === "recordClone" && e.source.kind === "varRef" && e.source.localId === id)
        allowed.add(e.source);
      // Reading the value for output or JSON does not change its keys.
      if (e.kind === "jsonStringify" && e.value.kind === "varRef" && e.value.localId === id)
        allowed.add(e.value);
      if (e.kind === "libCall" && e.fn.startsWith("insp."))
        for (const arg of e.args) if (arg.kind === "varRef" && arg.localId === id) allowed.add(arg);
      everyExprChild(e, expr, stmt);
      return contained;
    };
    const stmt = (s: IrStmt): boolean => {
      if (!contained) return false;
      // The binding's one initialization is not a second write to it.
      if (s.kind === "assign" && s.localId === id && inits.get(id)?.value !== s.value) {
        contained = false;
        return false;
      }
      const receiver = memberWriteReceiver(s);
      if (receiver !== undefined && receiver.kind === "varRef" && receiver.localId === id)
        allowed.add(receiver);
      everyStmtChild(s, expr, stmt);
      return contained;
    };
    for (const s of fn.body) stmt(s);
    if (!contained) return false;
    for (const ref of refs) if (!allowed.has(ref)) return false;
    return true;
  };
  /** The keys a value built from `value` can have, when the construction is
   * a literal (and spreads of literals) this pass can read whole. Null
   * otherwise. */
  const literalKeysOf = (value: IrExpr, seen: Set<string>): Set<string> | null => {
    if (value.kind === "seqExpr") return literalKeysOf(value.result, seen);
    if (value.kind === "upcast" || value.kind === "unionNarrow")
      return literalKeysOf(value.value, seen);
    if (value.kind === "recordClone") {
      if (value.source.kind !== "varRef") return null;
      const base = bindingKeys(value.source.localId, seen);
      if (base === null) return null;
      for (const o of value.overrides) base.add(o.name);
      return base;
    }
    if (value.kind !== "recordLit") return null;
    const segments = notes.literalOf(value);
    if (segments === undefined) return null;
    const out = new Set<string>();
    for (const segment of segments) {
      if (segment.kind === "opaque") return null;
      if (segment.kind !== "spread") {
        if (!segment.definite) return null;
        out.add(segment.name);
        continue;
      }
      if (segment.value === undefined) return null;
      const keys = bindingKeys(segment.value.localId, seen);
      if (keys === null) return null;
      for (const k of keys) out.add(k);
    }
    return out;
  };
  /** The keys a binding's value can have, when it is initialized once from
   * a literal and never escapes or aliases. Null otherwise. */
  const bindingKeys = (binding: string, seen: Set<string>): Set<string> | null => {
    const id = canonicalBinding(binding);
    if (id === null || seen.has(id)) return null;
    seen.add(id);
    const init = inits.get(id);
    if (init === undefined || init.count !== 1 || init.value === null) return null;
    // A module global is visible to every function: it must be contained in
    // all of them. A local id is unique within its function.
    const fn = fnByName.get(init.fn);
    const contained = id.startsWith("%g.")
      ? fns.every((each) => containedBinding(each, id))
      : fn !== undefined && containedBinding(fn, id);
    if (!contained) return null;
    return literalKeysOf(init.value, seen);
  };
  /** The keys a same-shape clone's source value has, or null when the
   * source is not a literal-constructed binding this pass can read. Any
   * write or delete through the binding, including a delete that removes a
   * key the literal wrote, makes the keys at the clone depend on the path,
   * so the clone gets no static order. */
  const cloneSourceKeys = (id: string, w: WriteSite): Set<string> | null => {
    if (w.kind !== "clone" || w.source === null || w.source === undefined) return null;
    if (w.sourceShapeId !== id) return null;
    for (const other of facts.get(id)?.writes ?? []) if (other.binding === w.source) return null;
    return bindingKeys(w.source, new Set());
  };
  /** Edges every value of the shape satisfies whatever its sources'
   * orders are, or "unknown" when late writes make the order depend on
   * the value. */
  const lateEdges = (id: string, keys: readonly string[]): [string, string][] | "unknown" => {
    const f = facts.get(id);
    if (f === undefined) return [];
    const edges: [string, string][] = [];
    const keySet = new Set(keys);
    const createdKeys = (k: string): boolean => f.present.has(k) || f.runtime || f.opaque;
    const required = keys.filter((k) => !maybeAbsent(id, k));
    const created = keys.filter((k) => maybeAbsent(id, k) && createdKeys(k));
    const lateOnly = new Set(keys.filter((k) => maybeAbsent(id, k) && !createdKeys(k)));
    // The constraint depends on the written key only, not on the site.
    // A clone override (`{ ...value, k: v }`) places `k` after the keys the
    // source value has when the source lacks `k`, and leaves it where the
    // source has it otherwise. When the source's keys are known, the
    // override's order is known too: it follows the source's keys, not
    // every key of the type.
    const moving = new Map<string, Set<string> | null>();
    /** The keys one clone appends, in the order its overrides run. */
    const cloneSequences = new Map<string, string[]>();
    for (const w of f.writes) {
      if (w.kind === "delete" || !keySet.has(w.field) || !maybeAbsent(id, w.field)) continue;
      if (w.kind !== "clone") {
        moving.set(w.field, null);
        continue;
      }
      const source = cloneSourceKeys(id, w);
      if (source === null) {
        moving.set(w.field, null);
        continue;
      }
      // The source has the key: the override keeps the position the source
      // gave it, which the literal and copy witnesses already describe.
      if (source.has(w.field)) continue;
      const key = `${w.fn}\0${w.pos}\0${w.source ?? ""}`;
      const sequence = cloneSequences.get(key) ?? [];
      if (!sequence.includes(w.field)) sequence.push(w.field);
      cloneSequences.set(key, sequence);
      const before = lateOnly.has(w.field)
        ? new Set([...required, ...created])
        : new Set([...source].filter((k) => keySet.has(k)));
      const previous = moving.get(w.field);
      if (previous === undefined) moving.set(w.field, before);
      else if (previous !== null) for (const k of before) previous.add(k);
    }
    // Override keys the source lacks are appended in the order the clone is
    // written, whatever order the type declares them in.
    for (const sequence of cloneSequences.values())
      for (let i = 0; i + 1 < sequence.length; i++) edges.push([sequence[i]!, sequence[i + 1]!]);
    for (const [field, before] of moving) {
      const list =
        before === null ? (lateOnly.has(field) ? [...required, ...created] : keys) : [...before];
      for (const k of list) if (k !== field) edges.push([k, field]);
    }
    const lateSites = f.writes.filter(
      (w) =>
        w.kind !== "delete" &&
        lateOnly.has(w.field) &&
        !(w.kind === "clone" && cloneSourceKeys(id, w) !== null),
    );
    const lateWritten = new Set(lateSites.filter((w) => w.kind !== "delete").map((w) => w.field));
    if (lateWritten.size < 2) return edges;
    // Two or more late-only keys: each value gains them in the order its
    // writes run, so every write must belong to one straight-line
    // sequence through one binding initialized once, in the same function
    // and loop body as its writes.
    const groups = new Map<string, WriteSite[]>();
    for (const w of lateSites) {
      if (w.kind === "clone" || w.binding === null) return "unknown";
      const init = inits.get(w.binding);
      if (
        init === undefined ||
        init.count !== 1 ||
        init.fn !== w.fn ||
        init.loop !== w.loop ||
        init.pos > w.pos
      )
        return "unknown";
      const group = groups.get(w.binding) ?? [];
      group.push(w);
      groups.set(w.binding, group);
    }
    if (groups.size > 1 && [...groups.keys()].some((b) => !inits.get(b)!.fresh)) return "unknown";
    for (const group of groups.values()) {
      const seen = new Set<string>();
      for (const w of group) {
        if (seen.has(w.field)) return "unknown";
        seen.add(w.field);
      }
      const writes = group.filter((w) => w.kind === "write").sort((a, b) => a.pos - b.pos);
      for (let i = 0; i + 1 < writes.length; i++)
        edges.push([writes[i]!.field, writes[i + 1]!.field]);
    }
    return edges;
  };

  // ── ordered spreads ─────────────────────────────────────────────────
  // A value a checked conversion builds keeps its source's key order in
  // its record source when that order is not the table's (record-
  // sources.ts), so every value of a shape enumerates in the table's order
  // or in the order its record source holds. A literal that starts with
  // `...value` creates the value's keys first, in the value's order. When
  // the value's shape is one checked conversions build, the literal
  // carries that order over: after it builds the record it gives the
  // record a source holding the value's order (record.sourceSpread), and
  // the keys the value lacks follow in the table's order, which every
  // literal sequence of the shape agrees with. Such a literal resolves as
  // if its source were in the source's table order, and its own shape
  // counts as built at run time too, since its values may now carry a
  // source. It qualifies when every value of the source has all of the
  // source's keys, both shapes can keep a source, and every later spread
  // whose values may carry a source only overwrites the source's keys
  // (its own order cannot move them).
  const orderedSpreads = new Set<readonly KeyOrderSegment[]>();
  const keepsSource = (shapeId: string): boolean =>
    recordMayKeepSource(lowerer, { kind: "record", shapeId });
  const userKeys = (shapeId: string): string[] =>
    (shapes.get(shapeId)?.fields ?? []).map((x) => x.name).filter((k) => !k.startsWith("%"));
  const ordersSpread = (segments: KeyOrderSegment[], sites: readonly LeadingSpread[]): boolean => {
    const first = segments[0];
    if (first?.kind !== "spread" || first.maybeAbsent || first.value === undefined) return false;
    const sourceId = first.shapeId;
    if (
      (facts.get(sourceId)?.runtime !== true && !viewTargets.has(sourceId)) ||
      sites.length !== literalSites.get(segments)
    )
      return false;
    const target = sites[0]!.literal.type;
    if (target.kind !== "record" || !keepsSource(sourceId) || !keepsSource(target.shapeId))
      return false;
    const localId = first.value.localId;
    const bound = ({ wrapper, literal }: LeadingSpread): boolean =>
      typeEquals(literal.type, target) &&
      wrapper.stmts.some(
        (st) =>
          st.kind === "varDecl" &&
          st.localId === localId &&
          st.init !== null &&
          st.init.type.kind === "record" &&
          st.init.type.shapeId === sourceId,
      );
    if (!sites.every(bound)) return false;
    const sourceKeys = new Set(userKeys(sourceId));
    if ([...sourceKeys].some((k) => maybeAbsent(sourceId, k))) return false;
    return segments
      .slice(1)
      .every(
        (s) =>
          s.kind === "key" ||
          (s.kind === "spread" &&
            (facts.get(s.shapeId)?.runtime !== true ||
              userKeys(s.shapeId).every((k) => sourceKeys.has(k)))),
      );
  };
  // ── witness sequences ───────────────────────────────────────────────
  /** The key sequences one literal can create, or null when a spread
   * source's order is unknown. A key sits at its first occurrence that
   * certainly defines it; each earlier occurrence that may define it is
   * another possible position. */
  const literalSequences = (
    segments: readonly KeyOrderSegment[],
    keySet: ReadonlySet<string>,
    resolved: (id: string) => Resolved,
    raw: (id: string) => Resolved,
  ): string[][] | null => {
    const occurrences: { key: string; definite: boolean }[] = [];
    const ordered = orderedSpreads.has(segments);
    for (const s of segments) {
      if (s.kind === "opaque") return null;
      if (s.kind === "key") {
        if (keySet.has(s.name)) occurrences.push({ key: s.name, definite: s.definite });
        continue;
      }
      // An ordered spread's values without a source enumerate in the
      // source's table; the others carry their order over.
      const source = ordered && s === segments[0] ? raw(s.shapeId) : resolved(s.shapeId);
      if (source === "unknown") return null;
      for (const k of source.order) {
        if (keySet.has(k))
          occurrences.push({ key: k, definite: !s.maybeAbsent && !maybeAbsent(s.shapeId, k) });
      }
    }
    // Per key, the occurrences that can create it: every one up to and
    // including the first definite occurrence. The first such position is
    // the base; each other one is an alternative.
    const positions = new Map<string, number[]>();
    const settled = new Set<string>();
    occurrences.forEach((o, i) => {
      if (settled.has(o.key)) return;
      const list = positions.get(o.key) ?? [];
      list.push(i);
      positions.set(o.key, list);
      if (o.definite) settled.add(o.key);
    });
    const base = new Map<string, number>();
    for (const [key, list] of positions) base.set(key, list[0]!);
    const sequenceWith = (at: Map<string, number>): string[] =>
      [...at].sort((a, b) => a[1] - b[1]).map(([k]) => k);
    const out = [sequenceWith(base)];
    for (const [key, list] of positions) {
      for (const alternative of list.slice(1)) {
        const moved = new Map(base);
        moved.set(key, alternative);
        out.push(sequenceWith(moved));
      }
    }
    return out;
  };

  /** Today's table with every witness edge applied, or "unknown".
   *
   * Kahn's algorithm takes the ready key the table holds first, which is
   * the order the tables have always used. Ranks are unique, so a scan for
   * the smallest ready rank settles each step exactly as reordering the
   * whole ready set did. */
  const merge = (table: readonly string[], edges: readonly [string, string][]): Resolved => {
    const rank = new Map(table.map((k, i) => [k, i]));
    const succ = new Map<string, Set<string>>(table.map((k) => [k, new Set<string>()]));
    const indeg = new Map<string, number>(table.map((k) => [k, 0]));
    for (const [a, b] of edges) {
      if (a === b || !rank.has(a) || !rank.has(b)) continue;
      const s = succ.get(a)!;
      if (s.has(b)) continue;
      s.add(b);
      indeg.set(b, indeg.get(b)! + 1);
    }
    const order: string[] = [];
    const ready = table.filter((k) => indeg.get(k) === 0);
    while (ready.length > 0) {
      let at = 0;
      let best = rank.get(ready[0]!)!;
      for (let i = 1; i < ready.length; i++) {
        const r = rank.get(ready[i]!)!;
        if (r < best) {
          best = r;
          at = i;
        }
      }
      const k = ready[at]!;
      ready[at] = ready[ready.length - 1]!;
      ready.pop();
      order.push(k);
      for (const next of succ.get(k)!) {
        indeg.set(next, indeg.get(next)! - 1);
        if (indeg.get(next) === 0) ready.push(next);
      }
    }
    return order.length === table.length ? { order } : "unknown";
  };

  const chain = (seq: readonly string[], out: [string, string][]): void => {
    for (let i = 0; i + 1 < seq.length; i++) out.push([seq[i]!, seq[i + 1]!]);
  };

  // ── resolution over inheritance edges ───────────────────────────────
  const result = new Map<string, Resolved>();
  /** Why a shape the program constructs did not resolve, and a construction
   * the order depends on. A shape that is out of scope or that the program
   * never constructs natively has no entry. */
  const untraced = new Map<string, { cause: KeyOrderUntracedCause; loc: SrcLoc | null }>();
  const unknownFor = (id: string, cause: KeyOrderUntracedCause, loc: SrcLoc | null): "unknown" => {
    untraced.set(id, { cause, loc });
    return "unknown";
  };
  /** A construction of the shape whose keys can arrive in more than one
   * order: a literal with a spread, else a write of a key that may be
   * absent, else the first construction. */
  const orderSite = (id: string, f: ShapeFacts): SrcLoc | null => {
    for (const segments of f.literals)
      if (segments.some((s) => s.kind !== "key")) return literalLocs.get(segments) ?? f.site;
    const write = f.writes.find((w) => w.kind !== "delete" && maybeAbsent(id, w.field));
    return write?.loc ?? f.site;
  };
  /** A shape's late-write edges: they read that shape's facts only, so they
   * stay valid until the facts change (a shape becomes built at run time,
   * below). */
  const late = new Map<string, [string, string][] | "unknown">();
  const dependencies = (id: string): string[] => {
    const f = facts.get(id);
    if (f === undefined) return [];
    const deps = new Set<string>();
    for (const segments of f.literals)
      for (const s of segments) if (s.kind === "spread") deps.add(s.shapeId);
    for (const c of f.copies) deps.add(c.source);
    return [...deps];
  };
  /** A literal that starts with a spread of a value of its own shape: it
   * creates its keys in the value's order, so the copy takes whatever
   * order the shape has and adds none of its own.
   *
   * `{ ...value }` alone has exactly the value's own keys, in the value's
   * order, whether or not the shape's optional keys are present: nothing
   * follows the spread to add a key the value lacks, so optional keys need
   * no special care. With later segments the copy is free of an edge too
   * when every key is present, because the later segments only overwrite
   * keys the spread already placed. With no checked conversion building
   * the shape, every value enumerates in the one table this pass chooses,
   * so the copy agrees with any choice. */
  const copiesItself = (
    id: string,
    f: ShapeFacts,
    table: readonly string[],
    segments: readonly KeyOrderSegment[],
  ): boolean => {
    const first = segments[0];
    if (first === undefined || first.kind !== "spread" || first.shapeId !== id) return false;
    if (first.maybeAbsent || ((f.runtime || viewTargets.has(id)) && !orderedSpreads.has(segments)))
      return false;
    if (segments.length === 1) return true;
    return segments.every((s) => s.kind !== "opaque") && table.every((k) => !maybeAbsent(id, k));
  };
  /** One shape's order given its sources' current orders. */
  const resolveOne = (
    id: string,
    current: (source: string) => Resolved,
    raw: (source: string) => Resolved,
  ): Resolved => {
    const shape = shapes.get(id);
    untraced.delete(id);
    if (!inScope(shape)) return "unknown";
    const table = tableOf(shape);
    const f = facts.get(id);
    // A shape the program never constructs natively gets its values from
    // somewhere this pass cannot see.
    if (f === undefined || !(f.literals.length > 0 || f.copies.length > 0 || f.pinned || f.runtime))
      return "unknown";
    // Clones copy their source's own key order, which a checked
    // conversion leaves unknown.
    if (f.runtime && f.clones) return unknownFor(id, "clone", f.site);
    const keySet = new Set(table);
    const edges: [string, string][] = [];
    if (f.pinned) chain(table, edges);
    for (const segments of f.literals) {
      if (copiesItself(id, f, table, segments)) continue;
      const sequences = literalSequences(segments, keySet, current, raw);
      if (sequences === null) return unknownFor(id, "spread", literalLocs.get(segments) ?? f.site);
      for (const seq of sequences) chain(seq, edges);
    }
    for (const c of f.copies) {
      const source = current(c.source);
      if (source === "unknown") return unknownFor(id, "copy", c.loc);
      chain(
        source.order.filter((k) => keySet.has(k) && c.keys.has(k)),
        edges,
      );
    }
    const cached = late.get(id);
    const lateFor = cached !== undefined ? cached : lateEdges(id, table);
    if (cached === undefined) late.set(id, lateFor);
    if (lateFor === "unknown") {
      const write = f.writes.find((w) => w.kind !== "delete" && maybeAbsent(id, w.field));
      return unknownFor(id, "writes", write?.loc ?? f.site);
    }
    for (const edge of lateFor) edges.push(edge);
    const merged = merge(table, edges);
    return merged === "unknown" ? unknownFor(id, "orders", orderSite(id, f)) : merged;
  };
  /** A source's order as its copies see it: values of a shape built by a
   * checked conversion keep their source's own order. */
  const asSource = (id: string, resolved: Resolved): Resolved =>
    facts.get(id)?.runtime === true || viewTargets.has(id) ? "unknown" : resolved;

  // Tarjan's SCCs over "depends on" edges: sources finish first.
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  let counter = 0;
  const sccs: string[][] = [];
  const strong = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of dependencies(v)) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      sccs.push(scc);
    }
  };
  for (const id of facts.keys()) if (!index.has(id)) strong(id);
  const external = (id: string): Resolved => {
    const known = result.get(id);
    return known === undefined ? "unknown" : asSource(id, known);
  };
  const resolveAll = (): void => {
    result.clear();
    for (const scc of sccs) {
      const members = new Set(scc);
      const guess = new Map<string, Resolved>();
      for (const id of scc) {
        const shape = shapes.get(id);
        guess.set(id, inScope(shape) ? { order: tableOf(shape) } : "unknown");
      }
      const lookup = (id: string): Resolved =>
        members.has(id) ? asSource(id, guess.get(id)!) : external(id);
      const rawLookup = (id: string): Resolved =>
        members.has(id) ? guess.get(id)! : (result.get(id) ?? "unknown");
      let stable = false;
      for (let round = 0; round < scc.length + 3 && !stable; round++) {
        stable = true;
        for (const id of scc) {
          const next = resolveOne(id, lookup, rawLookup);
          const prev = guess.get(id)!;
          const same =
            next === "unknown"
              ? prev === "unknown"
              : prev !== "unknown" && prev.order.join("\0") === next.order.join("\0");
          if (!same) {
            stable = false;
            guess.set(id, next);
          }
        }
      }
      for (const id of scc) {
        if (!stable && inScope(shapes.get(id)) && !untraced.has(id)) {
          const f = facts.get(id);
          if (f !== undefined) untraced.set(id, { cause: "orders", loc: orderSite(id, f) });
        }
        result.set(id, stable ? guess.get(id)! : "unknown");
      }
    }
  };
  // Ordered spreads join once their source resolves; each one can let its
  // own shape resolve, which a later spread of it needs.
  resolveAll();
  for (let grew = true; grew;) {
    grew = false;
    for (const [segments, sites] of leadingSpreads) {
      const first = segments[0];
      if (first?.kind !== "spread" || orderedSpreads.has(segments)) continue;
      // A self copy resolves with its own shape.
      const target = sites[0]!.literal.type;
      const source = result.get(first.shapeId) ?? "unknown";
      const self = target.kind === "record" && target.shapeId === first.shapeId;
      if ((source === "unknown" && !self) || !ordersSpread(segments, sites)) continue;
      orderedSpreads.add(segments);
      if (target.kind === "record") {
        factsOf(target.shapeId).runtime = true;
        // Its presence answers and late-write edges just changed.
        late.delete(target.shapeId);
      }
      grew = true;
    }
    if (grew) resolveAll();
  }

  // ── observation ─────────────────────────────────────────────────────
  const observed = new Set<string>();
  const observedSeen = new Set<string>();
  for (const id of notes.observed)
    shapesIn({ kind: "record", shapeId: id }, observed, observedSeen);
  for (const root of observedRoots) shapesIn(root, observed, observedSeen);
  // A kept declared merge reads each source's own keys at run time, an
  // order surface over the source.
  for (const { wrapper, note } of mergeSites) {
    if (!keptMerges.has(wrapper)) continue;
    for (const source of note.sources) shapesIn(source, observed, observedSeen);
  }
  // A kept width spread snapshots its sources' own keys, an order surface
  // over each source.
  for (const { wrapper, note } of widthSites) {
    if (!keptWidths.has(wrapper)) continue;
    for (const segment of note.segments)
      if (segment.kind === "spread") shapesIn(segment.value.type, observed, observedSeen);
  }
  // An ordered spread's copies of values without a source take the source's
  // order from its table, which must then hold the resolved order.
  const orderedTarget = (sites: readonly LeadingSpread[]): string | null => {
    const target = sites[0]!.literal.type;
    return target.kind === "record" && (result.get(target.shapeId) ?? "unknown") !== "unknown"
      ? target.shapeId
      : null;
  };
  for (const [segments, sites] of leadingSpreads) {
    const first = segments[0];
    if (orderedSpreads.has(segments) && first?.kind === "spread" && orderedTarget(sites) !== null)
      observed.add(first.shapeId);
  }

  // ── apply ───────────────────────────────────────────────────────────
  for (const [id, resolved] of result) {
    if (resolved === "unknown" || !observed.has(id)) continue;
    const shape = shapes.get(id);
    if (!inScope(shape)) continue;
    const table = tableOf(shape);
    if (resolved.order.join("\0") === table.join("\0")) continue;
    shape.declaredOrder = [...shape.declaredOrder!.filter(isArrayIndex), ...resolved.order];
    notes.changed.add(id);
  }

  // Ordered spreads carry their source's order over (see above).
  let orderedResults = 0;
  const rewritten = new Set<IrExpr>();
  keepDeclaredMerges(lowerer, notes, mergeSites, keptMerges, rewritten);
  keepWidthSpreads(notes, widthSites, keptWidths, rewritten);
  for (const [segments, sites] of leadingSpreads) {
    const first = segments[0];
    if (!orderedSpreads.has(segments) || first?.kind !== "spread" || first.value === undefined)
      continue;
    // A shape that did not resolve keeps today's table for every value.
    if (orderedTarget(sites) === null) continue;
    for (const { wrapper, literal, fn } of sites) {
      if (rewritten.has(wrapper)) continue;
      rewritten.add(wrapper);
      const loc = literal.loc;
      const localId = `%orderedSpread.${orderedResults++}`;
      fn.locals.push({ id: localId, name: "%orderedSpread", type: literal.type, mutable: false });
      const built: IrExpr = { kind: "varRef", localId, type: literal.type, loc };
      const source: IrExpr = {
        kind: "varRef",
        localId: first.value.localId,
        type: { kind: "record", shapeId: first.shapeId },
        loc,
      };
      wrapper.stmts.push(
        { kind: "varDecl", localId, init: literal, loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "record.sourceSpread",
            args: [built, source],
            type: VOID,
            loc,
          },
          loc,
        },
      );
      wrapper.result = { kind: "varRef", localId, type: literal.type, loc };
    }
  }
  // A spread of a value a kept declared merge built carries that value's
  // own order over even when the shape has no one resolved order: the
  // source's view is recorded at run time (record.sourceSpread reads it,
  // and does nothing when the value holds none). Only a literal that is
  // nothing but the spread qualifies: a trailing explicit key would land in
  // the table's order after it.
  for (const [segments, sites] of leadingSpreads) {
    const first = segments[0];
    if (segments.length !== 1 || first?.kind !== "spread" || first.value === undefined) continue;
    if (!notes.keptSourceShapes.has(first.shapeId)) continue;
    for (const { wrapper, literal, fn } of sites) {
      if (rewritten.has(wrapper)) continue;
      rewritten.add(wrapper);
      const loc = literal.loc;
      const localId = `%orderedSpread.${orderedResults++}`;
      fn.locals.push({ id: localId, name: "%orderedSpread", type: literal.type, mutable: false });
      const built: IrExpr = { kind: "varRef", localId, type: literal.type, loc };
      const source: IrExpr = {
        kind: "varRef",
        localId: first.value.localId,
        type: { kind: "record", shapeId: first.shapeId },
        loc,
      };
      wrapper.stmts.push(
        { kind: "varDecl", localId, init: literal, loc },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "record.sourceSpread",
            args: [built, source],
            type: VOID,
            loc,
          },
          loc,
        },
      );
      wrapper.result = { kind: "varRef", localId, type: literal.type, loc };
    }
  }

  // ── per-instance orders ─────────────────────────────────────────────
  // A shape whose literals write its keys in more than one order has no
  // one table. Each value then records which of the orders it was written
  // in (KEY_ORDER_FIELD), when every construction's order is known
  // statically or copied from a value that records its own:
  //  - a literal of explicit keys writes its order;
  //  - a copy from a shape with one resolved order writes that order;
  //  - a copy from a value of a shape with orders writes the source's
  //    order, filtered to the copy's keys (rest bindings, width copies);
  //  - clones copy the field, and every other construction (synthesized
  //    literals, checked conversions, runtime producers) leaves 0, today's
  //    table, as before.
  // A write of an optional key a value lacks moves the key to the end of
  // the value's order, as in Node: the orders include every order such
  // writes reach, and each write site updates the index after it evaluates
  // the value and before it writes the key.
  const MAX_ORDERS = 16;
  const unresolved = (id: string): boolean => result.get(id) === "unknown";
  /** `order` over every key of `table`: keys the order lacks follow it. */
  const complete = (order: readonly string[], table: readonly string[]): string[] => {
    const keys = new Set(table);
    const out = order.filter((k) => keys.has(k));
    const seen = new Set(out);
    return [...out, ...table.filter((k) => !seen.has(k))];
  };
  const literalOrder = (segments: readonly KeyOrderSegment[]): string[] | null => {
    const out: string[] = [];
    for (const segment of segments) {
      // A conditional spread's key keeps the position it is created at when
      // the branch runs (an absent key is skipped by every surface), so the
      // literal's order is known either way.
      if (segment.kind !== "key") return null;
      if (!isArrayIndex(segment.name)) out.push(segment.name);
    }
    return out;
  };
  /** `{ ...value }` of a value of the literal's own shape: a copy of the
   * value's order. */
  const selfSpread = (segments: readonly KeyOrderSegment[], id: string): boolean =>
    segments.length === 1 &&
    segments[0]!.kind === "spread" &&
    segments[0]!.shapeId === id &&
    !segments[0]!.maybeAbsent;
  const sameOrder = (a: readonly string[], b: readonly string[]): boolean =>
    a.join("\0") === b.join("\0");
  const indexOfOrder = (orders: readonly string[][], order: readonly string[]): number =>
    orders.findIndex((o) => sameOrder(o, order));
  /** The keys writes can add to a value of the shape, or null when a
   * clone override can (the clone's order is its source's). */
  const movingKeys = (id: string, f: ShapeFacts, table: readonly string[]): string[] | null => {
    const keys = new Set(table);
    const moving = new Set<string>();
    for (const w of f.writes) {
      if (w.kind === "delete" || !keys.has(w.field) || !maybeAbsent(id, w.field)) continue;
      if (w.kind === "clone") return null;
      moving.add(w.field);
    }
    return [...moving];
  };
  /** `values[i]` for the order index `current` holds, as a chain of
   * tests. */
  const indexChain = (current: IrExpr, values: readonly number[], loc: SrcLoc): IrExpr => {
    let out: IrExpr = { kind: "numLit", value: values[values.length - 1]!, type: F64, loc };
    for (let i = values.length - 2; i >= 0; i--) {
      if (out.kind === "numLit" && out.value === values[i]) continue;
      out = {
        kind: "ternary",
        cond: {
          kind: "bin",
          op: "===",
          left: current,
          right: { kind: "numLit", value: i, type: F64, loc },
          type: BOOL,
          loc,
        },
        then: { kind: "numLit", value: values[i]!, type: F64, loc },
        else_: out,
        type: F64,
        loc,
      };
    }
    return out;
  };
  const moves = new Map<string, Map<string, number[]>>();
  /** Adds to `orders` every order writes of `moving` keys reach from them
   * and records each key's transitions; false past MAX_ORDERS. */
  const closeUnderMoves = (id: string, orders: string[][], moving: readonly string[]): boolean => {
    const transitions = new Map<string, number[]>(moving.map((k) => [k, []]));
    for (let i = 0; i < orders.length; i++) {
      for (const key of moving) {
        const moved = [...orders[i]!.filter((k) => k !== key), key];
        let index = indexOfOrder(orders, moved);
        if (index < 0) {
          if (orders.length === MAX_ORDERS) return false;
          index = orders.push(moved) - 1;
        }
        transitions.get(key)![i] = index;
      }
    }
    if (moving.length > 0) moves.set(id, transitions);
    return true;
  };
  // Observed shapes, and the shapes their values copy their orders from.
  /** Object.assign's record helpers (lower-calls.ts recordAssignHelper),
   * with the shapes of their target and source. */
  const assignHelpers: { fn: IrFunction; target: string; source: string }[] = [];
  for (const fn of fns) {
    if (!fn.name.startsWith("%obj.assign") || fn.params.length !== 2) continue;
    const to = fn.params[0]!;
    const from = fn.params[1]!;
    if (to.localId !== "t.0" || from.localId !== "s.0") continue;
    if (to.type.kind !== "record" || from.type.kind !== "record") continue;
    assignHelpers.push({ fn, target: to.type.shapeId, source: from.type.shapeId });
  }
  const wanted = new Set(observed);
  const pending = [...observed];
  while (pending.length > 0) {
    const wantedId = pending.pop()!;
    const f = facts.get(wantedId);
    if (f === undefined) continue;
    const sources = [
      ...f.copies.map((c) => c.source),
      ...f.literals.flatMap((segments) =>
        segments.flatMap((s) => (s.kind === "spread" ? [s.shapeId] : [])),
      ),
      // Object.assign adds its source's keys to the target in the source's
      // order.
      ...assignHelpers.flatMap((helper) => (helper.target === wantedId ? [helper.source] : [])),
    ];
    for (const source of sources) {
      if (wanted.has(source)) continue;
      wanted.add(source);
      pending.push(source);
    }
  }
  const orderable = (
    id: string,
    f: ShapeFacts,
  ): { shape: IrRecordShape; moving: string[] } | null => {
    const shape = shapes.get(id);
    if (!wanted.has(id) || !inScope(shape)) return null;
    const moving = movingKeys(id, f, tableOf(shape));
    if (moving === null) return null;
    // A resolved one-table order still needs per-instance orders when a
    // declared optional key can move: a delete and re-add, or a late write
    // of an absent key, puts that key last in the value's own order.
    if (!unresolved(id) && moving.length === 0) return null;
    return { shape, moving };
  };
  const variants = new Map<string, string[][]>();
  for (const [id, f] of facts) {
    const candidate = orderable(id, f);
    // A runtime producer builds the shape's values in its fixed layout,
    // which has no KEY_ORDER_FIELD.
    if (candidate === null || f.opaque) continue;
    // A shape no literal builds has no construction order of its own to
    // witness; its values copy their orders from other shapes, which the
    // copy already follows. It needs per-instance orders only when a write
    // can move a declared optional key (a delete and re-add, a late write
    // of a key the value may lack): #4549. Without one, processing it can
    // only widen a shape whose values all follow one order into per-instance
    // orders, and an enumeration over it then refuses (9211's declared
    // union element).
    if (f.literals.length === 0 && candidate.moving.length === 0) continue;
    const table = tableOf(candidate.shape);
    const orders: string[][] = [table];
    let ok = true;
    const add = (order: readonly string[]): void => {
      const full = complete(order, table);
      if (indexOfOrder(orders, full) < 0) orders.push(full);
    };
    for (const segments of f.literals) {
      if (selfSpread(segments, id)) continue;
      const order = literalOrder(segments);
      if (order === null) ok = false;
      else add(order);
    }
    for (const c of f.copies) {
      if (c.source === id) continue;
      const source = result.get(c.source);
      if (source === undefined || source === "unknown") ok = false;
      else add(source.order.filter((k) => c.keys.has(k)));
    }
    if (!ok || orders.length > MAX_ORDERS || !closeUnderMoves(id, orders, candidate.moving))
      continue;
    if (orders.length > 1) variants.set(id, orders);
    else moves.delete(id);
  }
  // Shapes built only from values of one shape with orders, all in one
  // way: copies (rest bindings, width copies), or literals spreading the
  // value between the same explicit keys. Order i is the source's order i
  // over the shape's keys, after the keys before the spread and before
  // the keys after it. A key after the spread that the source value may
  // lack goes where the source has it, or after the source's keys when it
  // has not: such a literal's orders are one per source order and set of
  // those keys the source has, and `select.index[present][i]` is the order
  // for source order i with the keys of bit set `present`.
  type Template = {
    source: string;
    prefix: string[];
    suffix: string[];
    select?: { keys: string[]; index: number[][] };
  };
  const templateOf = (segments: readonly KeyOrderSegment[], id: string): Template | null => {
    const prefix: string[] = [];
    const suffix: string[] = [];
    let source: string | null = null;
    for (const segment of segments) {
      if (segment.kind === "opaque") return null;
      if (segment.kind === "spread") {
        if (source !== null || segment.maybeAbsent || segment.shapeId === id) return null;
        source = segment.shapeId;
        continue;
      }
      if (!segment.definite) return null;
      (source === null ? prefix : suffix).push(segment.name);
    }
    return source === null ? null : { source, prefix, suffix };
  };
  const templateKey = (t: Template): string => JSON.stringify([t.source, t.prefix, t.suffix]);
  const copyTemplate = (source: string): Template => ({ source, prefix: [], suffix: [] });
  const mirrors = new Map<string, Template>();
  /** Shapes whose source's orders all agree over their keys: one table. */
  const agreed = new Set<string>();
  /** SC6014 for each observed shape that kept one table for every value
   * although its values create their keys in an order nothing above could
   * follow: no resolved order, and no per-instance orders (`ordered`).
   * A warning only: it changes nothing the program is compiled to. */
  const reportUntraced = (
    ordered: ReadonlySet<string>,
    orderedAssigns: ReadonlySet<string>,
  ): void => {
    const warned = new Set<string>();
    for (const [id, why] of untraced) {
      if (result.get(id) !== "unknown" || !observed.has(id)) continue;
      if (ordered.has(id) || agreed.has(id) || why.loc === null) continue;
      const shape = shapes.get(id);
      // Fewer than two keys have one order.
      if (!inScope(shape) || tableOf(shape).length < 2) continue;
      warned.add(id);
      notes.warnings.push(keyOrderUntracedDiag(tableOf(shape).join(", "), why.cause, why.loc));
    }
    // Object.assign's helper copies its source's fields in the order the
    // source's type stores them, unless it was put in its source's order
    // (`orderedAssigns`). The properties it adds to a target that lacks them
    // then arrive in that order, whatever order the source object created
    // them in: with two or more such properties the target's order can
    // differ from Node's, also where the target records its own order.
    for (const [id, f] of facts) {
      if (warned.has(id) || !observed.has(id)) continue;
      const shape = shapes.get(id);
      if (!inScope(shape)) continue;
      const added = new Map<string, Set<string>>();
      for (const w of f.writes) {
        if (w.kind !== "write" || !w.fn.startsWith("%obj.assign") || !maybeAbsent(id, w.field))
          continue;
        // A helper that copies in its source's order adds the keys as Node
        // does.
        if (orderedAssigns.has(w.fn)) continue;
        const keys = added.get(w.fn) ?? new Set<string>();
        keys.add(w.field);
        added.set(w.fn, keys);
        if (keys.size !== 2) continue;
        warned.add(id);
        notes.warnings.push(keyOrderUntracedDiag(tableOf(shape).join(", "), "assign", w.loc));
        break;
      }
    }
  };
  for (const [id, f] of facts) {
    if (variants.has(id) || f.pinned || f.runtime || f.opaque) continue;
    const candidate = orderable(id, f);
    if (candidate === null || f.literals.length + f.copies.length === 0) continue;
    const templates: (Template | null)[] = f.literals.map((segments) => templateOf(segments, id));
    for (const c of f.copies) templates.push(copyTemplate(c.source));
    const first = templates[0];
    if (
      first === null ||
      first === undefined ||
      templates.some((t) => t === null || templateKey(t) !== templateKey(first))
    )
      continue;
    const orders = variants.get(first.source);
    if (orders === undefined || mirrors.has(first.source)) continue;
    const table = tableOf(candidate.shape);
    const tested = first.suffix.filter((k) => maybeAbsent(first.source, k));
    if (tested.length > 4) continue;
    const mirrorOf = (o: readonly string[], lacks: ReadonlySet<string>): string[] => {
      const order = [...first.prefix];
      for (const k of o) if (!lacks.has(k) && !order.includes(k)) order.push(k);
      for (const k of first.suffix) if (!order.includes(k)) order.push(k);
      return complete(order, table);
    };
    let mirrored: string[][];
    let template: Template = first;
    if (tested.length === 0) mirrored = orders.map((o) => mirrorOf(o, new Set()));
    else {
      mirrored = [];
      const index: number[][] = [];
      for (let present = 0; present < 1 << tested.length; present++) {
        const lacks = new Set(tested.filter((_, j) => (present & (1 << j)) === 0));
        const row: number[] = [];
        for (const o of orders) {
          const order = mirrorOf(o, lacks);
          let i = indexOfOrder(mirrored, order);
          if (i < 0) i = mirrored.push(order) - 1;
          row.push(i);
        }
        index.push(row);
      }
      if (mirrored.length > MAX_ORDERS) continue;
      template = {
        source: first.source,
        prefix: first.prefix,
        suffix: first.suffix,
        select: { keys: tested, index },
      };
    }
    if (!closeUnderMoves(id, mirrored, candidate.moving)) continue;
    if (mirrored.every((o) => sameOrder(o, mirrored[0]!))) {
      // Every order of the source agrees over these keys: one table.
      moves.delete(id);
      const shape = candidate.shape;
      const only: string[] = mirrored[0] ?? table;
      if (!sameOrder(only, table))
        shape.declaredOrder = [...shape.declaredOrder!.filter(isArrayIndex), ...only];
      agreed.add(id);
      continue;
    }
    variants.set(id, mirrored);
    mirrors.set(id, template);
  }
  if (variants.size === 0) {
    reportUntraced(new Set(), new Set());
    return;
  }

  // Every construction of those shapes, to give each its order index. A
  // copy reads its source's index, so its source must be a plain binding.
  const sites = new Map<string, (IrExpr & { kind: "recordLit" })[]>();
  /** The statements a spread literal's sequence evaluates first: the
   * spread value's binding, then its fields. */
  const prologues = new Map<IrExpr, readonly IrStmt[]>();
  const siteOf = (e: IrExpr): boolean => {
    if (e.kind === "seqExpr" && e.result.kind === "recordLit") prologues.set(e.result, e.stmts);
    // A kept width spread's literal now initializes its own declaration, but
    // it still evaluates the spread's source binding in the wrapper's
    // prologue (keepWidthSpreads).
    const host = keptLiteralStmts.get(e);
    if (host !== undefined && e.kind === "recordLit") prologues.set(e, host);
    if (e.kind === "recordLit" && e.type.kind === "record" && variants.has(e.type.shapeId)) {
      const list = sites.get(e.type.shapeId) ?? [];
      list.push(e);
      sites.set(e.type.shapeId, list);
    }
    return everyExprChild(e, siteOf, siteStmt);
  };
  const siteStmt = (st: IrStmt): boolean => everyStmtChild(st, siteOf, siteStmt);
  /** The function each literal with a prologue is built in. */
  const owners = new Map<IrExpr, IrFunction>();
  for (const fn of fns) {
    const before = new Set(prologues.keys());
    for (const st of fn.body) siteStmt(st);
    for (const lit of prologues.keys()) if (!before.has(lit)) owners.set(lit, fn);
  }
  /** Where a literal evaluated its spread of `source`: the declaration the
   * spread segment names, in the literal's own prologue. */
  const spreadBinding = (
    lit: IrExpr & { kind: "recordLit" },
    source: string,
  ): { stmts: IrStmt[]; at: number; value: IrExpr } | null => {
    const stmts = prologues.get(lit) as IrStmt[] | undefined;
    if (stmts === undefined) return null;
    for (const segment of notes.literalOf(lit) ?? []) {
      if (segment.kind !== "spread" || segment.shapeId !== source || !segment.value) continue;
      const localId = segment.value.localId;
      const at = stmts.findIndex((st) => st.kind === "varDecl" && st.localId === localId);
      const decl = stmts[at];
      if (decl?.kind !== "varDecl" || decl.init === null) return null;
      return { stmts, at, value: { kind: "varRef", localId, type: decl.init.type, loc: lit.loc } };
    }
    return null;
  };
  /** The binding a copy or spread reads its fields from. A literal's spread
   * names it; every field of a copy reads it. */
  const copySource = (lit: IrExpr & { kind: "recordLit" }, source: string): IrExpr | null => {
    if (notes.literalOf(lit) !== undefined) return spreadBinding(lit, source)?.value ?? null;
    for (const field of lit.fields) {
      const value = field.value;
      if (value.kind === "recordGet" && value.shapeId === source && value.obj.kind === "varRef")
        return value.obj;
    }
    for (const st of prologues.get(lit) ?? []) {
      if (st.kind !== "varDecl" || st.init === null) continue;
      const t = st.init.type;
      if (t.kind === "record" && t.shapeId === source)
        return { kind: "varRef", localId: st.localId, type: t, loc: lit.loc };
    }
    return null;
  };
  const orderIndex = (id: string, lit: IrExpr & { kind: "recordLit" }): IrExpr | number | null => {
    const orders = variants.get(id)!;
    const segments = notes.literalOf(lit);
    if (segments !== undefined && selfSpread(segments, id)) {
      const obj = copySource(lit, id);
      if (obj === null) return null;
      return {
        kind: "recordGet",
        obj,
        shapeId: id,
        field: KEY_ORDER_FIELD,
        type: F64,
        loc: lit.loc,
      };
    }
    const mirror = mirrors.get(id);
    if (segments !== undefined && mirror !== undefined) {
      const obj = copySource(lit, mirror.source);
      if (obj === null) return null;
      const sourceIndex: IrExpr = {
        kind: "recordGet",
        obj,
        shapeId: mirror.source,
        field: KEY_ORDER_FIELD,
        type: F64,
        loc: lit.loc,
      };
      const select = mirror.select;
      if (select === undefined) return sourceIndex;
      // Tests the source for each key in turn, then picks by its index.
      const pick = (j: number, present: number): IrExpr => {
        if (j === select.keys.length)
          return indexChain(sourceIndex, select.index[present]!, lit.loc);
        return {
          kind: "ternary",
          cond: lowerer.recordFieldPresent(obj, mirror.source, select.keys[j]!, lit.loc),
          then: pick(j + 1, present | (1 << j)),
          else_: pick(j + 1, present),
          type: F64,
          loc: lit.loc,
        };
      };
      return pick(0, 0);
    }
    if (segments !== undefined) {
      const order = literalOrder(segments);
      return order === null ? null : indexOfOrder(orders, complete(order, orders[0]!));
    }
    const source = notes.copyOf(lit);
    if (source === undefined) return 0;
    if (variants.has(source) && (source === id || mirrors.get(id)?.source === source)) {
      const obj = copySource(lit, source);
      if (obj === null) return null;
      return {
        kind: "recordGet",
        obj,
        shapeId: source,
        field: KEY_ORDER_FIELD,
        type: F64,
        loc: lit.loc,
      };
    }
    const resolved = result.get(source);
    if (resolved === undefined || resolved === "unknown") return null;
    const keys = new Set(
      lit.fields.filter((x) => x.value.kind !== "fieldAbsent").map((x) => x.name),
    );
    return indexOfOrder(
      orders,
      complete(
        resolved.order.filter((k) => keys.has(k)),
        orders[0]!,
      ),
    );
  };
  const plan = new Map<IrExpr & { kind: "recordLit" }, IrExpr | number>();
  const dropped = new Set<string>(keptDropShapes);
  for (const [id, list] of sites) {
    for (const lit of list) {
      const index = orderIndex(id, lit);
      if (index === null || (typeof index === "number" && index < 0)) dropped.add(id);
      else plan.set(lit, index);
    }
  }
  // A shape whose copies cannot read their source keeps today's table, and
  // so do the shapes that mirror it.
  for (const [id, mirror] of mirrors) if (dropped.has(mirror.source)) dropped.add(id);

  // ── Object.assign in its source's order ─────────────────────────────
  // Object.assign copies its source's own properties in the source's key
  // order, so the keys it adds to its target arrive in that order. The
  // helper was built before any order was chosen, in the order the source's
  // type stores its fields. Where it adds two or more keys to a target that
  // records its own order, its copies are put in the source's order: the
  // one the source resolved to, or each of the source's orders under a test
  // of the value's index. Integer-like keys keep their place ahead of the
  // others, where every object lists them. A helper whose source has no
  // known order stays as it is, and so does its report.
  const orderedAssigns = new Set<string>();
  for (const { fn, target, source } of assignHelpers) {
    if (!variants.has(target) || dropped.has(target)) continue;
    const sourceShape = shapes.get(source);
    const moving = moves.get(target);
    const last = fn.body[fn.body.length - 1];
    if (!inScope(sourceShape) || moving === undefined || last?.kind !== "return") continue;
    const copies = fn.body.slice(0, -1);
    const fieldOf = (st: IrStmt): string | null => {
      const set = st.kind === "if" && st.else_ === null && st.then.length === 1 ? st.then[0]! : st;
      return set.kind === "recordSet" && set.shapeId === target ? set.field : null;
    };
    if (copies.some((st) => fieldOf(st) === null)) continue;
    if (copies.filter((st) => moving.has(fieldOf(st)!)).length < 2) continue;
    // A value a checked conversion or a runtime producer built lists its
    // keys in its own order, which no table here holds.
    const sourceFacts = facts.get(source);
    if (sourceFacts === undefined || sourceFacts.runtime || sourceFacts.opaque) continue;
    let orders: readonly (readonly string[])[];
    if (variants.has(source) && !dropped.has(source)) orders = variants.get(source)!;
    else {
      const resolved = result.get(source);
      if (resolved !== undefined && resolved !== "unknown") orders = [resolved.order];
      else if (agreed.has(source)) orders = [tableOf(sourceShape)];
      else continue;
    }
    const inOrder = (order: readonly string[], list: readonly IrStmt[]): IrStmt[] => {
      const rank = (st: IrStmt): number => {
        const at = order.indexOf(fieldOf(st)!);
        return at < 0 ? order.length : at;
      };
      return [...list].sort((a, b) => rank(a) - rank(b));
    };
    /** One copy statement again, for another order's walk. */
    const again = (st: IrStmt): IrStmt | null => {
      const set = st.kind === "if" ? st.then[0]! : st;
      if (set.kind !== "recordSet" || set.value.kind !== "recordGet") return null;
      const write: IrStmt = { ...set, value: { ...set.value } };
      if (st.kind !== "if") return write;
      return st.cond.kind === "recordHas" ? { ...st, cond: { ...st.cond }, then: [write] } : null;
    };
    const indexed = copies.filter((st) => isArrayIndex(fieldOf(st)!));
    const named = copies.filter((st) => !isArrayIndex(fieldOf(st)!));
    if (orders.length === 1) fn.body = [...indexed, ...inOrder(orders[0]!, named), last];
    else {
      const walks: IrStmt[][] = [inOrder(orders[0]!, named)];
      for (let i = 1; i < orders.length; i++) {
        const walk: IrStmt[] = [];
        for (const st of inOrder(orders[i]!, named)) {
          const copy = again(st);
          if (copy !== null) walk.push(copy);
        }
        walks.push(walk);
      }
      if (walks.some((walk) => walk.length !== named.length)) continue;
      const from: IrExpr = {
        kind: "varRef",
        localId: "s.0",
        type: { kind: "record", shapeId: source },
        loc: fn.loc,
      };
      fn.body = [...indexed, ...perKeyOrder(sourceShape, from, walks, fn.loc), last];
    }
    orderedAssigns.add(fn.name);
  }
  // Write sites of keys that move: each reads and updates the value's
  // index before the write.
  const writeSites: { st: IrStmt & { kind: "recordSet" }; fn: IrFunction }[] = [];
  let writeFn: IrFunction | null = null;
  const writeExpr = (e: IrExpr): boolean => everyExprChild(e, writeExpr, writeOf);
  const writeOf = (st: IrStmt): boolean => {
    if (
      st.kind === "recordSet" &&
      st.value.kind !== "fieldAbsent" &&
      moves.get(st.shapeId)?.has(st.field)
    )
      writeSites.push({ st, fn: writeFn! });
    return everyStmtChild(st, writeExpr, writeOf);
  };
  for (const fn of fns) {
    writeFn = fn;
    for (const st of fn.body) writeOf(st);
  }
  let temporaries = 0;
  for (const [lit, index] of plan) {
    const id = (lit.type as IrType & { kind: "record" }).shapeId;
    if (dropped.has(id)) continue;
    let value: IrExpr =
      typeof index === "number" ? { kind: "numLit", value: index, type: F64, loc: lit.loc } : index;
    // A spread's order is the source's order at the spread: a later
    // property may move the source's keys. Read it right after the literal
    // evaluates the source.
    const source = mirrors.get(id)?.source;
    const binding = typeof index === "number" || !source ? null : spreadBinding(lit, source);
    const fn = owners.get(lit);
    if (binding && fn) {
      const localId = `%keyOrderSource.${temporaries++}`;
      fn.locals.push({ id: localId, name: "%keyOrderSource", type: F64, mutable: false });
      binding.stmts.splice(binding.at + 1, 0, {
        kind: "varDecl",
        localId,
        init: value,
        loc: lit.loc,
      });
      value = { kind: "varRef", localId, type: F64, loc: lit.loc };
    }
    lit.fields.push({ name: KEY_ORDER_FIELD, value });
  }
  const replacements = new Map<IrFunction, Map<IrStmt, IrStmt>>();
  for (const { st, fn } of writeSites) {
    if (dropped.has(st.shapeId)) continue;
    const transitions = moves.get(st.shapeId)!.get(st.field)!;
    const loc = st.loc;
    // A receiver other than a binding evaluates once, into a local. So does
    // a binding when the value evaluates first (below): the value may
    // assign the binding, and the write still goes to the object the
    // binding held before.
    const pure =
      st.value.kind === "numLit" ||
      st.value.kind === "strLit" ||
      st.value.kind === "boolLit" ||
      st.value.kind === "varRef";
    let plain = st.obj;
    while (plain.kind === "unionNarrow" || plain.kind === "downcast") plain = plain.value;
    const prologue: IrStmt[] = [];
    let obj = st.obj;
    if (plain.kind !== "varRef" || !pure) {
      const localId = `%keyOrderReceiver.${temporaries++}`;
      fn.locals.push({ id: localId, name: "%keyOrderReceiver", type: st.obj.type, mutable: false });
      prologue.push({ kind: "varDecl", localId, init: st.obj, loc });
      obj = { kind: "varRef", localId, type: st.obj.type, loc };
    }
    const current: IrExpr = {
      kind: "recordGet",
      obj,
      shapeId: st.shapeId,
      field: KEY_ORDER_FIELD,
      type: F64,
      loc,
    };
    const next = indexChain(current, transitions, loc);
    // The value evaluates before the key is tested and moved: it may add
    // other keys to the same value, which then come first.
    let value = st.value;
    if (!pure) {
      const localId = `%keyOrderValue.${temporaries++}`;
      fn.locals.push({ id: localId, name: "%keyOrderValue", type: value.type, mutable: false });
      prologue.push({ kind: "varDecl", localId, init: value, loc });
      value = { kind: "varRef", localId, type: value.type, loc };
    }
    const absent: IrExpr = {
      kind: "unary",
      op: "!",
      operand: lowerer.recordFieldPresent(obj, st.shapeId, st.field, loc),
      type: BOOL,
      loc,
    };
    const update: IrStmt = {
      kind: "recordSet",
      obj,
      shapeId: st.shapeId,
      field: KEY_ORDER_FIELD,
      value: next,
      loc,
    };
    // The write becomes a block that moves the key first.
    const write: IrStmt = {
      kind: "recordSet",
      obj,
      shapeId: st.shapeId,
      field: st.field,
      value,
      loc,
    };
    const guard: IrStmt = { kind: "if", cond: absent, then: [update], else_: null, loc };
    const block: IrStmt = { kind: "block", body: [...prologue, guard, write], loc };
    let replaced = replacements.get(fn);
    if (replaced === undefined) {
      replaced = new Map();
      replacements.set(fn, replaced);
    }
    replaced.set(st, block);
  }
  for (const [fn, replaced] of replacements) {
    fn.body = transformStmtList(fn.body, {
      expr: (e) => e,
      stmt: (st) => replaced.get(st) ?? st,
    });
  }
  reportUntraced(new Set([...variants.keys()].filter((id) => !dropped.has(id))), orderedAssigns);
  for (const [id, orders] of variants) {
    if (dropped.has(id)) continue;
    const shape = shapes.get(id)!;
    const indexKeys: string[] = (shape.declaredOrder ?? []).filter(isArrayIndex);
    shapes.addKeyOrderField(id);
    const tables: string[][] = [];
    for (const order of orders) {
      const table: string[] = [...indexKeys];
      for (const key of order) table.push(key);
      tables.push(table);
    }
    shape.orderVariants = tables;
  }
  // ── Partial record assertions: the literal's own key order ──────────
  // A partial view keeps the literal's object, and Node enumerates it in
  // the order the literal wrote its keys. The asserted type's table holds
  // that order (the view's keys are its declared fields), and a read of the
  // hidden order slot through the asserted type answers from the viewed
  // record: give the literal's shape the slot and record the index of the
  // literal's order. An order the table does not hold yet joins it — the
  // table's snapshot helpers are built after this pass.
  //
  // One shape id is interned for every assertion with that key set, so the
  // slot can be added only when every assertion keeping the shape can answer
  // it (each one's asserted type tracks key orders and gets a view). An
  // assertion whose type can have no view — a shared or published type, a
  // traced one — leaves the shape alone, and every assertion keeping it
  // keeps the compile-time refusal.
  const pairsBySource = new Map<
    string,
    { literal: IrExpr & { kind: "recordLit" }; target: string; loc: SrcLoc }[]
  >();
  const sourceEligible = new Map<string, boolean>();
  for (const pair of viewPairs) {
    const sourceId = (pair.literal.type as IrType & { kind: "record" }).shapeId;
    const list = pairsBySource.get(sourceId);
    if (list === undefined) pairsBySource.set(sourceId, [pair]);
    else list.push(pair);
    const target = shapes.get(pair.target);
    const eligible =
      !dropped.has(pair.target) &&
      target !== undefined &&
      target.fields.some((field) => field.name === KEY_ORDER_FIELD);
    if (!eligible) sourceEligible.set(sourceId, false);
    else if (!sourceEligible.has(sourceId)) sourceEligible.set(sourceId, true);
  }
  for (const [sourceId, pairs] of pairsBySource) {
    if (sourceEligible.get(sourceId) !== true) continue;
    const literalShape = shapes.get(sourceId);
    if (literalShape === undefined) continue;
    if (literalShape.fields.some((field) => field.name === KEY_ORDER_FIELD)) continue;
    // Every construction of this interned shape must be one of these partial
    // literals: an ordinary literal sharing it would carry the added slot
    // without a value, and the shape cannot take the slot for some of its
    // literals only.
    if ((literalCounts.get(sourceId) ?? 0) !== pairs.length) continue;
    const planned: { pair: (typeof pairs)[number]; index: number }[] = [];
    let blocked = false;
    for (const pair of pairs) {
      const target = shapes.get(pair.target)!;
      const present = pair.literal.fields
        .map((field) => field.name)
        .filter((name) => name !== KEY_ORDER_FIELD);
      // The materialized view records the SOURCE SHAPE's declared order, so
      // a literal writing its keys in another order would enumerate in the
      // shape's order afterwards: a silent wrong answer. Refuse that pair
      // (the planner declines and the site keeps its named refusal).
      const shapeOrder = (
        literalShape.declaredOrder ?? literalShape.fields.map((f) => f.name)
      ).filter((name) => name !== KEY_ORDER_FIELD);
      if (shapeOrder.join("\u0000") !== present.join("\u0000")) {
        blocked = true;
        break;
      }
      const presentKeys = new Set(present);
      const tables: string[][] = (target.orderVariants ?? [shapeKeyOrders(target)[0]!]).map(
        (row) => [...row],
      );
      let index = tables.findIndex(
        (row) =>
          row.filter((key: string) => presentKeys.has(key)).join("\u0000") ===
          present.join("\u0000"),
      );
      if (index < 0) {
        // A table's integer-like keys stay first; a literal that writes them
        // in another order cannot join it.
        const first = tables[0]!;
        const indexKeys = first.filter(isArrayIndex);
        if (indexKeys.some((key: string) => presentKeys.has(key))) {
          blocked = true;
          break;
        }
        tables.push([
          ...indexKeys,
          ...present,
          ...first.filter((key: string) => !presentKeys.has(key) && !indexKeys.includes(key)),
        ]);
        target.orderVariants = tables;
        index = tables.length - 1;
      }
      planned.push({ pair, index });
    }
    if (blocked) continue;
    shapes.addKeyOrderField(sourceId);
    for (const { pair, index } of planned) {
      pair.literal.fields.push({
        name: KEY_ORDER_FIELD,
        value: { kind: "numLit", value: index, type: F64, loc: pair.loc },
      });
    }
  }
}

/** Declared spread merges: `{ ...a, ...b }` into one declared shape
 * (lowerDeclaredSpreadMerge) writes the shape's slots in declaration order,
 * so every order surface reports that order. Node's copy enumerates each
 * source's own keys as the spreads run, first position kept on an override,
 * later keys appending. When an order surface can observe the target shape,
 * the merged record keeps the copy's own declared keys in that order as its
 * kept source (scr_record_source_note): as each spread runs, the source's
 * present declared keys are appended to a dyn key object in the source's own
 * order, and the record stays the source of truth for every value (declared
 * keys are placeholders in the view). Sources' undeclared keys stay dropped
 * (the shape cannot represent them), so the view holds declared keys only
 * and `in`/hasOwnProperty keep their static answers. Programs no surface
 * observes keep the static order byte for byte. */
function keepDeclaredMerges(
  lowerer: Lowerer,
  notes: KeyOrderNotes,
  sites: readonly {
    wrapper: IrExpr & { kind: "seqExpr" };
    note: DeclaredMergeNote;
    fn: IrFunction;
  }[],
  kept: ReadonlySet<IrExpr>,
  rewritten: Set<IrExpr>,
): void {
  let site = 0;
  for (const { wrapper, note, fn } of sites) {
    if (!kept.has(wrapper) || rewritten.has(wrapper)) continue;
    rewritten.add(wrapper);
    const target = wrapper.type;
    const shape = target.kind === "record" ? lowerer.shapes.get(target.shapeId) : undefined;
    if (shape === undefined) continue;
    const loc = wrapper.loc;
    const out = (): IrExpr => varRef(note.outLocalId, target, loc);
    // The helper calls the lowering pushed, one per source, in source order.
    const calls = new Set<IrStmt>();
    for (const st of wrapper.stmts) {
      if (st.kind !== "exprStmt" || st.expr.kind !== "call") continue;
      const receiver = st.expr.args[0];
      if (
        receiver !== undefined &&
        receiver.kind === "varRef" &&
        receiver.localId === note.outLocalId
      )
        calls.add(st);
    }
    if (calls.size !== note.sources.length) continue;
    const declared = shape.fields
      .map((field) => field.name)
      .filter((name) => !name.startsWith("%"));
    // A dyn source's copy records its keys as it walks them
    // (keyedDeclaredMergeHelper): a second walk would run a proxy's
    // `ownKeys` trap again.
    const keyedHelpers = new Map<IrStmt, string>();
    let unkeyed = false;
    for (const st of calls) {
      if (st.kind !== "exprStmt" || st.expr.kind !== "call") continue;
      if (st.expr.args[1]?.type.kind !== "dyn") continue;
      const keyed = keyedDeclaredMergeHelper(lowerer, st.expr.callee, declared, loc);
      if (keyed === null) unkeyed = true;
      else keyedHelpers.set(st, keyed);
    }
    if (unkeyed) continue;
    notes.keptDeclaredMerges++;
    const index = site++;
    const keysId = `%declMergeKeys.${index}`;
    const keys = varRef(keysId, DYN, loc);
    fn.locals.push({ id: keysId, name: "%declMergeKeys", type: DYN, mutable: false });
    const stmts: IrStmt[] = [
      {
        kind: "varDecl",
        localId: keysId,
        init: { kind: "dynObjLit", fields: [], type: DYN, loc },
        loc,
      },
    ];
    let sourceIndex = 0;
    for (const st of wrapper.stmts) {
      if (!calls.has(st) || st.kind !== "exprStmt" || st.expr.kind !== "call") {
        stmts.push(st);
        continue;
      }
      const spread = st.expr.args[1];
      if (spread === undefined) continue;
      const i = sourceIndex++;
      // The source evaluates once, where the spread ran, as before.
      const sourceId = `%declMergeSource.${index}.${i}`;
      fn.locals.push({ id: sourceId, name: "%declMergeSource", type: spread.type, mutable: false });
      const source = varRef(sourceId, spread.type, loc);
      stmts.push({ kind: "varDecl", localId: sourceId, init: spread, loc });
      const keyed = keyedHelpers.get(st);
      if (keyed !== undefined) {
        stmts.push({
          ...st,
          expr: { ...st.expr, callee: keyed, args: [st.expr.args[0]!, source, keys] },
        });
        continue;
      }
      stmts.push({ ...st, expr: { ...st.expr, args: [st.expr.args[0]!, source] } });
      stmts.push(...collectDeclaredKeys(fn, keys, source, declared, `${index}.${i}`, loc));
    }
    stmts.push({
      kind: "exprStmt",
      expr: { kind: "libCall", fn: "record.sourceNote", args: [out(), keys], type: VOID, loc },
      loc,
    });
    wrapper.stmts = stmts;
  }
}

/** The statements that append a record `source`'s present declared keys
 * to the dyn object `keys`, in the source's own order: a walk of its own
 * keys (its present fields in its table's order), each one that is a
 * declared field set into `keys`. A record has no traps, so this second
 * walk after the copy runs no user code; a dyn source records its keys in
 * the copy's own walk instead (keyedDeclaredMergeHelper). Setting an
 * existing key keeps its position, as Node's copy does for an override.
 * The source's nullish check reads one record, as the copy's does. */
function collectDeclaredKeys(
  fn: IrFunction,
  keys: IrExpr,
  source: IrExpr,
  declared: readonly string[],
  suffix: string,
  loc: SrcLoc,
): IrStmt[] {
  if (declared.length === 0) return [];
  const listType = arrayOf(STRING);
  const boxed: IrExpr =
    source.type.kind === "dyn"
      ? source
      : { kind: "dynFrom", value: source, liveRef: true, type: DYN, loc };
  const listId = `%declMergeKeyList.${suffix}`;
  const indexId = `%declMergeIndex.${suffix}`;
  const keyId = `%declMergeKey.${suffix}`;
  fn.locals.push(
    { id: listId, name: "%declMergeKeyList", type: listType, mutable: false },
    { id: indexId, name: "%declMergeIndex", type: F64, mutable: true },
    { id: keyId, name: "%declMergeKey", type: STRING, mutable: false },
  );
  const list = varRef(listId, listType, loc);
  const index = varRef(indexId, F64, loc);
  const key = varRef(keyId, STRING, loc);
  return [
    {
      kind: "if",
      cond: { kind: "dynTest", test: "nullish", value: boxed, negated: true, type: BOOL, loc },
      then: [
        {
          kind: "varDecl",
          localId: listId,
          init: {
            kind: "dynCheck",
            value: { kind: "libCall", fn: "dyn.objKeys", args: [boxed], type: DYN, loc },
            type: listType,
            loc,
          },
          loc,
        },
        { kind: "varDecl", localId: indexId, init: numLit(0, loc), loc },
        {
          // A `for` cannot stand in an expression (validate.ts), so the
          // update is the body's last statement.
          kind: "while",
          cond: {
            kind: "bin",
            op: "<",
            left: index,
            right: {
              kind: "arrIntrinsic",
              method: "length",
              receiver: list,
              args: [],
              type: F64,
              loc,
            },
            type: BOOL,
            loc,
          },
          body: [
            {
              kind: "varDecl",
              localId: keyId,
              init: { kind: "arrayGet", arr: list, index, type: STRING, loc },
              loc,
            },
            noteDeclaredKey(keys, key, declared, loc),
            {
              kind: "assign",
              localId: indexId,
              value: { kind: "bin", op: "+", left: index, right: numLit(1, loc), type: F64, loc },
              loc,
            },
          ],
          loc,
        },
      ],
      else_: null,
      loc,
    },
  ];
}

/** The replacements recorded for `fn`. */
function replacementsIn(
  byFn: Map<IrFunction, Map<IrExpr, IrExpr>>,
  fn: IrFunction,
): Map<IrExpr, IrExpr> {
  let replacements = byFn.get(fn);
  if (replacements === undefined) byFn.set(fn, (replacements = new Map()));
  return replacements;
}

/** Replaces each node of `replacements` in `fn` through the node that holds
 * it (replaceChildExpr), and the nodes under a replacement in turn. A node
 * is never rewritten into another kind in place: the compiler compiles this
 * file too, and a node it builds keeps its kind's fields. */
function replaceThroughParents(fn: IrFunction, replacements: ReadonlyMap<IrExpr, IrExpr>): void {
  if (replacements.size === 0) return;
  let replaced = 0;
  const children = (parent: IrExpr | IrStmt) => ({
    expr: (child: IrExpr): boolean => {
      const to = replacements.get(child);
      if (to !== undefined && replaceChildExpr(parent, child, to)) replaced++;
      visitExpr(to ?? child);
      return true;
    },
    stmt: (child: IrStmt): boolean => {
      visitStmt(child);
      return true;
    },
  });
  function visitExpr(node: IrExpr): void {
    const { expr, stmt } = children(node);
    everyExprChild(node, expr, stmt);
  }
  function visitStmt(node: IrStmt): void {
    const { expr, stmt } = children(node);
    everyStmtChild(node, expr, stmt);
  }
  for (const stmt of fn.body) visitStmt(stmt);
  if (replaced !== replacements.size)
    throw new InternalCompilerError(
      `key-order-witness: ${replacements.size - replaced} kept site(s) not found in ${fn.name}`,
    );
}

/** Width spreads: `{ ...wide }` into a narrower declared record. Node's copy
 * holds every own key of the source; the static copy holds the declared
 * ones. When an order surface can observe the target shape (the same
 * observation the order tables use), the literal keeps the copy's whole
 * own-key list as the record's kept source (scr_record_source_note): each
 * spread source's own keys are snapshot as the spread runs, explicit keys
 * hold placeholders at their position, and the record stays the source of
 * truth for every declared key. Programs no surface observes keep the
 * static copy byte for byte. */
function widthKeepable(
  lowerer: Lowerer,
  wrapper: IrExpr & { kind: "seqExpr" },
  width: readonly WidthSegment[],
): boolean {
  return width.every(
    (segment) =>
      segment.kind === "key" ||
      ((segment.value.type.kind === "dyn" || lowerer.dynConvertible(segment.value.type)) &&
        wrapper.stmts.some(
          (stmt) => stmt.kind === "varDecl" && stmt.localId === segment.value.localId,
        )),
  );
}

function keepWidthSpreads(
  notes: KeyOrderNotes,
  sites: readonly (LeadingSpread & { note: WidthNote })[],
  kept: ReadonlySet<IrExpr>,
  rewritten: Set<IrExpr>,
): void {
  let index = 0;
  for (const { wrapper, literal, fn, note } of sites) {
    if (!kept.has(wrapper) || rewritten.has(wrapper)) continue;
    rewritten.add(wrapper);
    notes.keptWidthSpreads++;
    const width = note.segments;
    const loc = literal.loc;
    const site = index++;
    const empty = (): IrExpr => ({ kind: "dynObjLit", fields: [], type: DYN, loc });
    const assign = (target: IrExpr, from: IrExpr): IrExpr => ({
      kind: "libCall",
      fn: "dyn.assign",
      args: [target, from],
      type: DYN,
      loc,
    });
    let mirror: IrExpr = empty();
    let spreadIndex = 0;
    for (const segment of width) {
      if (segment.kind === "key") {
        mirror = assign(mirror, {
          kind: "dynObjLit",
          fields: [{ key: strLit(segment.name, loc), value: dynUndefinedExpr(loc) }],
          type: DYN,
          loc,
        });
        continue;
      }
      // The spread copies the source's own keys when it runs: snapshot them
      // right after the literal evaluated the source.
      const localId = `%widthKeys.${site}.${spreadIndex++}`;
      fn.locals.push({ id: localId, name: "%widthKeys", type: DYN, mutable: false });
      const boxed: IrExpr =
        segment.value.type.kind === "dyn"
          ? segment.value
          : { kind: "dynFrom", value: segment.value, liveRef: true, type: DYN, loc };
      const at = wrapper.stmts.findIndex(
        (stmt) => stmt.kind === "varDecl" && stmt.localId === segment.value.localId,
      );
      wrapper.stmts.splice(at + 1, 0, {
        kind: "varDecl",
        localId,
        init: assign(empty(), boxed),
        loc,
      });
      mirror = assign(mirror, { kind: "varRef", localId, type: DYN, loc });
    }
    // A single-spread copy notes the source VALUE itself (a live capsule for
    // a record): the runtime materializes it into the record's view, whose
    // entries carry the source's own keys and property attributes, so a
    // declared member the source held non-enumerable stays hidden in the
    // copy. A multi-segment width keeps the enumerable key mirror.
    const only = width.length === 1 ? width[0] : undefined;
    let noteSource: IrExpr | null = null;
    if (only !== undefined && only.kind === "spread") {
      const value = only.value;
      if (value.type.kind === "record") {
        notes.keptSourceShapes.add(value.type.shapeId);
        noteSource = { kind: "dynFrom", value, liveRef: true, type: DYN, loc };
      } else if (value.type.kind === "dyn") noteSource = value;
    }
    const builtId = `%widthKept.${site}`;
    fn.locals.push({ id: builtId, name: "%widthKept", type: literal.type, mutable: false });
    const built: IrExpr = { kind: "varRef", localId: builtId, type: literal.type, loc };
    wrapper.stmts.push(
      { kind: "varDecl", localId: builtId, init: literal, loc },
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "record.sourceNote",
          args: [built, noteSource ?? mirror],
          type: VOID,
          loc,
        },
        loc,
      },
    );
    wrapper.result = built;
  }
}

/** Whether a value of this type reaches a record layout that holds a kept
 * source: a plain record a checked conversion builds or an earlier kept
 * copy's shape, or a union with such an arm. */
function reachesKeptSource(
  lowerer: Lowerer,
  type: IrType,
  converted: ReadonlySet<string>,
): boolean {
  if (type.kind === "record")
    return (
      recordMayKeepSource(lowerer, type) &&
      (converted.has(type.shapeId) || lowerer.keyOrder.keptSourceShapes.has(type.shapeId))
    );
  if (type.kind === "union")
    return (lowerer.unions.get(type.unionId)?.arms ?? []).some((arm) =>
      reachesKeptSource(lowerer, arm, converted),
    );
  return false;
}

/** Add the record shapes a checked conversion's target can hold a source
 * in: the target itself when it is a plain record, or the records nested in
 * a union arm, an array element, a promise or an index signature's values
 * (the layouts the checked builder notes sources for). */
function conversionShapes(
  lowerer: Lowerer,
  target: IrType,
  out: Set<string>,
  seen: Set<string>,
): void {
  if (target.kind === "promise") return conversionShapes(lowerer, target.inner, out, seen);
  if (target.kind === "array") return conversionShapes(lowerer, target.elem, out, seen);
  if (target.kind === "record") {
    if (seen.has(target.shapeId)) return;
    seen.add(target.shapeId);
    // A conversion builds the records of its nested fields too, each with
    // its own kept source.
    if (recordMayKeepSource(lowerer, target)) out.add(target.shapeId);
    const shape = lowerer.shapes.get(target.shapeId);
    for (const field of shape?.fields ?? []) conversionShapes(lowerer, field.type, out, seen);
    if (shape?.indexValue !== undefined) conversionShapes(lowerer, shape.indexValue, out, seen);
    return;
  }
  if (target.kind !== "union" || seen.has(target.unionId)) return;
  seen.add(target.unionId);
  for (const arm of lowerer.unions.get(target.unionId)?.arms ?? [])
    conversionShapes(lowerer, arm, out, seen);
}

/** `"k" in r` over a closed record answers statically false for a literal
 * key the shape does not declare. A kept source can hold it (a checked
 * conversion's undeclared keys, a width spread's extras), so when the
 * program keeps record sources the site answers through the record's own
 * kept view instead. The receiver evaluates exactly once, as the static
 * form evaluated it. */
function keepSourceProbes(
  lowerer: Lowerer,
  notes: KeyOrderNotes,
  sites: readonly { node: IrExpr; fn: IrFunction }[],
  possible: boolean,
): void {
  if (!possible) return;
  let index = 0;
  const byFn = new Map<IrFunction, Map<IrExpr, IrExpr>>();
  for (const { node, fn } of sites) {
    const probe = notes.sourceProbeOf(node);
    if (probe === undefined) continue;
    const recT = probe.receiver.type;
    if (recT.kind !== "record") continue;
    if (!recordMayKeepSource(lowerer, recT)) continue;
    const loc = node.loc;
    const id = `%inSource.${index++}`;
    fn.locals.push({ id, name: "%inSource", type: recT, mutable: false });
    const ref: IrExpr = { kind: "varRef", localId: id, type: recT, loc };
    const replacement: IrExpr = {
      kind: "seqExpr",
      stmts: [{ kind: "varDecl", localId: id, init: probe.receiver, loc }],
      result: {
        kind: "logical",
        op: "&&",
        left: recordSourceTest(ref, loc),
        right: {
          kind: "dynHasKey",
          key: probe.key,
          value: { kind: "dynFrom", value: ref, liveRef: true, type: DYN, loc },
          type: BOOL,
          loc,
        },
        type: BOOL,
        loc,
      },
      type: BOOL,
      loc,
    };
    replacementsIn(byFn, fn).set(node, replacement);
  }
  for (const [fn, replacements] of byFn) replaceThroughParents(fn, replacements);
}

/** Same-shape `{ ...r, k: v }` clones: Node's copy holds every own key of
 * the source, and the recordClone fast path copies the declared fields
 * only. A clone over a shape that can keep a source, in a program that
 * keeps one, snapshots the source's own keys and notes them on the built
 * record; the overrides keep their source position (a placeholder for an
 * existing key keeps its place, a new one follows the source's keys). The
 * override values still evaluate after the source, as before.
 *
 * The snapshot is taken only for a source whose own keys the plain clone
 * would not reproduce, which the clone tests when it reads the source: a
 * record that keeps a source (record.sourceHas: undeclared keys, another
 * order, a view), or one that lacks a key an override creates, which Node
 * lists after the source's keys and the shape's table may list earlier.
 * Any other source holds exactly its declared keys in its own order, every
 * override replaces a key in place, and the clone copies both. */
function keepRecordClones(
  lowerer: Lowerer,
  sites: readonly { node: IrExpr; fn: IrFunction }[],
  kept: ReadonlySet<IrExpr>,
): void {
  let index = 0;
  const byFn = new Map<IrFunction, Map<IrExpr, IrExpr>>();
  for (const { node, fn } of sites) {
    if (!kept.has(node) || node.kind !== "recordClone") continue;
    const cloneT = node.type;
    if (cloneT.kind !== "record" || !recordMayKeepSource(lowerer, cloneT)) continue;
    const loc = node.loc;
    const n = index++;
    const srcId = `%cloneSrc.${n}`;
    const ownId = `%cloneOwn.${n}`;
    const keysId = `%cloneKeys.${n}`;
    const builtId = `%cloneKept.${n}`;
    fn.locals.push({ id: srcId, name: "%cloneSrc", type: node.source.type, mutable: false });
    fn.locals.push({ id: ownId, name: "%cloneOwn", type: BOOL, mutable: false });
    fn.locals.push({ id: keysId, name: "%cloneKeys", type: DYN, mutable: false });
    fn.locals.push({ id: builtId, name: "%cloneKept", type: cloneT, mutable: false });
    const srcRef: IrExpr = { kind: "varRef", localId: srcId, type: node.source.type, loc };
    const assign = (target: IrExpr, from: IrExpr): IrExpr => ({
      kind: "libCall",
      fn: "dyn.assign",
      args: [target, from],
      type: DYN,
      loc,
    });
    const placeholder = (name: string): IrExpr => ({
      kind: "dynObjLit",
      fields: [{ key: strLit(name, loc), value: dynUndefinedExpr(loc) }],
      type: DYN,
      loc,
    });
    let mirror: IrExpr = { kind: "varRef", localId: keysId, type: DYN, loc };
    for (const override of node.overrides) mirror = assign(mirror, placeholder(override.name));
    const built: IrExpr = { kind: "varRef", localId: builtId, type: cloneT, loc };
    const overrides = node.overrides;
    // Whether the source's own keys are more than the plain clone copies.
    // Tested once, when the spread reads the source: an override's value
    // evaluates later and may change the source.
    let own: IrExpr = recordSourceTest(srcRef, loc);
    for (const override of overrides) {
      const present = lowerer.recordFieldPresent(srcRef, cloneT.shapeId, override.name, loc);
      if (present.kind === "boolLit" && present.value) continue;
      own = {
        kind: "logical",
        op: "||",
        left: own,
        right: { kind: "unary", op: "!", operand: present, type: BOOL, loc },
        type: BOOL,
        loc,
      };
    }
    const ownRef = (): IrExpr => ({ kind: "varRef", localId: ownId, type: BOOL, loc });
    const replacement: IrExpr = {
      kind: "seqExpr",
      stmts: [
        { kind: "varDecl", localId: srcId, init: node.source, loc },
        { kind: "varDecl", localId: ownId, init: own, loc },
        {
          kind: "varDecl",
          localId: keysId,
          init: {
            kind: "ternary",
            cond: ownRef(),
            // A COPY, not a live capsule: the note's view must carry the
            // source's property attributes, so a declared member the source
            // held non-enumerable is hidden in the clone too (Node's spread
            // copies own enumerable keys only). Override placeholders are
            // added to the copy below.
            then: { kind: "dynFrom", value: srcRef, type: DYN, loc },
            else_: dynUndefinedExpr(loc),
            type: DYN,
            loc,
          },
          loc,
        },
        {
          kind: "varDecl",
          localId: builtId,
          init: { kind: "recordClone", source: srcRef, overrides, type: cloneT, loc },
          loc,
        },
        {
          kind: "if",
          cond: ownRef(),
          then: [
            {
              kind: "exprStmt",
              expr: {
                kind: "libCall",
                fn: "record.sourceNote",
                args: [built, mirror],
                type: VOID,
                loc,
              },
              loc,
            },
          ],
          else_: null,
          loc,
        },
      ],
      result: built,
      type: cloneT,
      loc,
    };
    replacementsIn(byFn, fn).set(node, replacement);
  }
  for (const [fn, replacements] of byFn) replaceThroughParents(fn, replacements);
}

/** `if (key is a declared field) keys[key] = undefined`: appends a declared
 * key to the dyn key object, or keeps its position when it is already
 * there, as Node's copy does for an override. */
function noteDeclaredKey(
  keys: IrExpr,
  key: IrExpr,
  declared: readonly string[],
  loc: SrcLoc,
): IrStmt {
  let isDeclared: IrExpr | null = null;
  for (const name of declared) {
    const test: IrExpr = {
      kind: "strEq",
      negated: false,
      left: key,
      right: strLit(name, loc),
      type: BOOL,
      loc,
    };
    isDeclared =
      isDeclared === null
        ? test
        : { kind: "logical", op: "||", left: isDeclared, right: test, type: BOOL, loc };
  }
  return {
    kind: "if",
    cond: isDeclared!,
    then: [
      {
        kind: "exprStmt",
        expr: {
          kind: "libCall",
          fn: "dyn.keySet",
          args: [keys, key, dynUndefinedExpr(loc)],
          type: VOID,
          loc,
        },
        loc,
      },
    ],
    else_: null,
    loc,
  };
}

/** The dyn-source copy helper of a declared merge (lowerDeclaredSpreadMerge)
 * with a third parameter, the dyn key object: as the copy walks the
 * source's own keys it appends each declared one there. The order comes
 * from the walk that copies the values, so a proxy source's `ownKeys` trap
 * runs once per spread, as in Node. Built once per helper; null when the
 * helper does not have the walk's shape. */
function keyedDeclaredMergeHelper(
  lowerer: Lowerer,
  callee: string,
  declared: readonly string[],
  loc: SrcLoc,
): string | null {
  const name = `${callee}.keyed`;
  if (lowerer.liftedFnNamed(name) !== undefined) return name;
  const original = lowerer.liftedFnNamed(callee);
  if (original === undefined) return null;
  const walk = original.body.findIndex((st) => st.kind === "for");
  const loop = original.body[walk];
  const first = loop?.kind === "for" ? loop.body[0] : undefined;
  if (first?.kind !== "varDecl" || first.localId !== "key.0") return null;
  const helper = structuredClone(original);
  helper.name = name;
  const keysId = "orderKeys.0";
  helper.params = [...helper.params, { localId: keysId, name: "orderKeys", type: DYN }];
  helper.locals.push({ id: keysId, name: "orderKeys", type: DYN, mutable: false });
  const keyedLoop = helper.body[walk];
  if (keyedLoop?.kind !== "for") return null;
  keyedLoop.body.splice(
    1,
    0,
    noteDeclaredKey(varRef(keysId, DYN, loc), varRef("key.0", STRING, loc), declared, loc),
  );
  lowerer.liftedFns.push(helper);
  return name;
}
