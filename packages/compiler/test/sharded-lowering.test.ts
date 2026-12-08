import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";
import { ShardRetention } from "../src/frontend/lowering/shard-retention.js";
import { verifyProducerUnits } from "../src/frontend/lowering/sharded-build.js";
import type { UnitRecord } from "../src/frontend/lowering/unit-journal.js";
import type { IrFunction } from "../src/ir/ir.js";

// Programs whose units lift closures, register class expressions, demand
// generic instances and grow every kind of retained table.
const PROGRAMS = [
  "1003-json-parse-unions.ts",
  "1200-regex-test-basics.ts",
  "1631-inspect-arrays.ts",
  "4900-console-instances.ts",
  "5047-generator-delegation-iterables-typed.ts",
  "5390-interface-loop-element-lifetimes.ts",
  "6496-key-order-built-and-parsed.ts",
  "6916-index-record-spread-overrides.ts",
  "class-computed-key-descriptors.ts",
];

async function lower(program: string, dir: string, label: string): Promise<string> {
  const entry = join(import.meta.dirname, "../../../tests/corpus", program);
  const outPath = join(dir, `${program}.${label}.ir.json`);
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFile(outPath, "utf8");
}

afterEach(() => {
  delete process.env["SCRIPTC_LOWER_SHARDS"];
});

test("sharded lowering builds the IR single-pass lowering builds", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-sharded-lowering-"));
  try {
    for (const program of PROGRAMS) {
      delete process.env["SCRIPTC_LOWER_SHARDS"];
      const plain = await lower(program, dir, "plain");
      for (const shards of [2, 4]) {
        process.env["SCRIPTC_LOWER_SHARDS"] = String(shards);
        const sharded = await lower(program, dir, `shards-${shards}`);
        expect(sharded, `${program} in ${shards} shards`).toBe(plain);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 600_000);

test("the merge takes each shard's units in unit order", () => {
  const orders = new Map([
    ["%init.0", 0],
    ["f", 1],
    ["%C.constructor", 2],
    ["%C.m", 3],
    ["g", 4],
  ]);
  const retention = new ShardRetention(4, (name) => orders.get(name)!);
  const functionOf = (name: string) => ({ name }) as IrFunction;
  // Retain out of order: the shards hold them; the merge is the unit order.
  for (const name of ["g", "%C.m", "%init.0", "%C.constructor", "f"])
    retention.retain(name, functionOf(name));
  expect(retention.merge().map((unit) => unit.name)).toEqual([...orders.keys()]);
  expect(retention.merge().map((unit) => unit.shard)).toEqual([0, 1, 2, 3, 0]);
  expect(retention.stats()).toEqual({ shards: 4, units: 5, perShard: [2, 1, 1, 1] });
});

test("a sharded pass refuses two units with one declaration order", () => {
  const retention = new ShardRetention(2, () => 0);
  const fn = { name: "f" } as IrFunction;
  retention.retain("f", fn);
  retention.retain("g", fn);
  expect(() => retention.merge()).toThrow(/two units claim declaration order 0/);
});

test("a shard count below one is refused", () => {
  expect(() => new ShardRetention(0, () => 0)).toThrow(/positive integer/);
});

/** A minimal unit record with `fn` as its function text. */
function unitRecord(name: string, fn: string): UnitRecord {
  return { name, fn, poisoned: false, events: [], tables: {}, reads: {} };
}

test("the producer check compares a recorded unit's record", () => {
  const own = new Set(["a"]);
  const planRecords = new Map([["a", unitRecord("a", "plan")]]);
  const planFunctions = new Map<string, string>();
  expect(
    verifyProducerUnits({
      shard: 0,
      own,
      planRecords,
      madeRecords: new Map([["a", unitRecord("a", "plan")]]),
      planFunctions,
    }),
  ).toBe(1);
  expect(() =>
    verifyProducerUnits({
      shard: 0,
      own,
      planRecords,
      madeRecords: new Map([["a", unitRecord("a", "corrupted")]]),
      planFunctions,
    }),
  ).toThrow(/lowered unit a differently from the plan/);
});

test("the producer check fails closed when a recorded unit made no record", () => {
  expect(() =>
    verifyProducerUnits({
      shard: 0,
      own: new Set(["a"]),
      planRecords: new Map([["a", unitRecord("a", "plan")]]),
      madeRecords: new Map(),
      planFunctions: new Map(),
    }),
  ).toThrow(/made no record for unit a/);
});

test("the producer check fails closed when it compares nothing", () => {
  expect(() =>
    verifyProducerUnits({
      shard: 0,
      own: new Set(["a"]),
      planRecords: new Map(),
      madeRecords: new Map(),
      planFunctions: new Map(),
    }),
  ).toThrow(/no unit to compare/);
});
