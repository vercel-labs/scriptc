import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// The authorization throw of a stdin-typed receiver expression is part of the
// static call, and readline's stdin shortcut lowers its input expression.
test("stdin-typed receiver expressions stay in the static tier under --strict", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-stdin-receiver-evaluation.ts"),
    { strict: true, explainDynamic: true },
  );
  expect(coverage.diagnostics.filter((d) => d.code === "SC6107")).toEqual([]);
  expect(coverage.dynamicSlots ?? []).toEqual([]);
  expect(coverage.tiers?.dynamicFunctions ?? []).toEqual([]);
  expect(coverage.tiers?.statementsDynamic ?? 0).toBe(0);
  expect(coverage.preflightFailed).toBe(false);
});
