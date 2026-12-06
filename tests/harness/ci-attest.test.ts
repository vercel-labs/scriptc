import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import {
  attestationArtifactName,
  attestationMatches,
  eligibleAttestation,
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

  const attest = jobs["attest"]! as {
    if?: string;
    needs?: string[];
    outputs?: Record<string, string>;
  };
  expect(String(attest["if"])).toContain("github.ref == 'refs/heads/main'");
  expect(attest.needs).toContain("validation_scope");
  expect(attest.outputs?.attested).toContain("steps.attest.outputs.attested");

  const lanes = jobs["lanes"]! as { outputs?: Record<string, string> };
  expect(lanes.outputs?.attested).toContain("steps.lanes.outputs.attested");

  const verdict = jobs["test"]! as { needs?: string[]; steps?: Step[] };
  expect(verdict.needs).toContain("attest");
  const aggregate = verdict.steps?.find((step) => String(step.run ?? "").includes("MODE=post"));
  expect(String(aggregate?.run)).toContain("needs.lanes.outputs.attested");
});

test("the artifact must name this tree, its run's head, and GitHub's merge preview for the pull request", () => {
  const tree = "b".repeat(40);
  const head = "c".repeat(40);
  const merge = { commit: "d".repeat(40), tree };
  const content = { tree, head, commit: merge.commit };
  expect(attestationMatches({ content, tree, head, merge })).toBe(true);
  // A forged or stale record fails every binding.
  expect(
    attestationMatches({ content: { ...content, tree: "e".repeat(40) }, tree, head, merge }),
  ).toBe(false);
  expect(
    attestationMatches({ content: { ...content, head: "f".repeat(40) }, tree, head, merge }),
  ).toBe(false);
  expect(
    attestationMatches({ content: { ...content, commit: "0".repeat(40) }, tree, head, merge }),
  ).toBe(false);
  expect(
    attestationMatches({ content, tree, head, merge: { ...merge, tree: "1".repeat(40) } }),
  ).toBe(false);
  expect(attestationMatches({ content, tree, head, merge: null })).toBe(false);
  expect(attestationMatches({ content: undefined, tree, head, merge })).toBe(false);
});
