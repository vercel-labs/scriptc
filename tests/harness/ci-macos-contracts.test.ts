import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";

type Job = { if?: string; "timeout-minutes"?: number; steps: { name?: string }[] };

test("the packed installation smoke runs beside the macOS contracts, not inside them", () => {
  const { jobs } = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as { jobs: Record<string, Job> };
  const contracts = jobs["llvm_artifacts_macos_arm64_contracts"]!;
  const smoke = jobs["llvm_artifacts_macos_arm64_native_smoke"]!;
  expect(contracts.steps.map((step) => step.name)).not.toContain("Packed npm installation smoke");
  expect(smoke.steps.map((step) => step.name)).toContain("Packed npm installation smoke");
  // Both run every branch check the macOS lane selects, and both are required by the verdict.
  for (const job of [contracts, smoke])
    expect(String(job["if"])).toContain("needs.lanes.outputs.macos");
  expect(jobs["test"]!.steps.length).toBeGreaterThan(0);
});
