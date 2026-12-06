import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import {
  attestationArtifactName,
  attestationMatches,
  eligibleAttestation,
  mergedPullRequestMatches,
} from "../../scripts/ci-attest.mjs";

const run = (overrides: Record<string, unknown> = {}) => ({
  event: "pull_request",
  status: "completed",
  conclusion: "success",
  path: ".github/workflows/ci.yml",
  head_sha: "a".repeat(40),
  head_repository: { full_name: "vercel-labs/scriptc" },
  pull_requests: [{ base: { ref: "main" } }],
  ...overrides,
});

const repo = "vercel-labs/scriptc";

test("only a completed, successful same-repository pull request into main attests", () => {
  expect(eligibleAttestation({ run: run(), repository: repo })).toBe(true);
  for (const other of [
    run({ event: "push" }),
    run({ conclusion: "failure" }),
    run({ conclusion: "cancelled" }),
    run({ status: "in_progress", conclusion: null }),
    run({ head_repository: { full_name: "someone/fork" } }),
    run({ head_repository: undefined }),
    run({ pull_requests: [] }),
    run({ pull_requests: [{ base: { ref: "canary" } }] }),
    run({ path: ".github/workflows/other.yml" }),
    undefined,
  ])
    expect(eligibleAttestation({ run: other as never, repository: repo })).toBe(false);
});

test("the attestation artifact is named by the tree it covers", () => {
  expect(attestationArtifactName("0123456789abcdef")).toBe("ci-tested-tree-0123456789abcdef");
});

test("a full-tier pull request records its tree and a main push consumes it", () => {
  const { jobs } = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as { jobs: Record<string, Record<string, never>> };
  type Step = {
    id?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: { name?: string; path?: string };
  };
  const recorded = jobs["tested_tree"]! as { if?: string; steps?: Step[] };
  expect(String(recorded["if"])).toContain("needs.validation_scope.outputs.tier == 'full'");
  const upload = recorded.steps?.find((step) =>
    String(step.uses ?? "").startsWith("actions/upload-artifact"),
  );
  expect(upload?.with?.name).toBe("ci-tested-tree-${{ steps.tree.outputs.tree }}");
  // The artifact carries the record the push side verifies: tree, run head and tested merge preview.
  const record = recorded.steps?.find((step) => step.id === "tree");
  expect(record?.run).toContain("tested-tree.json");
  expect(record?.run).toContain("HEAD_SHA");
  expect(record?.env?.HEAD_SHA).toContain("github.event.pull_request.head.sha");
  expect(upload?.with?.path).toContain("tested-tree.json");

  // Attestation runs inside lane selection: a separate job that is skipped on pull requests would propagate the
  // skip through `needs` to every lane job.
  expect(jobs["attest"]).toBeUndefined();
  const lanes = jobs["lanes"]! as {
    outputs?: Record<string, string>;
    needs?: string[];
    steps?: Step[];
  };
  expect(lanes.needs ?? []).not.toContain("attest");
  // The attestation lists Actions artifacts, which needs actions: read; a pull-request dry run exercises it.
  const permissions = (jobs["lanes"] as { permissions?: Record<string, string> }).permissions;
  expect(permissions?.["actions"]).toBe("read");
  const dryRun = lanes.steps?.find((step) => step.run?.includes("--dry-run"));
  expect(dryRun?.run).toContain("ci-attest.mjs --dry-run");
  expect(String(dryRun?.["if"])).toContain("github.event_name == 'pull_request'");
  // A base that predates the script has nothing to run.
  expect(String(dryRun?.["if"])).toContain("hashFiles('scripts/ci-attest.mjs')");
  const attestStep = lanes.steps?.find((step) => step.id === "attest");
  expect(attestStep?.run).toBe("node scripts/ci-attest.mjs");
  expect(String(attestStep?.["if"])).toContain("github.ref == 'refs/heads/main'");
  expect(lanes.outputs?.attested).toContain("steps.lanes.outputs.attested");

  const verdict = jobs["test"]! as { needs?: string[]; steps?: Step[] };
  expect(verdict.needs ?? []).not.toContain("attest");
  const aggregate = verdict.steps?.find((step) => String(step.run ?? "").includes("MODE=post"));
  expect(String(aggregate?.run)).toContain("needs.lanes.outputs.attested");
});

test("the artifact must name this tree and its run's head", () => {
  const tree = "b".repeat(40);
  const head = "c".repeat(40);
  const content = { tree, head, commit: "d".repeat(40) };
  expect(attestationMatches({ content, tree, head })).toBe(true);
  expect(attestationMatches({ content: { ...content, tree: "e".repeat(40) }, tree, head })).toBe(
    false,
  );
  expect(attestationMatches({ content: { ...content, head: "f".repeat(40) }, tree, head })).toBe(
    false,
  );
  expect(attestationMatches({ content: undefined, tree, head })).toBe(false);
});

test("the pull request must be merged into exactly the push being attested", () => {
  const head = "c".repeat(40);
  const push = "a".repeat(40);
  const pr = { merged: true, head: { sha: head }, merge_commit_sha: push };
  expect(mergedPullRequestMatches({ pr, head, push })).toBe(true);
  for (const other of [
    { ...pr, merged: false },
    { ...pr, head: { sha: "e".repeat(40) } },
    { ...pr, merge_commit_sha: "f".repeat(40) },
    { ...pr, merge_commit_sha: null },
    undefined,
  ])
    expect(mergedPullRequestMatches({ pr: other as never, head, push })).toBe(false);
});
