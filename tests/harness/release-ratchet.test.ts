import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { greenMainProblems } from "../../scripts/release-preflight.mjs";

const tags = ["v0.4.9", "v0.5.0", "v0.5.1", "nightly", "v0.6.0-rc.1"];

test("the previous release must be an ancestor of green-main", () => {
  const problems = greenMainProblems({
    version: "0.5.1",
    tags,
    isAncestor: (a, b) => {
      expect(a).toBe("v0.5.0");
      expect(b).toBe("green-main");
      return false;
    },
  });
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain("v0.5.0");
  expect(problems[0]).toContain("green-main");
  expect(greenMainProblems({ version: "0.5.1", tags, isAncestor: () => true })).toEqual([]);
});

test("the newest release below the new version is the one checked", () => {
  const seen: string[] = [];
  greenMainProblems({
    version: "0.6.0",
    tags,
    isAncestor: (a) => {
      seen.push(a);
      return true;
    },
  });
  expect(seen).toEqual(["v0.5.1"]);
});

test("a first release has no ratchet", () => {
  expect(greenMainProblems({ version: "0.1.0", tags, isAncestor: () => false })).toEqual([]);
  expect(greenMainProblems({ version: "not-semver", tags, isAncestor: () => false })).toEqual([]);
});

test("an urgent release can skip profile collection", () => {
  const { jobs, on } = load(
    readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
  ) as {
    on: { workflow_dispatch: { inputs: Record<string, { default: boolean }> } };
    jobs: Record<string, { with?: Record<string, string> }>;
  };
  expect(on.workflow_dispatch.inputs["collect_profile"]!.default).toBe(true);
  expect(jobs["build-native-packages"]!.with!["collect-profile"]).toBe(
    "${{ github.event_name != 'workflow_dispatch' || inputs.collect_profile }}",
  );
});
