import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// A call whose declared function returns the same const record literal
// answers that record's receiver-free function fields, so the caller's width
// copy adapts them without a dynamic receiver under --strict.
test("a call's returned record carries receiver-free field provenance", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-record-width-call-result.ts"),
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
