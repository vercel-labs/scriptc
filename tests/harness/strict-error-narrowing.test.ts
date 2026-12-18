import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// A crash handler's `error instanceof Error ? error.message : String(error)`
// (and the if-guard spellings) compiles statically: the non-Error branch's
// ToString is a boundary, not a dynamic operation.
test("a crash handler's non-Error branch stringifies statically", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-error-narrowing.ts"),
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
