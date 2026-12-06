/* Sharded builds over per-unit records (LowerOptions.shards).
 *
 * A sharded build runs the program several times and moves only unit
 * records between the builds:
 *
 * 1. The PLAN build lowers the program once and keeps every unit's record
 *    (unit-journal.ts) in memory, with the reached units in unit order.
 *
 * 2. One PRODUCER build per shard applies the plan's records for every
 *    other unit and lowers the shard's own units (LowerOptions.reuseOwn),
 *    keeping the records the shard made (LowerOptions.recordSink). A
 *    producer therefore lowers its units in a build that never lowers
 *    another shard's units, reading the state the records leave at each
 *    unit's turn. Record-less units lower in the producer too, because
 *    their effects are what the following units read. Each own unit's IR is
 *    digested and compared with the plan's unit.
 *
 * 3. The MERGE build applies the producers' records — not the plan's —
 *    lowers the units without records, and runs the post-worklist passes
 *    once over the merged functions.
 *
 * Ids need no remapping between the builds: record and union ids are
 * hashes of their content, globals and functions are named, and lifted
 * function names are keyed by unit and source position (shard-retention.ts
 * notes the same for the in-pass retention path). The merge replays the
 * records in unit order. */
import { createHash } from "node:crypto";
import type * as ts from "../ts7/adapter.js";
import type { IrFunction, IrModule } from "../../ir/ir.js";
import { InternalCompilerError } from "../../errors.js";
import { lowerToIr, type LowerOptions, type LowerResult } from "./lowerer.js";
import { shardCountOf } from "./shard-retention.js";
import type { UnitRecord } from "./unit-journal.js";

/** The content digest of a lowered function. */
function functionDigest(fn: IrFunction): string {
  return createHash("sha256").update(JSON.stringify(fn)).digest("hex");
}

/** The content digest of a unit record: its function, table entries, events
 * and reads. The plan's record for a unit and a producer's record for it
 * must agree. */
function recordDigest(record: UnitRecord): string {
  const fn =
    record.fn === null
      ? null
      : typeof record.fn === "string"
        ? record.fn
        : Buffer.from(record.fn.buffer, record.fn.byteOffset, record.fn.byteLength).toString(
            "base64",
          );
  return createHash("sha256")
    .update(JSON.stringify({ ...record, fn }))
    .digest("hex");
}

/** The content digest of a module: its tables and its functions in order. */
function moduleDigest(mod: IrModule): string {
  const hash = createHash("sha256");
  const { functions, ...tables } = mod;
  hash.update(JSON.stringify(tables));
  for (const fn of functions) hash.update(fn.name).update("\0").update(functionDigest(fn));
  return hash.digest("hex");
}

/** Checks the units one producer lowered against the plan: a unit the plan
 * recorded must have made the same record, and a unit without a record must
 * have the same module function. FAILS CLOSED: a shard that reports no unit
 * to compare ends the build, because a check that compares nothing would
 * accept every mismatch. Returns the number of units compared. */
export function verifyProducerUnits(input: {
  shard: number;
  own: ReadonlySet<string>;
  planRecords: ReadonlyMap<string, UnitRecord>;
  madeRecords: ReadonlyMap<string, UnitRecord>;
  producedFunctions?: readonly IrFunction[] | undefined;
  planFunctions: ReadonlyMap<string, string>;
}): number {
  const functions = new Map((input.producedFunctions ?? []).map((fn) => [fn.name, fn]));
  let compared = 0;
  for (const name of input.own) {
    const planned = input.planRecords.get(name);
    if (planned !== undefined) {
      const made = input.madeRecords.get(name);
      if (made === undefined)
        throw new InternalCompilerError(
          `shard ${input.shard} made no record for unit ${name}, which the plan recorded; the unit records do not restore the state its lowering read`,
        );
      if (recordDigest(planned) !== recordDigest(made))
        throw new InternalCompilerError(
          `shard ${input.shard} lowered unit ${name} differently from the plan; the unit records do not restore the state its lowering read`,
        );
      compared++;
      continue;
    }
    const fn = functions.get(name);
    const plannedDigest = input.planFunctions.get(name);
    if (fn === undefined || plannedDigest === undefined) continue;
    if (plannedDigest !== functionDigest(fn))
      throw new InternalCompilerError(
        `shard ${input.shard} lowered unit ${name} differently from the plan; the unit records do not restore the state its lowering read`,
      );
    compared++;
  }
  if (compared === 0)
    throw new InternalCompilerError(
      `shard ${input.shard} reported no unit to compare; the producer check would accept every mismatch`,
    );
  return compared;
}

/** The options one of a sharded build's builds runs with: the single-pass
 * options, the records it reads and the sink it writes. */
function buildOptions(
  options: LowerOptions,
  role: {
    reuseOwn?: ReadonlySet<string>;
    recordSource?: ReadonlyMap<string, UnitRecord> | null;
    recordSink?: Map<string, UnitRecord> | null;
    unitOrderReport?: (names: readonly string[]) => void;
  },
): LowerOptions {
  return {
    ...options,
    shards: 1,
    unitStore: null,
    reuseOwn: role.reuseOwn,
    reuseReadOnly: undefined,
    recordSource: role.recordSource ?? null,
    recordSink: role.recordSink ?? null,
    unitOrderReport: role.unitOrderReport,
  };
}

/** Lowers `program` in unit shards and merges them (see the module comment).
 * `beforeBuild` restores any state a build mutates that the next build must
 * see as it was (the shape overlay). */
export function lowerSharded(
  program: ts.Program,
  entry: ts.SourceFile,
  moduleOrder: ts.SourceFile[],
  options: LowerOptions,
  beforeBuild?: (() => void) | undefined,
): LowerResult {
  const shards = shardCountOf(options.shards);
  if (shards <= 1) {
    beforeBuild?.();
    return lowerToIr(program, entry, moduleOrder, options);
  }
  // The single pass the sharded build must reproduce. It decides which
  // representation the program takes; the plan below runs with unit
  // records, which keeps the push-down pass from being replaced by a
  // stream pass, so a program that takes the stream pass falls back to
  // this build.
  beforeBuild?.();
  const baseline = lowerToIr(program, entry, moduleOrder, {
    ...options,
    shards: 1,
    unitStore: null,
    reuseOwn: undefined,
    reuseReadOnly: undefined,
    recordSource: null,
    recordSink: null,
    unitOrderReport: undefined,
  });
  const planRecords = new Map<string, UnitRecord>();
  let unitNames: readonly string[] = [];
  beforeBuild?.();
  const planned = lowerToIr(
    program,
    entry,
    moduleOrder,
    buildOptions(options, {
      recordSink: planRecords,
      unitOrderReport: (names) => {
        unitNames = names;
      },
    }),
  );
  // A failing program has no module to shard; its diagnostics are the
  // build's, as in the single pass.
  if (planned.module === null || baseline.module === null) return baseline;
  // The plan records the push-down pass, which is the build only where it
  // does not ask for the stream pass: a different module means the build
  // took another representation, and the single pass stands.
  const fallback =
    moduleDigest(planned.module) !== moduleDigest(baseline.module)
      ? "representation"
      : unitNames.length === 0
        ? "no-units"
        : null;
  if (fallback !== null) {
    if (process.env["SCRIPTC_TIMING"] === "1")
      process.stderr.write(
        `scriptc lowering ${JSON.stringify({ phase: "unit-shards", shards, units: unitNames.length, fallback })}\n`,
      );
    return baseline;
  }
  const wanted = new Set(unitNames);
  const planFunctions = new Map<string, string>();
  for (const fn of planned.loweredFunctions ?? [])
    if (wanted.has(fn.name)) planFunctions.set(fn.name, functionDigest(fn));
  const perShard = Array.from({ length: shards }, (_, index) => {
    let count = 0;
    unitNames.forEach((_, at) => {
      if (at % shards === index) count++;
    });
    return count;
  });
  // Producer builds: each shard lowers its units with every other unit's
  // plan record applied, and keeps the records it made.
  const producedRecords = new Map<string, UnitRecord>();
  for (let index = 0; index < shards; index++) {
    const own = new Set<string>();
    unitNames.forEach((name, at) => {
      if (at % shards === index) own.add(name);
    });
    if (own.size === 0) continue;
    beforeBuild?.();
    const sink = new Map<string, UnitRecord>();
    const produced = lowerToIr(
      program,
      entry,
      moduleOrder,
      buildOptions(options, { reuseOwn: own, recordSource: planRecords, recordSink: sink }),
    );
    for (const [name, record] of sink) producedRecords.set(name, record);
    // Every own unit is compared, with or without a record: changedUnits is
    // absent without a unit store, and keying the check on it skipped every
    // unit.
    verifyProducerUnits({
      shard: index,
      own,
      planRecords,
      madeRecords: sink,
      producedFunctions: produced.loweredFunctions,
      planFunctions,
    });
  }
  // The merge. The producers' records apply; record-less units lower here.
  beforeBuild?.();
  const merged = lowerToIr(
    program,
    entry,
    moduleOrder,
    buildOptions(options, { recordSource: producedRecords }),
  );
  if (process.env["SCRIPTC_TIMING"] === "1")
    process.stderr.write(
      `scriptc lowering ${JSON.stringify({ phase: "unit-shards", shards, units: unitNames.length, perShard, records: producedRecords.size })}\n`,
    );
  return merged;
}
