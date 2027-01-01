/* Per-unit records of reachable-emit lowering (Lowerer.emitReachable).
 *
 * A unit's record is what another process needs to reach the state the
 * unit's lowering reached: the unit's IR, the entries it added to the
 * tables that collect lowering results (Lowerer.journalTables), and the
 * calls it made into reachability, generic demand and statement counting
 * (JournalEvent). Records hold only the function's bytes (or its JSON),
 * strings, numbers and names, so they can be written to a file and read by
 * another process or another build.
 *
 * A unit has no record when its lowering changed state that no record
 * carries: a table that is not appendable grew, a field changed, an entry
 * held before the unit was replaced, or a diagnostic was emitted. Such a
 * unit lowers again wherever its record would have been applied.
 *
 * SCRIPTC_LOWER_JOURNAL=serial records every unit while it lowers, and
 * replaces the unit's results with the ones its record carries: the
 * function decoded from the record and the table entries added again from
 * it. The build's output is then the output of applying the records, which
 * tests compare with ordinary lowering. SCRIPTC_LOWER_JOURNAL_DUMP=<dir>
 * turns the serial mode on and appends each unit's record to
 * <dir>/records.jsonl, one JSON line per unit in lowering order; a unit
 * without a record has a line with its name and reasons. */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { InternalCompilerError } from "../../errors.js";
import { decodeFunctionBinary, encodeFunctionStrings, functionDigest } from "../../ir/codec.js";
import type { IrFunction } from "../../ir/ir.js";
import { deserializeFunction, encodeFunction } from "../../ir/serialize.js";
import { invalidateTrackedPath } from "../input-tracker.js";

/** A function as table entries hold it, or null when it does not encode.
 * Every function an entry holds goes through this pair. */
export function encodeUnitFunction(fn: IrFunction): string | null {
  return encodeFunction(fn) ?? null;
}

/** A function from its entry encoding (encodeUnitFunction). */
export function decodeUnitFunction(text: string): IrFunction {
  return deserializeFunction(text);
}

/** A unit's function as its record holds it: the binary IR encoding, or
 * JSON (encodeUnitFunction) when an object in it would not read back with
 * its own key order, which frontend passes and the IR's text depend on. */
export type RecordFunction = string | Uint8Array;

/** `fn` as a record holds it, or null when it does not encode. A binary
 * encoding comes with its strings and the files its fields named `file`
 * hold (encodeFunctionStrings). */
export function encodeRecordFunction(fn: IrFunction): {
  readonly fn: RecordFunction;
  readonly strings: readonly string[] | null;
  readonly files: readonly string[] | null;
} | null {
  const binary = encodeFunctionStrings(fn);
  if (binary !== null) return { fn: binary.bytes, strings: binary.strings, files: binary.files };
  const text = encodeUnitFunction(fn);
  return text === null ? null : { fn: text, strings: null, files: null };
}

/** A function from its record encoding (encodeRecordFunction). */
export function decodeRecordFunction(fn: RecordFunction): IrFunction {
  return typeof fn === "string"
    ? decodeUnitFunction(fn)
    : decodeFunctionBinary(Buffer.from(fn.buffer, fn.byteOffset, fn.byteLength));
}

/** `record` as a JSON line, with a binary function in base64, marked when
 * it was `applied` from an earlier build's store. */
export function recordLine(record: UnitRecord, applied = false): string {
  const fn =
    record.fn === null || typeof record.fn === "string"
      ? record.fn
      : Buffer.from(record.fn.buffer, record.fn.byteOffset, record.fn.byteLength).toString(
          "base64",
        );
  return JSON.stringify(applied ? { ...record, fn, applied: true } : { ...record, fn });
}

/** A call a unit made while it lowered, which applying its record makes
 * again. */
export interface JournalEvent {
  readonly kind:
    | "edge"
    | "superConstructorEdge"
    | "virtualEdge"
    | "functionDemand"
    | "classDemand"
    | "statement"
    | "failedStatement"
    | "flag";
  /** The edge's body name, the class of a virtual edge or class demand, the
   * generic instance's name, a counted statement's source file, or the
   * flag's field. */
  readonly name: string;
  /** The virtual edge's method, or the file a statement counts toward. */
  readonly detail: string | null;
  /** A counted statement's node index in its source file. */
  readonly index: number;
}

/** One unit's record. */
export interface UnitRecord {
  readonly name: string;
  /** The unit's function (encodeRecordFunction), or null when the unit
   * lowered to nothing. */
  readonly fn: RecordFunction | null;
  /** True when the unit's lowering ended in a poison: its diagnostics and
   * the edges it fired before poisoning stay, and it has no function. */
  readonly poisoned: boolean;
  readonly events: readonly JournalEvent[];
  /** The encoded entries the unit added, by table name, for the tables it
   * grew. */
  readonly tables: Readonly<Record<string, readonly string[]>>;
  /** The entries the unit's IR and new entries name that its tables held
   * before it, by table name, each with a digest of its content. Applying
   * the record needs each to be held with the same content. */
  readonly reads: Readonly<Record<string, readonly (readonly [string, string])[]>>;
  /** Whether the program wrote or deleted an environment variable through a
   * name that is not a literal when the unit lowered. A condition `--define`
   * fixes folds only when it did not, so a record is applied only to a
   * program whose answer is the same: a build that gains such a write
   * anywhere stops every record that folded against the old answer. */
  readonly census: boolean;
}

/** A table a unit's lowering can grow. An appendable table only adds
 * entries at the end (Map and Set insertion order, array pushes), so a
 * unit's additions are the entries past the size the table had when the
 * unit started. A checked table has only `size`: when it grows, the unit
 * has no record. */
export interface JournalTable {
  readonly name: string;
  size(): number;
  /** The encoded entries from position `from` on, or null when one of
   * them does not encode. */
  readonly entries?: (from: number) => string[] | null;
  /** Adds the encoded entries whose keys this process's table lacks. */
  readonly apply?: (entries: readonly string[]) => void;
  /** Whether every encoded entry whose key this process's table holds
   * holds the same value there. */
  readonly agrees?: (entries: readonly string[]) => boolean;
  /** Whether this process's table holds an entry under the encoded entry's
   * key. */
  readonly holds?: (entry: string) => boolean;
  /** A digest of the content of the entry under `key`, when the table
   * holds one before position `before`; null otherwise. */
  readonly digest?: (key: string, before: number) => string | null;
  /** Removes the entries from position `from` on. */
  readonly truncate?: (from: number) => void;
  /** The content of the entries the table holds now, for tables whose
   * values are objects a unit could change in place. */
  readonly contents?: () => HeldContents;
  /** Why the entries from position `from` on cannot be applied, when the
   * entries cannot be applied at all (a note on a node of no function the
   * record names), or null when they can. */
  readonly blocked?: (from: number) => string | null;
  /** Attaches the entries apply added to the functions this build keeps, for
   * a table whose entries name nodes of them. Called once the unit's
   * function is kept. */
  readonly attach?: () => void;
}

/** The content of a table's entries at one point (JournalTable.contents). */
export interface HeldContents {
  /** Adds the content of the entries past the ones this holds. */
  extend(): void;
  /** The key of an entry this holds whose content has changed, or null. */
  changed(): string | null;
  /** The key of an entry among `keys` whose content has changed, or null. */
  changedAmong(keys: ReadonlySet<string>): string | null;
  /** Takes the current content of the entries among `keys`. */
  refresh(keys: ReadonlySet<string>): void;
}

/** A digest of `text`: its length and two 32-bit FNV-1a hashes. */
export function contentDigest(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 13);
  }
  return `${text.length}:${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}

/** The id spelling of an interned union (`u`) or record shape (`r`): the
 * prefix and 12 hex digits (stable-names.ts keyHash). */
function isInternedId(text: string, prefix: number): boolean {
  if (text.charCodeAt(0) !== prefix || text.length !== 13) return false;
  for (let at = 1; at < text.length; at++) {
    const char = text.charCodeAt(at);
    if (!((char >= 48 && char <= 57) || (char >= 97 && char <= 102))) return false;
  }
  return true;
}

/** Adds to `out` the names among `strings`: the strings that start with `%`
 * (helper, lifted and IR data names) and union and shape ids (`u`/`r` and 12
 * hex digits), which the tables a unit reads and changes are keyed by. */
export function namedStrings(strings: Iterable<string>, out: Set<string>): void {
  for (const text of strings) {
    const first = text.charCodeAt(0);
    if (first === 37 /* % */) out.add(text);
    else if (isInternedId(text, 117 /* u */) || isInternedId(text, 114 /* r */)) out.add(text);
  }
}

/** The names (namedStrings) quoted in JSON `texts`, unescaped only as far
 * as their delimiting quotes. */
export function quotedStrings(texts: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const text of texts) {
    let start = -1;
    for (let index = 0; index < text.length; index++) {
      const char = text.charCodeAt(index);
      if (char === 92 /* \\ */) index++;
      else if (char === 34 /* " */) {
        if (start < 0) start = index + 1;
        else {
          const name = text.slice(start, index);
          if (
            name.charCodeAt(0) === 37 /* % */ ||
            isInternedId(name, 117) ||
            isInternedId(name, 114)
          )
            out.add(name);
          start = -1;
        }
      }
    }
  }
  return out;
}

/** A field a unit's lowering must leave as it found it (fixedScalar), or a
 * flag it may set, which applying its record sets too (flagScalar). */
export interface JournalScalar {
  readonly name: string;
  /** Takes the field's value; the result answers how the field changed. */
  mark(): ScalarMark;
  readonly set?: () => void;
}

/** A field's value when a unit started. */
export interface ScalarMark {
  /** Not at all, set (a flag that went from false to true), or otherwise. */
  change(): "same" | "set" | "changed";
}

/** A field a unit's lowering must leave as it found it. */
export function fixedScalar<T>(name: string, get: () => T): JournalScalar {
  return {
    name,
    mark: () => {
      const start = get();
      return { change: () => (get() === start ? "same" : "changed") };
    },
  };
}

/** A flag a unit's lowering may set. */
export function flagScalar(name: string, get: () => boolean, set: () => void): JournalScalar {
  return {
    name,
    mark: () => {
      const start = get();
      return {
        change: () => {
          const now = get();
          return now === start ? "same" : now && !start ? "set" : "changed";
        },
      };
    },
    set,
  };
}

/** The events of the unit being recorded (Lowerer.unitEvents). */
export class UnitEvents {
  readonly events: JournalEvent[] = [];
  /** Entries the unit changes in place, which its IR cannot show: a table
   * only grows by addition, so a write to an entry another unit added is not
   * in the unit's function. recordUnit merges these into the names it reads
   * from the unit's IR, so the unit is counted as changing what it wrote and
   * the held content follows (HeldTables). */
  readonly touched = new Set<string>();
  /** Calls into reachability nest (an edge can fire virtual edges). Only
   * the outermost call is recorded, because making it again makes the
   * nested ones. */
  depth = 0;

  record(kind: JournalEvent["kind"], name: string, detail: string | null = null, index = 0): void {
    if (this.depth === 0) this.events.push({ kind, name, detail, index });
  }

  /** Notes that the unit writes `name`, an entry it did not add. */
  touch(name: string): void {
    this.touched.add(name);
  }
}

/** The lowerer's side of a recorded wave (Lowerer.emitReachable). */
export interface WaveHost {
  readonly tables: readonly JournalTable[];
  /** The program's answer to changesEnvironmentByComputedName, settled
   * before the wave so every record carries the answer it lowered with. */
  readonly computedEnvironmentWrite: () => boolean;
  readonly scalars: readonly JournalScalar[];
  /** Lowers `name` as reachable emit does, with `events` recording: the
   * function, or null, and whether the unit poisoned. Throws what lowering
   * throws other than a poison. */
  lowerRecorded(name: string, events: UnitEvents): { fn: IrFunction | null; poisoned: boolean };
  /** Keeps a unit's function. */
  store(name: string, fn: IrFunction | null): void;
  /** Statement totals, and the count of diagnostics and skipped functions. */
  statementCounts(): { total: number; failed: number; other: number };
  /** Whether `event` names something this process holds. */
  resolves(event: JournalEvent): boolean;
  /** Keeps a unit's function from its record and makes the record's events
   * again, under the unit's generic demand owner and declared-order
   * priority. */
  keep(name: string, fn: IrFunction | null, events: readonly JournalEvent[]): void;
}

/** Whether reachable emit records its units (SCRIPTC_LOWER_JOURNAL=serial,
 * or a SCRIPTC_LOWER_JOURNAL_DUMP directory). */
export function journalMode(): "serial" | "off" {
  return process.env["SCRIPTC_LOWER_JOURNAL"] === "serial" || journalDump() !== null
    ? "serial"
    : "off";
}

/** The directory recorded waves write their records to
 * (SCRIPTC_LOWER_JOURNAL_DUMP), or null. */
export function journalDump(): string | null {
  const dir = process.env["SCRIPTC_LOWER_JOURNAL_DUMP"];
  return dir === undefined || dir === "" ? null : dir;
}

/** Appends `lines` to `dir`/records.jsonl. */
export function writeRecords(dir: string, lines: readonly string[]): void {
  if (lines.length === 0) return;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "records.jsonl");
  appendFileSync(path, `${lines.join("\n")}\n`);
  invalidateTrackedPath(path);
}

/** What a build's recorded waves did (SCRIPTC_TIMING). */
export interface WaveStats {
  waves: number;
  units: number;
  /** Units whose record stands for them. */
  recorded: number;
  /** Units without a record. */
  unrecorded: number;
  /** Per table, field or check, the units it left without a record. */
  reasons: Record<string, number>;
  /** Units whose stored record applied in place of lowering them
   * (unit-reuse.ts). */
  applied: number;
  /** Time taking and checking the tables' contents, finding stored records,
   * applying them, and lowering and recording units, in milliseconds. */
  holdMs: number;
  storedMs: number;
  applyMs: number;
  recordMs: number;
  /** Of recordMs, the time the units' lowering took, and the time a
   * recorded unit's results took to be replaced by its record's. */
  lowerMs: number;
  replaceMs: number;
}

export function waveStats(): WaveStats {
  return {
    waves: 0,
    units: 0,
    recorded: 0,
    unrecorded: 0,
    reasons: {},
    applied: 0,
    holdMs: 0,
    storedMs: 0,
    applyMs: 0,
    recordMs: 0,
    lowerMs: 0,
    replaceMs: 0,
  };
}

/** A wave's use of the records an earlier build stored (unit-reuse.ts). */
/** A record an earlier build stored, with its function, which the store
 * can keep apart from the record (`record.fn` is null then). */
export interface StoredRecord {
  readonly record: UnitRecord;
  fn(): IrFunction | null;
}

export interface WaveReuse {
  /** The stored record of `name`, when the unit can apply it. */
  stored(name: string): StoredRecord | null;
  /** Whether units with a stored record lower and are checked against it
   * instead (SCRIPTC_INCR_VERIFY=1). */
  readonly verify: boolean;
  /** Checks the record a unit lowered to against its stored one, whose
   * entries the tables did not hold yet at the unit's turn are `pending`. */
  check(
    name: string,
    stored: StoredRecord,
    pending: Readonly<Record<string, readonly string[]>>,
    unit: RecordedUnit,
  ): void;
  /** Notes the record a unit lowered to, with the files its binary
   * function names (RecordedUnit.files), or the stored record it applied
   * (`files` null). */
  note(
    name: string,
    record: UnitRecord | null,
    applied: boolean,
    files: readonly string[] | null,
  ): void;
}

/** What lowering one unit with its events recording produced. */
export interface RecordedUnit {
  /** The unit's record, or null when the unit has none. */
  readonly record: UnitRecord | null;
  /** Why the unit has no record. */
  readonly reasons: readonly string[];
  /** The function lowering made. */
  readonly fn: IrFunction | null;
  /** Each table's size before the unit. */
  readonly before: readonly number[];
  /** The time the unit's lowering took. */
  readonly lowerMs: number;
  /** The files the fields named `file` in the record's function hold, when
   * the function is binary. */
  readonly files: readonly string[] | null;
}

/** Lowers `name` with its events recording, and makes its record. The unit
 * has a record when every table that grew is appendable and holds the
 * entries it held before, every field is as it was or a flag that was set,
 * statement totals grew by the recorded statements alone, no diagnostic was
 * emitted, every event resolves and the function encodes. */
export function recordUnit(
  host: WaveHost,
  name: string,
  contents: readonly (HeldContents | null)[] | null = null,
): RecordedUnit {
  const tables = host.tables;
  const before = tables.map((table) => table.size());
  // Outside a recorded wave, the unit's own snapshot of the tables' content.
  const own =
    contents === null
      ? tables.map((table) => (table.contents === undefined ? null : table.contents()))
      : null;
  const marks = host.scalars.map((scalar) => scalar.mark());
  const counts = host.statementCounts();
  const recorder = new UnitEvents();
  const lowering = performance.now();
  const { fn, poisoned } = host.lowerRecorded(name, recorder);
  const lowerMs = performance.now() - lowering;
  const reasons: string[] = [];
  const grown: number[] = [];
  tables.forEach((table, index) => {
    if (table.size() === before[index]) return;
    const blocked = table.blocked?.(before[index]!) ?? null;
    if (blocked !== null) reasons.push(`${table.name}:${blocked}`);
    else if (table.entries === undefined) reasons.push(table.name);
    else grown.push(index);
  });
  const events = [...recorder.events];
  host.scalars.forEach((scalar, index) => {
    const change = marks[index]!.change();
    if (change === "set") events.push({ kind: "flag", name: scalar.name, detail: null, index: 0 });
    else if (change === "changed") reasons.push(scalar.name);
  });
  let statements = 0;
  let failed = 0;
  for (const event of events) {
    if (event.kind === "statement") statements++;
    else if (event.kind === "failedStatement") failed++;
    if (!host.resolves(event)) reasons.push(`event:${event.kind}`);
  }
  const now = host.statementCounts();
  if (now.total - counts.total !== statements || now.failed - counts.failed !== failed)
    reasons.push("statements");
  if (now.other !== counts.other) reasons.push("diagnostics");
  const encoded = fn === null ? null : encodeRecordFunction(fn);
  if (fn !== null && encoded === null) reasons.push("encoding");
  const added: Record<string, readonly string[]> = {};
  if (reasons.length === 0)
    for (const index of grown) {
      const table = tables[index]!;
      const entries = table.entries!(before[index]!);
      if (entries === null) reasons.push(`${table.name}:encoding`);
      else added[table.name] = entries;
    }
  // A unit uses the entries its IR and new entries name: it reads them, and
  // a unit that changes one in place changes one it names.
  const texts: string[] = [];
  if (typeof encoded?.fn === "string") texts.push(encoded.fn);
  for (const index of grown) {
    const table = tables[index]!;
    const entries = added[table.name] ?? table.entries!(before[index]!);
    if (entries !== null) for (const entry of entries) texts.push(entry);
  }
  // A unit names every entry it writes: the ones its function shows, and the
  // ones it changed in place (UnitEvents.touch), which a function cannot.
  const names = quotedStrings(texts);
  if (encoded?.strings != null) namedStrings(encoded.strings, names);
  for (const touched of recorder.touched) names.add(touched);
  if (own !== null) {
    if (reasons.length === 0)
      tables.forEach((table, index) => {
        if ((own[index] ?? null)?.changed() != null) reasons.push(`${table.name}:changed`);
      });
  } else if (contents !== null) {
    // A unit with a record must leave the entries it names as they were; a
    // unit without one keeps its changes.
    if (reasons.length === 0)
      tables.forEach((table, index) => {
        if ((contents[index] ?? null)?.changedAmong(names) != null)
          reasons.push(`${table.name}:changed`);
      });
    if (reasons.length > 0) for (const held of contents) held?.refresh(names);
    for (const held of contents) held?.extend();
  }
  const reads: Record<string, (readonly [string, string])[]> = {};
  if (reasons.length === 0)
    tables.forEach((table, index) => {
      if (table.digest === undefined) return;
      const read: (readonly [string, string])[] = [];
      for (const key of names) {
        const digest = table.digest(key, before[index]!);
        if (digest !== null) read.push([key, digest]);
      }
      if (read.length > 0) reads[table.name] = read;
    });
  if (reasons.length > 0) return { record: null, reasons, fn, before, lowerMs, files: null };
  return {
    record: {
      name,
      fn: encoded?.fn ?? null,
      poisoned,
      events,
      tables: added,
      reads,
      census: host.computedEnvironmentWrite(),
    },
    reasons,
    fn,
    before,
    lowerMs,
    files: encoded?.files ?? null,
  };
}

/** Lowers `wave` with every unit recorded. Without `reuse`, a unit with a
 * record keeps the results its record carries: the entries it added are
 * taken out of their tables and added again from the record, and its
 * function is the one decoded from the record. Otherwise, and for a unit
 * without a record, a unit keeps what lowering made.
 * Throws an InternalCompilerError when a unit changed the content of an
 * entry a table held when the unit started (JournalTable.contents), which
 * no record carries.
 * `lines`, when given, receives each unit's record as a JSON line. A unit
 * whose stored record `reuse` gives applies it, and lowers when it does not
 * apply. With `held`, the wave continues the content the waves before it
 * left (HeldTables), and the check waits for HeldTables.check. */
export function lowerWaveRecorded(
  host: WaveHost,
  wave: readonly string[],
  stats: WaveStats,
  lines: string[] | null = null,
  reuse: WaveReuse | null = null,
  held: HeldTables | null = null,
): void {
  stats.waves++;
  const tables = host.tables;
  const contents = held ?? new HeldTables(tables, stats);
  let started = 0;
  for (const name of wave) {
    started = performance.now();
    let stored = reuse?.stored(name) ?? null;
    stats.storedMs += performance.now() - started;
    let pending: Readonly<Record<string, readonly string[]>> = {};
    if (stored !== null && reuse!.verify) {
      // Verify mode lowers the units whose stored record would apply and
      // checks the record they lower to.
      if (recordApplies(host, stored.record).length === 0)
        pending = pendingEntries(host, stored.record);
      else stored = null;
    } else if (stored !== null) {
      started = performance.now();
      const reasons = applyRecord(host, stored.record, stored.fn);
      stats.applyMs += performance.now() - started;
      if (reasons.length === 0) {
        stats.units++;
        stats.recorded++;
        stats.applied++;
        contents.extendTaken();
        lines?.push(recordLine(stored.record, true));
        reuse!.note(name, stored.record, true, null);
        continue;
      }
      for (const reason of reasons)
        stats.reasons[`stored:${reason}`] = (stats.reasons[`stored:${reason}`] ?? 0) + 1;
    }
    started = performance.now();
    const unit = recordUnit(host, name, contents.take());
    stats.recordMs += performance.now() - started;
    stats.lowerMs += unit.lowerMs;
    stats.units++;
    const record = unit.record;
    if (record === null) {
      lines?.push(JSON.stringify({ name, reasons: unit.reasons }));
      stats.unrecorded++;
      for (const reason of unit.reasons) stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
      host.store(name, unit.fn);
      if (stored !== null && reuse!.verify) reuse!.check(name, stored, pending, unit);
      reuse?.note(name, null, false, null);
      continue;
    }
    lines?.push(recordLine(record));
    stats.recorded++;
    // The serial mode replaces a unit's results by its record's, so that the
    // build's output is what applying the records gives. Reuse keeps what
    // lowering made: its records apply in later builds, which verify mode
    // and the edit-sequence tests check.
    let fn = unit.fn;
    if (reuse === null) {
      const replacing = performance.now();
      tables.forEach((table, index) => {
        const entries = record.tables[table.name];
        if (entries === undefined) return;
        table.truncate!(unit.before[index]!);
        table.apply!(entries);
      });
      fn = record.fn === null ? null : decodeRecordFunction(record.fn);
      stats.replaceMs += performance.now() - replacing;
    }
    host.store(name, fn);
    // The record's function replaced what lowering made; a table whose
    // entries name its nodes attaches them to it (JournalTable.attach).
    for (const table of tables) table.attach?.();
    if (stored !== null && reuse!.verify) reuse!.check(name, stored, pending, unit);
    reuse?.note(name, record, false, unit.files);
  }
  if (held === null) contents.check();
}

/** The content of the tables' entries that recorded units start from
 * (JournalTable.contents): units keep the content of the entries the
 * tables held when they started, since a record carries a unit's new
 * entries, not changes to others. Applying a stored record only adds
 * entries, so the content is taken when the first unit lowers, and not at
 * all when none does. Consecutive waves with nothing but checker prefetches
 * between them share one: the content a wave leaves, as the check finds it,
 * is the content the next one starts with. */
export class HeldTables {
  private contents: (HeldContents | null)[] | null = null;

  constructor(
    private readonly tables: readonly JournalTable[],
    private readonly stats: WaveStats,
  ) {}

  /** The held content, taken now when it was not yet. */
  take(): (HeldContents | null)[] {
    if (this.contents === null) {
      const taken = performance.now();
      this.contents = this.tables.map((table) =>
        table.contents === undefined ? null : table.contents(),
      );
      this.stats.holdMs += performance.now() - taken;
    }
    return this.contents;
  }

  /** Adds the entries past the held ones, when the content is taken. */
  extendTaken(): void {
    if (this.contents !== null) for (const entry of this.contents) entry?.extend();
  }

  /** Throws an InternalCompilerError when an entry a table held changed in
   * place since the content was taken, other than by the units that keep
   * their changes (HeldContents.refresh). */
  check(): void {
    const contents = this.contents;
    if (contents === null) return;
    const started = performance.now();
    this.tables.forEach((table, index) => {
      const key = contents[index]?.changed() ?? null;
      if (key !== null)
        throw new InternalCompilerError(
          `a unit changed ${table.name} entry ${key} in place without naming it, which no unit record carries`,
        );
    });
    this.stats.holdMs += performance.now() - started;
  }
}

/** Applies `record` in place of lowering its unit, at the unit's turn, or
 * returns why the unit has to lower instead. A record applies when every
 * entry it adds agrees with what the tables hold, it names only known
 * tables, every event resolves and every entry it reads is held with the
 * same content. Applying adds its entries, keeps its function (`stored`'s,
 * when the store keeps it apart from the record) and makes its events
 * again. */
export function applyRecord(
  host: WaveHost,
  record: UnitRecord,
  stored?: () => IrFunction | null,
): string[] {
  const reasons = recordApplies(host, record);
  if (reasons.length > 0) return reasons;
  for (const table of host.tables) {
    const entries = record.tables[table.name];
    if (entries !== undefined) table.apply!(entries);
  }
  const fn = record.poisoned
    ? null
    : stored !== undefined
      ? stored()
      : record.fn === null
        ? null
        : decodeRecordFunction(record.fn);
  host.keep(record.name, fn, record.events);
  // A table whose entries name nodes of the functions this build keeps
  // attaches them once they are kept (JournalTable.attach).
  for (const table of host.tables) table.attach?.();
  return [];
}

/** The entries `record` adds that the tables do not hold yet, by table
 * name: what applying it would add at its unit's turn. */
export function pendingEntries(
  host: WaveHost,
  record: UnitRecord,
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const table of host.tables) {
    const entries = record.tables[table.name];
    if (entries === undefined) continue;
    const pending = entries.filter((entry) => table.holds?.(entry) !== true);
    if (pending.length > 0) out[table.name] = pending;
  }
  return out;
}

/** Why `record` does not apply at its unit's turn (applyRecord), or no
 * reasons when it does. */
export function recordApplies(host: WaveHost, record: UnitRecord): string[] {
  const tables = host.tables;
  for (const table of tables) {
    const entries = record.tables[table.name];
    if (entries === undefined) continue;
    if (table.agrees === undefined || table.apply === undefined || !table.agrees(entries))
      return [`disagrees:${table.name}`];
  }
  for (const table of Object.keys(record.tables))
    if (!tables.some((held) => held.name === table)) return [`unknown table:${table}`];
  for (const event of record.events) if (!host.resolves(event)) return [`event:${event.kind}`];
  for (const table of tables) {
    const reads = record.reads[table.name];
    if (reads === undefined) continue;
    if (table.digest === undefined) return [`unknown read:${table.name}`];
    const size = table.size();
    for (const [key, digest] of reads)
      if (table.digest(key, size) !== digest) return [`read:${table.name}`];
  }
  for (const table of Object.keys(record.reads))
    if (!tables.some((held) => held.name === table)) return [`unknown read:${table}`];
  return [];
}

/** The content of a keyed table's entries (JournalTable.contents): each
 * entry's content (`text`: its encoded value, or the value itself when it
 * is a string or a number), and the order of the keys, since a table only
 * adds entries at the end. An entry is found by its key, or by the name its
 * value holds (`valueName`): a unit names the helper it got, not the key it
 * was looked up by. `text` answers undefined for a key the table does not
 * hold. */
function keyedContents(
  size: () => number,
  keys: () => Iterable<string>,
  text: (key: string) => string | number | null | undefined,
  valueName: (key: string) => string | null,
): HeldContents {
  const texts = new Map<string, string | number | null>();
  let order: string[] = [];
  const byName = new Map<string, string>();
  const differs = (key: string): boolean => !Object.is(text(key), texts.get(key));
  const keyOf = (name: string): string | undefined => (texts.has(name) ? name : byName.get(name));
  const held: HeldContents = {
    extend: () => {
      if (texts.size >= size()) return;
      for (const key of keys()) {
        if (texts.has(key)) continue;
        texts.set(key, text(key) ?? null);
        order.push(key);
        const named = valueName(key);
        if (named !== null) byName.set(named, key);
      }
    },
    changed: () => {
      let index = 0;
      for (const key of keys()) {
        if (index >= order.length) break;
        if (key !== order[index]) return order[index]!;
        index++;
      }
      if (index < order.length) return order[index]!;
      for (const key of order) if (differs(key)) return key;
      return null;
    },
    changedAmong: (names) => {
      for (const name of names) {
        const key = keyOf(name);
        if (key !== undefined && differs(key)) return key;
      }
      return null;
    },
    refresh: (names) => {
      for (const name of names) {
        const key = keyOf(name);
        if (key === undefined) continue;
        const now = text(key);
        if (now !== undefined) texts.set(key, now);
        else {
          texts.delete(key);
          order = order.filter((held) => held !== key);
        }
      }
    },
  };
  held.extend();
  return held;
}

/** An appendable table over a Map from strings to strings, such as helper
 * names by key. */
export function mapTable(name: string, map: Map<string, string>): JournalTable {
  return codecTable(
    name,
    map,
    (value) => JSON.stringify(value),
    (text) => JSON.parse(text) as string,
    (value) => value,
    (value) => value,
  );
}

/** An appendable table over a Map from strings to numbers. */
export function countTable(name: string, map: Map<string, number>): JournalTable {
  return codecTable(
    name,
    map,
    (value) => String(value),
    (text) => Number(text),
    null,
    (value) => value,
  );
}

/** An appendable table over a Map from strings to IR data, encoded as
 * JSON. JSON writes a number that is not finite as null, so a value whose
 * encoding holds a null does not encode. */
export function irDataTable<V>(name: string, map: Map<string, V>): JournalTable {
  return codecTable(
    name,
    map,
    (value) => {
      const text = JSON.stringify(value);
      return /[:,[]null\b/.test(text) ? null : text;
    },
    (text) => JSON.parse(text) as V,
  );
}

/** An appendable table over a Map from strings to values that `encode`
 * writes, or answers null for, and `decode` reads back. An entry is its key
 * as a JSON string, a line break and its value: a JSON string holds no line
 * break. A value that does not encode leaves its unit without a record.
 * `content` is what held contents compare (JournalTable.contents): the
 * encoding, or the value itself for a table of strings or numbers, which
 * only change by being replaced. */
export function codecTable<V>(
  name: string,
  map: Map<string, V>,
  encode: (value: V) => string | null,
  decode: (text: string) => V,
  nameOf: ((value: V) => string) | null = null,
  content: (value: V) => string | number | null = encode,
): JournalTable {
  return {
    name,
    size: () => map.size,
    entries: (from) => {
      const out: string[] = [];
      let index = 0;
      for (const [key, value] of map) {
        if (index++ < from) continue;
        const text = encode(value);
        if (text === null) return null;
        out.push(`${JSON.stringify(key)}\n${text}`);
      }
      return out;
    },
    agrees: (entries) =>
      entries.every((entry) => {
        const split = entry.indexOf("\n");
        const held = map.get(JSON.parse(entry.slice(0, split)) as string);
        return held === undefined || encode(held) === entry.slice(split + 1);
      }),
    holds: (entry) => map.has(JSON.parse(entry.slice(0, entry.indexOf("\n"))) as string),
    apply: (entries) => {
      for (const entry of entries) {
        const split = entry.indexOf("\n");
        const key = JSON.parse(entry.slice(0, split)) as string;
        if (!map.has(key)) map.set(key, decode(entry.slice(split + 1)));
      }
    },
    truncate: (from) => {
      const keys = [...map.keys()].slice(from);
      for (const key of keys) map.delete(key);
    },
    contents: () =>
      keyedContents(
        () => map.size,
        () => map.keys(),
        (key) => {
          const value = map.get(key);
          return value === undefined ? undefined : content(value);
        },
        (key) => {
          const value = map.get(key);
          return value === undefined || nameOf === null ? null : nameOf(value);
        },
      ),
  };
}

/** An appendable table over a Set of strings. */
export function setTable(name: string, set: Set<string>): JournalTable {
  return {
    name,
    size: () => set.size,
    entries: (from) => [...set].slice(from),
    agrees: () => true,
    holds: (entry) => set.has(entry),
    apply: (entries) => {
      for (const entry of entries) set.add(entry);
    },
    truncate: (from) => {
      const entries = [...set].slice(from);
      for (const entry of entries) set.delete(entry);
    },
    contents: () =>
      keyedContents(
        () => set.size,
        () => set.keys(),
        (key) => (set.has(key) ? "" : undefined),
        () => null,
      ),
  };
}

/** An appendable list of functions this process holds one of per name. A
 * function whose name the list already holds is the same function, made by
 * an earlier unit. `changed` runs after the list changes, for indexes over
 * it. */
export function functionTable(
  name: string,
  functions: IrFunction[],
  has: (name: string) => boolean,
  changed: () => void = () => {},
): JournalTable {
  // The position of each function by name, for the functions indexed so far.
  let indexes = new Map<string, number>();
  let indexed = 0;
  const lookup = (key: string): number | undefined => {
    for (; indexed < functions.length; indexed++) indexes.set(functions[indexed]!.name, indexed);
    const index = indexes.get(key);
    return index !== undefined && functions[index]?.name === key ? index : undefined;
  };
  const indexOf = (key: string): number | undefined => {
    if (indexed > functions.length) {
      indexes = new Map();
      indexed = 0;
    }
    const index = lookup(key);
    if (index !== undefined || !has(key)) return index;
    // A list that was cut and grown again holds other functions at the
    // positions indexed before.
    indexes = new Map();
    indexed = 0;
    return lookup(key);
  };
  return {
    name,
    size: () => functions.length,
    digest: (key, before) => {
      if (!has(key)) return null;
      const index = indexOf(key);
      if (index === undefined || index >= before) return null;
      const text = encodeUnitFunction(functions[index]!);
      return text === null ? null : contentDigest(text);
    },
    entries: (from) => {
      const out: string[] = [];
      for (const fn of functions.slice(from)) {
        const text = encodeUnitFunction(fn);
        if (text === null) return null;
        out.push(text);
      }
      return out;
    },
    agrees: (entries) =>
      entries.every((entry) => {
        const fn = decodeUnitFunction(entry);
        if (!has(fn.name)) return true;
        const index = indexOf(fn.name);
        return index !== undefined && encodeUnitFunction(functions[index]!) === entry;
      }),
    holds: (entry) => has(decodeUnitFunction(entry).name),
    apply: (entries) => {
      for (const entry of entries) {
        const fn = decodeUnitFunction(entry);
        if (!has(fn.name)) functions.push(fn);
      }
      changed();
    },
    truncate: (from) => {
      while (functions.length > from) functions.pop();
      changed();
    },
    // Held functions are their content digests (heldFunction).
    contents: () => {
      const texts: (string | null)[] = [];
      const indexes = new Map<string, number>();
      const differs = (index: number): boolean =>
        index < functions.length && heldFunction(functions[index]!) !== texts[index];
      const held: HeldContents = {
        extend: () => {
          for (let index = texts.length; index < functions.length; index++) {
            const fn = functions[index]!;
            texts.push(heldFunction(fn));
            indexes.set(fn.name, index);
          }
        },
        changed: () => {
          for (let index = 0; index < texts.length; index++)
            if (differs(index)) return functions[index]!.name;
          return null;
        },
        changedAmong: (keys) => {
          for (const key of keys) {
            const index = indexes.get(key);
            if (index !== undefined && differs(index)) return key;
          }
          return null;
        },
        refresh: (keys) => {
          for (const key of keys) {
            const index = indexes.get(key);
            if (index !== undefined && index < functions.length)
              texts[index] = heldFunction(functions[index]!);
          }
        },
      };
      held.extend();
      return held;
    },
  };
}

/** The content a function table holds of `fn` (HeldContents): its digest
 * (functionDigest), or its entry encoding when the binary encoder cannot
 * write it. */
function heldFunction(fn: IrFunction): string | null {
  try {
    return functionDigest(fn);
  } catch {
    return encodeUnitFunction(fn);
  }
}

/** A table whose growth leaves the unit without a record. */
export function checkedTable(name: string, size: () => number): JournalTable {
  return { name, size };
}
