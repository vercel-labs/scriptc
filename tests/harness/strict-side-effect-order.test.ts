import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// setEncoding arguments, stdin-typed receivers and readline option values
// evaluate in Node's order without leaving the static tier.
test("stdin/readline side-effect order stays in the static tier under --strict", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-side-effect-order.ts"),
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
