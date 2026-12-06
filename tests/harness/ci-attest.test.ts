import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { attestationArtifactName, eligibleAttestation } from "../../scripts/ci-attest.mjs";

const run = (overrides: Record<string, unknown> = {}) => ({
  event: "pull_request",
  status: "completed",
  conclusion: "success",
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
  type Step = { uses?: string; run?: string; with?: { name?: string } };
  const recorded = jobs["tested_tree"]! as { if?: string; steps?: Step[] };
  expect(String(recorded["if"])).toContain("needs.validation_scope.outputs.tier == 'full'");
  const upload = recorded.steps?.find((step) =>
    String(step.uses ?? "").startsWith("actions/upload-artifact"),
  );
  expect(upload?.with?.name).toBe("ci-tested-tree-${{ steps.tree.outputs.tree }}");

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
