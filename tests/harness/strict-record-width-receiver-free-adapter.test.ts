import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// A record width copy converts a function field's signature per call. When
// the field's value is a declared function that never reads `this`, the
// adapter calls it without a dynamic receiver and stays static under
// --strict (SC6107 named %fn.adapt...impl at the conversion before).
test("a record width copy adapts a receiver-free function field statically", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-record-width-receiver-free-adapter.ts"),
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
