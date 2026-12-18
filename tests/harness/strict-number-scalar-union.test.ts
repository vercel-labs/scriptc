import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// Number() over a union of scalar arms (string, number, boolean, null,
// undefined) converts statically instead of through the checked-dynamic
// constructor.
test("Number() over scalar unions converts statically", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-number-scalar-union.ts"),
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
