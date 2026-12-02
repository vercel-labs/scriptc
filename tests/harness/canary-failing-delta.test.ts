/* The failing-set delta's pure parts: the reports the summary job downloads,
 * the artifact the previous run left, and the summary section a burst of
 * merges must not be able to bury. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  choosePreviousArtifact,
  diffFailingSets,
  findFailingSetFile,
  findPrevious,
  main,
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
  // The artifacts list's `workflow_run` carries only the id, branch and head:
  // no `event` and no `conclusion`. The run object answers those.
  const artifact = (run: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
    name: "canary-failing-set",
    expired: false,
    created_at: String(run.created_at ?? ""),
    workflow_run: {
      id: run.id,
      head_branch: run.head_branch,
      head_sha: run.head_sha,
    },
    ...overrides,
  });
  const run = (id: number, overrides: Record<string, unknown> = {}) => ({
    id,
    event: "push",
    head_branch: "canary",
    conclusion: "failure",
    head_sha: `sha${id}`,
    ...overrides,
  });

  test("resolves each candidate's run, because the list omits event and conclusion", async () => {
    const chosen = await choosePreviousArtifact(
      [artifact({ id: 6, created_at: "2026-11-30T02:00:00Z", head_sha: "aaaa" })],
      "5",
      async (runId) => run(Number(runId), { conclusion: "success", head_sha: "aaaa" }),
    );
    expect(chosen).toMatchObject({ runId: "6", conclusion: "success", headSha: "aaaa" });
  });

  test("skips this run, expired artifacts, and runs that are not a completed canary push", async () => {
    const artifacts = [
      artifact({ id: 9, created_at: "2026-11-30T05:00:00Z" }, { expired: true }),
      artifact({ id: 8, created_at: "2026-11-30T04:00:00Z" }),
      artifact({ id: 7, created_at: "2026-11-30T03:00:00Z" }),
      artifact({ id: 6, created_at: "2026-11-30T02:00:00Z" }),
      artifact({ id: 5, created_at: "2026-11-30T01:00:00Z" }),
    ];
    const runs: Record<string, unknown> = {
      "8": run(8, { conclusion: "cancelled" }),
      "7": run(7, { head_branch: "main" }),
      "6": run(6, { conclusion: "success", head_sha: "aaaa" }),
    };
    const chosen = await choosePreviousArtifact(artifacts, "5", async (runId) => runs[runId]);
    expect(chosen).toMatchObject({ runId: "6", conclusion: "success", headSha: "aaaa" });
    const requested: string[] = [];
    await choosePreviousArtifact(artifacts, "5", async (runId) => {
      requested.push(runId);
      return runs[runId];
    });
    expect(requested).toEqual(["8", "7", "6"]);
  });

  test("a run whose lookup fails is skipped, not fatal", async () => {
    const chosen = await choosePreviousArtifact(
      [
        artifact({ id: 8, created_at: "2026-11-30T04:00:00Z" }),
        artifact({ id: 7, created_at: "2026-11-30T03:00:00Z" }),
      ],
      "5",
      async (runId) => (runId === "8" ? null : run(7)),
    );
    expect(chosen).toMatchObject({ runId: "7" });
  });

  test("no earlier completed result gives null", async () => {
    expect(await choosePreviousArtifact([artifact({ id: 5 })], "5", async () => run(5))).toBeNull();
    expect(await choosePreviousArtifact(undefined, "5", async () => run(5))).toBeNull();
  });

  test("--find-previous writes the run's own event and conclusion to the output", async () => {
    const outputFile = join(scratch, "previous-output");
    const requested: string[] = [];
    const request = async (url: string) => {
      requested.push(url);
      if (url.includes("/actions/artifacts")) {
        return {
          ok: true,
          json: async () => ({
            artifacts: [
              artifact(
                {
                  id: 12,
                  created_at: "2026-11-30T04:00:00Z",
                  head_branch: "canary",
                  head_sha: "cccc",
                },
                { name: "canary-failing-set" },
              ),
            ],
          }),
        };
      }
      return {
        ok: true,
        json: async () => run(12, { conclusion: "failure", head_sha: "cccc" }),
      };
    };
    await findPrevious(
      {
        GITHUB_TOKEN: "t",
        GITHUB_REPOSITORY: "vercel-labs/scriptc",
        GITHUB_RUN_ID: "99",
        GITHUB_OUTPUT: outputFile,
      },
      request as unknown as typeof fetch,
    );
    expect(requested).toEqual([
      "https://api.github.com/repos/vercel-labs/scriptc/actions/artifacts?name=canary-failing-set&per_page=30",
      "https://api.github.com/repos/vercel-labs/scriptc/actions/runs/12",
    ]);
    expect(readFileSync(outputFile, "utf8")).toBe(
      "previous_run_id=12\nprevious_sha=cccc\nprevious_conclusion=failure\n",
    );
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

test("a failure whose shards wrote no reports is unknown, not all-fixed", async () => {
  const current = join(scratch, "unknown-current");
  mkdirSync(current, { recursive: true });
  const previous = join(scratch, "unknown-previous");
  mkdirSync(previous, { recursive: true });
  writeFileSync(
    join(previous, "canary-failing-set.json"),
    JSON.stringify(
      snapshot({
        runId: "1",
        headSha: "abc",
        conclusion: "failure",
        failingSet: { entries: [{ key: "k", display: "d" }], other: [] },
      }),
    ),
  );
  const writeCurrent = join(scratch, "unknown-current-set.json");
  const summary = join(scratch, "unknown-summary.md");
  writeFileSync(summary, "");
  await main(
    [
      "--delta",
      "--current",
      current,
      "--previous",
      previous,
      "--previous-run-id",
      "1",
      "--previous-sha",
      "abc",
      "--previous-conclusion",
      "failure",
      "--corpus-result",
      "failure",
      "--write-current",
      writeCurrent,
    ],
    { GITHUB_STEP_SUMMARY: summary },
  );
  const text = readFileSync(summary, "utf8");
  expect(text).toContain("failing set is unknown");
  expect(text).toContain("previous baseline is kept");
  expect(text).not.toContain("### Newly fixed (1)");
  expect(existsSync(writeCurrent)).toBe(false);
});

test("a green run with no reports is a known-empty set and replaces the baseline", async () => {
  const current = join(scratch, "green-current");
  mkdirSync(current, { recursive: true });
  const writeCurrent = join(scratch, "green-current-set.json");
  const summary = join(scratch, "green-summary.md");
  writeFileSync(summary, "");
  await main(
    [
      "--delta",
      "--current",
      current,
      "--corpus-result",
      "success",
      "--write-current",
      writeCurrent,
    ],
    { GITHUB_STEP_SUMMARY: summary },
  );
  expect(existsSync(writeCurrent)).toBe(true);
  const written = JSON.parse(readFileSync(writeCurrent, "utf8"));
  expect(written.entries).toEqual([]);
  expect(written.conclusion).toBe("success");
});
