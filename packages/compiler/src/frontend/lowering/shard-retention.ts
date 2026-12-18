/* Sharded retention of reachable-emit units (LowerOptions.shards).
 *
 * Reachable emit has two jobs: it discovers which units the program reaches
 * (lowering each body, which fires the edges to the next ones) and it
 * retains each unit's IR. Discovery order is the worklist's; retention does
 * not have to share it. With `shards` > 1 every unit's function goes to the
 * shard its declaration order assigns, and the merge walks the unit order
 * and takes each unit's function from its shard — the list the single pass
 * would have kept.
 *
 * Ids are not renumbered by the merge: every id in the IR is a function of
 * what it names, not of when it was first seen. Record shapes and unions are
 * keyed by their canonical content (ShapeRegistry.intern and its union
 * counterpart use keyedHelperName, a hash of the canonical key), globals and
 * functions are named, and lifted function names are keyed by their unit and
 * source position (Lowerer.closureName). moduleArtifacts sorts records and
 * unions by id, so the module an ordered merge builds is the module one
 * pass builds. The gate that checks this is scripts/sharded-lowering.mjs;
 * the unit tests beside recorded-lowering.test.ts run it over programs whose
 * units lift closures, register class expressions and grow every kind of
 * retained table.
 */
import { InternalCompilerError } from "../../errors.js";
import type { IrFunction } from "../../ir/ir.js";

/** One retained unit, as the merge replays it. */
export interface RetainedUnit {
  /** The unit's declared order; the merge key. */
  readonly order: number;
  /** The shard that retained it. */
  readonly shard: number;
  readonly name: string;
  readonly fn: IrFunction;
}

/** What a sharded pass retained (SCRIPTC_TIMING). */
export interface ShardStats {
  shards: number;
  units: number;
  perShard: number[];
}

/** The units one sharded pass retained, by shard, plus the merge that
 * reassembles them in the serial pass's unit order. */
export class ShardRetention {
  private readonly byShard: Map<string, RetainedUnit>[];
  private readonly orderOf: (name: string) => number;

  constructor(
    readonly count: number,
    orderOf: (name: string) => number,
  ) {
    if (!Number.isInteger(count) || count < 1)
      throw new InternalCompilerError(
        `LowerOptions.shards must be a positive integer, not ${count}`,
      );
    this.orderOf = orderOf;
    const byShard: Map<string, RetainedUnit>[] = [];
    for (let index = 0; index < count; index++) byShard.push(new Map<string, RetainedUnit>());
    this.byShard = byShard;
  }

  /** Keeps `name`'s function in the shard its unit order assigns. A unit
   * lowered again (a record applied and then rebuilt) replaces its entry,
   * as the single map does. */
  retain(name: string, fn: IrFunction): void {
    const order = this.orderOf(name);
    const shard = order % this.count;
    this.byShard[shard]!.set(name, { order, shard, name, fn });
  }

  /** Every retained unit, in unit order: the shards' IR merged. A unit is
   * assigned to exactly one shard (its order decides), so the merged list
   * holds each name once. */
  merge(): RetainedUnit[] {
    const units: RetainedUnit[] = [];
    for (const shard of this.byShard) for (const unit of shard.values()) units.push(unit);
    units.sort((left, right) => left.order - right.order);
    for (let index = 1; index < units.length; index++)
      if (units[index - 1]!.order === units[index]!.order)
        throw new InternalCompilerError(
          `two units claim declaration order ${units[index]!.order}: ${units[index - 1]!.name} and ${units[index]!.name}`,
        );
    return units;
  }

  stats(): ShardStats {
    return {
      shards: this.count,
      units: this.byShard.reduce((sum, shard) => sum + shard.size, 0),
      perShard: this.byShard.map((shard) => shard.size),
    };
  }
}

/** The number of unit shards a pass retains. `configured` is
 * LowerOptions.shards; SCRIPTC_LOWER_SHARDS lets the standalone gate run
 * without an API caller. */
export function shardCountOf(configured: number | undefined): number {
  if (configured !== undefined) {
    if (!Number.isInteger(configured) || configured < 1 || configured > 64)
      throw new InternalCompilerError(
        `LowerOptions.shards must be an integer from 1 to 64, not ${configured}`,
      );
    return configured;
  }
  const raw = process.env["SCRIPTC_LOWER_SHARDS"];
  if (raw === undefined || raw === "") return 1;
  const count = Number.parseInt(raw, 10);
  if (!/^\d+$/.test(raw) || !Number.isInteger(count) || count < 1 || count > 64)
    throw new InternalCompilerError(
      `SCRIPTC_LOWER_SHARDS must be an integer from 1 to 64, not ${JSON.stringify(raw)}`,
    );
  return count;
}
