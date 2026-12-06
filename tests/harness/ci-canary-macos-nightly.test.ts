import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";

type Workflow = {
  on: Record<string, unknown>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      needs?: string[];
      if?: string;
      uses?: string;
      with?: Record<string, string>;
      outputs?: Record<string, string>;
    }
  >;
};

const workflow = load(
  readFileSync(
    new URL("../../.github/workflows/canary-macos-nightly.yml", import.meta.url),
    "utf8",
  ),
) as Workflow;

test("the canary nightly runs the complete macOS suite once a night, cancellable no", () => {
  expect(Object.keys(workflow.on)).toEqual(["schedule", "workflow_dispatch"]);
  expect(workflow.concurrency).toEqual({
    group: "canary-macos-nightly",
    "cancel-in-progress": false,
  });
  expect(workflow.permissions).toEqual({
    contents: "read",
    actions: "read",
    "pull-requests": "read",
  });
  const macos = workflow.jobs["macos"]!;
  expect(macos.uses).toBe("vercel-labs/scriptc/.github/workflows/ci.yml@canary");
  expect(macos.with).toEqual({
    ref: "${{ needs.select.outputs.sha }}",
    only_lane: "macos",
    macos_suite: "full",
  });
  expect(macos.needs).toContain("select");
  // A head that already passed is skipped; a red head is retried because success is required in the comparison.
  const select = workflow.jobs["select"]! as {
    outputs?: Record<string, string>;
    steps?: { run?: string }[];
  };
  expect(select.outputs?.sha).toContain("steps.select.outputs.sha");
  // The current, in-progress run is already in the history; only completed runs count.
  expect(select.steps?.find((step) => step.run?.includes("gh api"))?.run).toContain(
    "status=completed",
  );
  // The run reports on itself without being a required check.
  expect(workflow.jobs["summary"]!.if).toContain("always()");
});
