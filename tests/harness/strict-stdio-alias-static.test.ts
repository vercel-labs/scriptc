import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");

// The stdio/tty shapes of a terminal program compile statically:
// process.stdin/stdout aliases keep their descriptor scalar, so terminal
// geometry, the read side (isTTY, isRaw, pause/resume/isPaused/read/
// readableLength, setEncoding and 'data' registration), raw mode, and
// string and byte writes stay in the static tier under --strict.
test("process.stdin/stdout aliases keep the static stream surface", () => {
  const { coverage } = analyze(
    join(repoRoot, "tests/coverage-fixtures/strict-stdio-alias-static.ts"),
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
