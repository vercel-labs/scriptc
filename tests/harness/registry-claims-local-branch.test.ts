import { expect, test } from "vitest";
import { localBranchName } from "../../scripts/registry-stacks.mjs";

test("a pull-request checkout names its source branch from GITHUB_HEAD_REF", () => {
  // actions/checkout checks out the merged ref detached, so HEAD is "HEAD".
  expect(localBranchName({ GITHUB_HEAD_REF: "ctate/ir-validate" }, "HEAD")).toBe(
    "ctate/ir-validate",
  );
});

test("without a pull-request branch the git name is used", () => {
  expect(localBranchName({}, "canary")).toBe("canary");
  expect(localBranchName({ GITHUB_HEAD_REF: "" }, "main")).toBe("main");
  expect(localBranchName({ GITHUB_HEAD_REF: "   " }, "feature")).toBe("feature");
});
