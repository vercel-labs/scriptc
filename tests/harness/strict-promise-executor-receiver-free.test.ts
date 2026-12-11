import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// The Promise constructor calls its executor's resolve and reject as plain
// functions. An adapter that stores one at a narrower signature calls it
// without a dynamic receiver and stays static under --strict (SC6107 named
// the adapter at the store before).
test("a Promise executor callback adapts without a dynamic receiver", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-promise-executor-receiver-free.ts"),
    {
      strict: true,
      explainDynamic: true,
    },
  );
  expect(coverage.diagnostics.filter((d) => d.code === "SC6107")).toEqual([]);
  expect(coverage.dynamicSlots ?? []).toEqual([]);
  expect(coverage.tiers?.dynamicFunctions ?? []).toEqual([]);
  expect(coverage.tiers?.statementsDynamic ?? 0).toBe(0);
  expect(coverage.preflightFailed).toBe(false);
});
