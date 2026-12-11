import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// A `const` alias of process.stdin widened to `unknown` still names the
// stream: typeof, `in` presence, and guarded method reads answer from the
// stream model, so the function stays static under --strict.
test("a process stream alias widened to unknown stays static", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-process-stream-unknown-alias.ts"),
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
