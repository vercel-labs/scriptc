/* The failing-set delta's pure parts: the reports the summary job downloads,
 * the artifact the previous run left, and the summary section a burst of
 * merges must not be able to bury. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  choosePreviousArtifact,
  diffFailingSets,
  findFailingSetFile,
  readFailingSet,
  readFailingSetFile,
  renderDelta,
  snapshot,
} from "../../scripts/canary-failing-delta.mjs";

const scratch = mkdtempSync(join(tmpdir(), "scriptc-canary-delta-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function reports(name: string, files: Record<string, unknown>): string {
  const root = join(scratch, name);
  let index = 0;
  for (const [directory, report] of Object.entries(files)) {
    const target = join(root, directory);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, `${index++}-task.json`), JSON.stringify(report));
  }
  return root;
}

describe("the failing set a run's shard reports describe", () => {
  test("folds every shard artifact into one sorted set", () => {
    const root = reports("current", {
      "canary-corpus-failure-2": {
        tests: [
          {
            file: "tests/harness/differential.test.ts",
            name: "b.ts",
            fullName: "differential corpus b.ts",
          },
        ],
      },
      "canary-corpus-failure-5": {
        tests: [
          {
            file: "tests/harness/differential.test.ts",
            name: "a.ts",
            fullName: "differential corpus a.ts",
          },
          {
            file: "tests/harness/differential.test.ts",
            name: "b.ts",
            fullName: "differential corpus b.ts",
          },
        ],
        other: ["a task died before writing a test report"],
      },
    });
    const set = readFailingSet(root);
    expect(set.entries.map((entry) => entry.display)).toEqual([
      "differential corpus a.ts — tests/harness/differential.test.ts",
      "differential corpus b.ts — tests/harness/differential.test.ts",
    ]);
    expect(set.other.map((entry) => entry.display)).toEqual([
      "a task died before writing a test report",
    ]);
  });

  test("an absent reports directory is a green run", () => {
    expect(readFailingSet(join(scratch, "does-not-exist"))).toEqual({ entries: [], other: [] });
  });
});

describe("comparing this run with the previous completed result", () => {
  const entry = (name: string) => ({ key: `tests/harness/x.test.ts\u0000${name}`, display: name });

  test("lists the entries that newly fail and the ones that stopped failing", () => {
    const current = { entries: [entry("second"), entry("third")], other: [] };
    const previous = { entries: [entry("first"), entry("second")], other: [] };
    const diff = diffFailingSets(current, previous);
    expect(diff.added.map((e) => e.display)).toEqual(["third"]);
    expect(diff.removed.map((e) => e.display)).toEqual(["first"]);
    expect(diff.otherAdded).toEqual([]);
    expect(diff.otherRemoved).toEqual([]);
  });

  test("the first result in the window says so instead of inventing a delta", () => {
    const text = renderDelta({
      previousRun: null,
      current: { entries: [entry("only")], other: [] },
      previous: null,
      diff: null,
      corpusResult: "failure",
    });
    expect(text).toContain("first result in the window");
    expect(text).toContain("This run: 1 failing entry.");
    expect(text).toContain("- only");
  });

  test("the new failures come before the newly fixed entries and the counts add up", () => {
    const text = renderDelta({
      previousRun: { runId: "1", headSha: "abcdef0123456789", conclusion: "failure" },
      current: { entries: [entry("kept"), entry("new")], other: [] },
      previous: { entries: [entry("kept"), entry("gone")], other: [] },
      diff: diffFailingSets(
        { entries: [entry("kept"), entry("new")], other: [] },
        { entries: [entry("kept"), entry("gone")], other: [] },
      ),
      corpusResult: "failure",
    });
    expect(text).toContain("### New failures (1)");
    expect(text).toContain("### Newly fixed (1)");
    expect(text.indexOf("### New failures")).toBeLessThan(text.indexOf("### Newly fixed"));
    expect(text).toContain("- new");
    expect(text).toContain("- gone");
    expect(text).toContain("run 1 (abcdef0123, failure) had 2 failing entries.");
  });

  test("a run whose shards did not finish has no failing set to compare", () => {
    const text = renderDelta({
      previousRun: null,
      current: { entries: [], other: [] },
      previous: null,
      diff: null,
      corpusResult: "cancelled",
    });
    expect(text).toContain("did not finish (result: cancelled)");
  });

  test("long lists are counted past the limit instead of printed whole", () => {
    const entries = Array.from({ length: 105 }, (_, index) => entry(`t${index}`));
    const text = renderDelta({
      previousRun: null,
      current: { entries, other: [] },
      previous: null,
      diff: null,
      corpusResult: "failure",
      limit: 100,
    });
    expect(text).toContain("- (+5 more)");
  });
});

describe("the previous completed result the artifact list names", () => {
  const artifact = (run: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
    name: "canary-failing-set",
    expired: false,
    created_at: String(run.created_at ?? ""),
    workflow_run: { event: "push", head_branch: "canary", conclusion: "failure", ...run },
    ...overrides,
  });

  test("skips this run, expired artifacts, other branches and runs without a result", () => {
    const chosen = choosePreviousArtifact(
      [
        artifact({ id: 9, created_at: "2026-11-30T05:00:00Z" }, { expired: true }),
        artifact({ id: 8, created_at: "2026-11-30T04:00:00Z", conclusion: "cancelled" }),
        artifact({ id: 7, created_at: "2026-11-30T03:00:00Z", head_branch: "main" }),
        artifact({
          id: 6,
          created_at: "2026-11-30T02:00:00Z",
          head_sha: "aaaa",
          conclusion: "success",
        }),
        artifact({ id: 5, created_at: "2026-11-30T01:00:00Z", head_sha: "bbbb" }),
      ],
      "5",
    );
    expect(chosen).toMatchObject({ runId: "6", conclusion: "success", headSha: "aaaa" });
  });

  test("no earlier completed result gives null", () => {
    expect(choosePreviousArtifact([artifact({ id: 5 })], "5")).toBeNull();
    expect(choosePreviousArtifact(undefined, "5")).toBeNull();
  });
});

describe("the artifact the next run reads", () => {
  test("round-trips through the schema", () => {
    const root = join(scratch, "previous");
    mkdirSync(root, { recursive: true });
    const failingSet = {
      entries: [{ key: "k", display: "d" }],
      other: [{ key: "o", display: "x" }],
    };
    const path = join(root, "canary-failing-set.json");
    writeFileSync(
      path,
      JSON.stringify(snapshot({ runId: "1", headSha: "abc", conclusion: "failure", failingSet })),
    );
    expect(findFailingSetFile(root)).toBe(path);
    expect(readFailingSetFile(path)).toMatchObject({
      schema: "scriptc.canary-failing-set.v1",
      runId: "1",
      entries: failingSet.entries,
    });
    expect(() => readFailingSetFile(join(scratch, "nope.json"))).toThrow();
  });
});
