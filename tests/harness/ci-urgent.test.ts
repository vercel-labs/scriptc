import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { ciTestPlan, darwinFiles } from "../../scripts/ci-test-plan.mjs";

type Job = {
  if?: string;
  name?: string;
  steps?: { run?: string }[];
  strategy?: { matrix?: Record<string, unknown> };
  needs?: string[];
};

const { jobs } = load(
  readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
) as {
  jobs: Record<string, Job> & {
    lanes: { outputs?: Record<string, string>; steps?: { run?: string }[] };
  };
};

test("only a trusted same-repository release:urgent label takes the urgent tier", () => {
  const scope = jobs["validation_scope"]!.steps!.find((step) =>
    step.run?.includes("const urgentLabel"),
  )!.run!;
  expect(scope).toContain("label?.name === 'release:urgent'");
  expect(scope).toContain("sameRepository && trustedAuthor");
  const lanes = jobs.lanes.steps!.find((step) => step.run?.includes('TIER" = urgent'))!.run!;
  // The urgent gate runs the change-driven tests, two sample shards, the darwin smoke and contracts, and the builds;
  // everything else stays off.
  expect(lanes).toContain("linux=true");
  expect(lanes).toContain("macos_smoke=true");
  expect(lanes).toContain("effects=false");
  expect(lanes).toContain("bootstrap=false");
  expect(lanes).toContain("urgent=true");
});

test("the urgent gate records no tested tree, so the post-merge push runs the full suite", () => {
  // E1's tested_tree job records only tier full; Stage 4 stacks on E1, and the urgent tier is not full.
  if (jobs["tested_tree"]) expect(String(jobs["tested_tree"].if)).toContain("tier == 'full'");
  // And the verdict requires the gate's own jobs when MODE is urgent.
  const verdict = jobs["test"]!.steps!.find((step) => step.run?.includes("MODE=urgent"))!.run!;
  for (const lane of [
    "fast_tests",
    "native_linux",
    "tests",
    "native_macos",
    "tests_macos_smoke",
    "tests_macos_contracts",
    "native_compiler",
    "ts7_parity",
    "linux_host_clang",
    "llvm_artifacts_linux_x64",
    "windows_cli",
  ])
    expect(verdict).toContain(`require ${lane}`);
});

test("the urgent gate samples two shards and runs the twenty darwin contracts", () => {
  expect(String(jobs["tests"]!.strategy!.matrix!["shard"])).toContain("fromJSON('[1, 2]')");
  const contracts = jobs["tests_macos_contracts"]!;
  expect(String(contracts.if)).toContain("urgent == 'true'");
  const plan = ciTestPlan({ shard: "1/1", flavor: "san", workers: 4, suite: "darwin-contracts" });
  expect(plan.corpus.args).toEqual(["test", "--passWithNoTests", ...darwinFiles]);
  expect(plan.side).toEqual([]);
});

test("removing the label reruns CI, and a stale urgent verdict fails", () => {
  const text = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  expect(text).toContain("types: [opened, synchronize, reopened, labeled, unlabeled]");
  const verdict = jobs["test"]!.steps!.find((step) => step.run?.includes("MODE=urgent"))!.run!;
  // The pull request endpoint is covered by pull-requests: read; the issues endpoint would need issues: read.
  expect(verdict).toContain("/pulls/");
  expect(verdict).not.toContain("/issues/");
  expect(verdict).toContain("release:urgent is no longer set");
});
