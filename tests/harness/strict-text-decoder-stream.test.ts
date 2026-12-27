import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// TextDecoder.decode's literal `stream` option is a static ToBoolean (its
// conversion waits for the call), so streaming decodes stay in the static
// tier under --strict.
test("TextDecoder.decode's literal stream option is a static ToBoolean", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-text-decoder-stream.ts"),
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
