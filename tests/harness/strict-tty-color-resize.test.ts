import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// getColorDepth/hasColors (plain, optional and with an environment) and
// 'resize' listener registration on process stream values are static: the
// report names no dynamic function, no dynamic slot, and no SC6107.
test("tty color methods and resize listeners stay in the static tier under --strict", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-tty-color-resize.ts"),
    { strict: true, explainDynamic: true },
  );
  expect(coverage.diagnostics.filter((d) => d.code === "SC6107")).toEqual([]);
  expect(coverage.dynamicSlots ?? []).toEqual([]);
  expect(coverage.tiers?.dynamicFunctions ?? []).toEqual([]);
  expect(coverage.tiers?.statementsDynamic ?? 0).toBe(0);
  expect(coverage.preflightFailed).toBe(false);
});
