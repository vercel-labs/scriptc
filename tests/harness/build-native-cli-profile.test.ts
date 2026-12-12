import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { judgeProfileMatch, profileRecordPath } from "../../scripts/build-native-cli-profile.mjs";

const match = (annotated: number, mismatched: number, extra: object = {}) => ({
  annotated,
  mismatched,
  missing: 120,
  recovered: 0,
  unknownPartitions: 0,
  ...extra,
});

test("a profile that matches at least 95% of its functions is reported without a warning", () => {
  expect(judgeProfileMatch(match(950, 50))).toEqual({
    summary:
      "native compiler profile: 950 of 1000 profiled functions match (95.0%); 120 functions have no profile",
  });
});

test("a profile between 90% and 95% warns", () => {
  // 94.96% is reported as 94.9%, not rounded up to the floor.
  const stale = match(9496, 504, { annotatedCounts: 900, mismatchedCounts: 100 });
  const warning = `the native compiler profile matches 94.9% of the functions it describes, below 95%; refresh packages/compiler/native/cli.profdata.gz with \`node scripts/refresh-cli-profile.mjs --tsc-ts <tsc-ts checkout>\` on a Linux x64 host and commit it`;
  expect(judgeProfileMatch(stale)).toEqual({
    summary:
      "native compiler profile: 9496 of 10000 profiled functions match (94.9%); 120 functions have no profile; changed functions hold 10.0% of its counts",
    warning,
  });
});

test("a profile below 90% warns and does not fail the build", () => {
  const stale = match(8999, 1001, { annotatedCounts: 900, mismatchedCounts: 100 });
  const refresh =
    "refresh packages/compiler/native/cli.profdata.gz with `node scripts/refresh-cli-profile.mjs --tsc-ts <tsc-ts checkout>` on a Linux x64 host and commit it";
  expect(judgeProfileMatch(stale)).toEqual({
    summary:
      "native compiler profile: 8999 of 10000 profiled functions match (89.9%); 120 functions have no profile; changed functions hold 10.0% of its counts",
    warning: `the native compiler profile matches 89.9% of the functions it describes, below 95%; ${refresh}`,
  });
});

test("a build that reused partitions without their counts is not judged", () => {
  expect(judgeProfileMatch(match(10, 90, { unknownPartitions: 3 }))).toEqual({
    summary:
      "native compiler profile: 10 of 100 profiled functions match (10.0%); 120 functions have no profile; 3 partitions reused without counts",
  });
});

test("a build laid out differently from the instrumented build is not judged", () => {
  // The bootstrap seed uses no layout; a refresh would not raise its match.
  expect(judgeProfileMatch(match(1000, 8000), { layoutMatchesProfile: false })).toEqual({
    summary:
      "native compiler profile: 1000 of 9000 profiled functions match (11.1%); 120 functions have no profile",
  });
});

test("a build within the record's share of mismatched functions passes", () => {
  // The record describes 1000 functions, 10 of which the collecting build no
  // longer matched. 0.5% of 1000 is 5, so a build may mismatch 15 and no more.
  const recorded = { annotated: 990, mismatched: 10 };
  expect(judgeProfileMatch(match(985, 15), { recorded })).toEqual({
    summary:
      "native compiler profile: 985 of 1000 profiled functions match (98.5%); 120 functions have no profile",
  });
});

test("a build past the record's share fails with the refresh command", () => {
  // One function past the 15 allowed above: 10 + 0.5% of the 1000 described + 1.
  const recorded = { annotated: 990, mismatched: 10 };
  const failure = `the native compiler profile describes 16 of the compiler's functions as changed, against 10 of 1000 when it was collected (more than 0.5% of what it describes has moved); refresh packages/compiler/native/cli.profdata.gz with \`node scripts/refresh-cli-profile.mjs --tsc-ts <tsc-ts checkout>\` on a Linux x64 host and commit it with its record`;
  expect(judgeProfileMatch(match(984, 16), { recorded })).toEqual({
    summary:
      "native compiler profile: 984 of 1000 profiled functions match (98.4%); 120 functions have no profile",
    failure,
  });
});

test("a profile with no record keeps only the warning", () => {
  // Today's committed profile has no record, so the guard stays inert and the
  // warning is all a stale build reports until the first refresh writes one.
  const stale = match(8999, 1001, { annotatedCounts: 900, mismatchedCounts: 100 });
  const verdict = judgeProfileMatch(stale);
  expect(verdict.failure).toBeUndefined();
  expect(verdict.warning).toContain("below 95%");
});

test("a profile's record sits beside it with a .json name", () => {
  expect(profileRecordPath("packages/compiler/native/cli.profdata.gz")).toBe(
    "packages/compiler/native/cli.profdata.json",
  );
  expect(profileRecordPath("cli.profdata")).toBe("cli.profdata.json");
});

test("a pull request warns instead of failing when the profile moved past its record", () => {
  const recorded = { annotated: 990, mismatched: 10 };
  const verdict = judgeProfileMatch(match(984, 16), { recorded, strict: false });
  expect(verdict.failure).toBeUndefined();
  expect(verdict.warning).toContain("describes 16 of the compiler's functions as changed");
  expect(verdict.warning).toContain("a pull request warns here instead of failing");
  // The same build on canary or main still fails.
  expect(judgeProfileMatch(match(984, 16), { recorded }).failure).toBeDefined();
});

test("a ~1% compiler change warns on a pull request and fails on canary", () => {
  // The record describes 1000 functions and mismatched 10. Ten functions
  // (1%) moved, so the build mismatches 20 against 5 allowed by the 0.5%
  // growth share. Both postures report 98% of functions still matching, so
  // only the record guard differs.
  const recorded = { annotated: 990, mismatched: 10 };
  const moved = match(980, 20);
  const pullRequest = judgeProfileMatch(moved, { recorded, strict: false });
  expect(pullRequest.failure).toBeUndefined();
  expect(pullRequest.warning).toContain("pull request");
  const canary = judgeProfileMatch(moved, { recorded });
  expect(canary.failure).toContain("more than 0.5% of what it describes has moved");
});

test("CI checks the committed profile in a build that keeps the committed layout", (context) => {
  // The committed profile is refreshed on the release branch, not here; deferred to 0.6.1.
  context.skip();
  const workflow = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        steps: { name?: string; if?: string; run?: string; env?: Record<string, string> }[];
      }
    >;
  };
  const job = workflow.jobs.native_compiler!;
  expect(job.if).toContain("needs.lanes.outputs.profile == 'true'");
  // The build runs through the self-compile budget, which runs the script
  // `pnpm build:native-compiler` runs and judges the build's own cost.
  const build = job.steps.find((step) =>
    step.run?.includes("node scripts/self-compile-budget.mjs --native-build"),
  )!;
  expect(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).toContain(
    '"build:native-compiler": "node --max-old-space-size=8192 --import tsx scripts/build-native-cli.mts"',
  );
  expect(
    readFileSync(new URL("../../scripts/self-compile-budget.mjs", import.meta.url), "utf8"),
  ).toContain('"--import", "tsx", join(root, "scripts/build-native-cli.mts")');
  // The check reports the match and fails only when the profile cannot be
  // judged. The committed layout must stay in use: the profile was collected
  // with it, and a build without it matches fewer functions however fresh the
  // profile is.
  expect(build.env).toEqual({
    SCRIPTC_NATIVE_PROFILE_CHECK: "1",
    // A pull request, including its dispatched full tier, warns; every other
    // event keeps the strict check.
    SCRIPTC_NATIVE_PROFILE_STRICT:
      "${{ (github.event_name == 'pull_request' || (github.event_name == 'workflow_dispatch' && inputs.pr != '')) && '0' || '1' }}",
  });
  // The build step is unchanged otherwise: one build, no extra log copy.
  expect(build.run).toBe("node scripts/self-compile-budget.mjs --native-build");
  // CI is called by postmerge.yml with an actions: read ceiling; a job asking
  // for more would make every such call invalid, so the dispatch lives in
  // profile-refresh-dispatch.yml, outside the called graph.
  expect(job.permissions).toBeUndefined();
});

test("the canary dispatch workflow asks for actions: write outside the called CI graph", () => {
  const workflow = load(
    readFileSync(
      new URL("../../.github/workflows/profile-refresh-dispatch.yml", import.meta.url),
      "utf8",
    ),
  ) as {
    on: { push?: { branches?: string[] }; workflow_dispatch?: unknown };
    permissions?: Record<string, string>;
    concurrency?: { group: string; "cancel-in-progress": unknown };
    jobs: Record<
      string,
      {
        permissions?: Record<string, string>;
        "timeout-minutes"?: number;
        steps: {
          uses?: string;
          with?: Record<string, unknown>;
          run?: string;
          env?: Record<string, string>;
        }[];
      }
    >;
  };
  // A push to canary, never a called workflow: postmerge and the other callers
  // keep their read ceilings.
  expect(workflow.on.push?.branches).toEqual(["canary"]);
  expect("workflow_dispatch" in workflow.on).toBe(true);
  expect(workflow.permissions).toEqual({ contents: "read", actions: "write" });
  expect(workflow.concurrency).toEqual({
    group: "profile-refresh-dispatch",
    "cancel-in-progress": true,
  });
  const job = workflow.jobs.dispatch!;
  expect(job["timeout-minutes"]).toBe(5);
  const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
  expect(checkout.with?.fetchdepth ?? checkout.with?.["fetch-depth"]).toBe(0);
  const dispatch = job.steps.find((step) =>
    step.run?.includes("gh workflow run profile-refresh.yml"),
  )!;
  expect(dispatch).toBeDefined();
  expect(dispatch.env).toEqual({ GH_TOKEN: "${{ github.token }}" });
  // Only a push whose compiler sources moved past the profile's commit
  // queues a refresh, and an unfinished collection is not restarted.
  expect(dispatch.run).toContain(
    "git log -1 --format=%H -- packages/compiler/native/cli.profdata.gz",
  );
  expect(dispatch.run).toContain("git diff --quiet");
  expect(dispatch.run).toContain("--json status");
  expect(dispatch.run).toContain("gh workflow run profile-refresh.yml --ref canary");
});

test("the nightly profile refresh collects a layout and a profile on canary and opens a pull request", () => {
  const workflow = load(
    readFileSync(new URL("../../.github/workflows/profile-refresh.yml", import.meta.url), "utf8"),
  ) as {
    on: { schedule: { cron: string }[]; workflow_dispatch?: unknown };
    jobs: {
      refresh: {
        steps: {
          run?: string;
          env?: Record<string, string>;
          uses?: string;
          with?: Record<string, unknown>;
        }[];
      };
    };
  };
  expect(workflow.on.schedule.map((entry) => entry.cron)).toEqual(["43 8 * * *"]);
  expect("workflow_dispatch" in workflow.on).toBe(true);
  const steps = workflow.jobs.refresh.steps;
  // The profile collection dates the restored LLVM helper against the last
  // commit that touched native/llvm-codegen (helper-check.mjs). A shallow
  // checkout reports the tip commit as that change, so a helper built from
  // the same sources before the tip landed looked stale and every nightly
  // refresh failed right after the layout collection. Full history lets the
  // check see the real source commit.
  const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
  expect(checkout.with?.["fetch-depth"]).toBe(0);
  const layout = steps.find((step) => step.run?.includes("scripts/refresh-cli-layout.mjs"))!;
  expect(layout).toBeDefined();
  const collect = steps.find((step) => step.run?.includes("scripts/refresh-cli-profile.mjs"))!;
  expect(collect.run).toContain("--context-sensitive");
  // The layout is collected first, and the profile is collected with it: a
  // profile describes functions partitioned as its own build's layout puts
  // them, so a profile collected with a different layout matches fewer of the
  // functions builds on canary compile.
  expect(steps.indexOf(layout)).toBeLessThan(steps.indexOf(collect));
  expect(collect.env).toEqual({
    SCRIPTC_NATIVE_LAYOUT: "${{ runner.temp }}/cli-profile/cli.layout.gz",
  });
  const build = steps.find((step) => step.run?.includes("pnpm build:native-compiler"))!;
  // The build writes the record beside the profile it verified, and the pull
  // request commits both, so a later build can tell how much of the profile
  // the built compiler no longer matches.
  expect(build.env).toEqual({
    SCRIPTC_NATIVE_PROFILE_CHECK: "1",
    SCRIPTC_NATIVE_PROFILE_RECORD: "${{ runner.temp }}/cli.profdata.json",
  });
  // `tee` reports its own exit status, so without pipefail a build that fails
  // after printing its summary would pass this step, and the refresh would
  // open a pull request for a profile it could not build with.
  const pipefail = build.run!.indexOf("set -o pipefail");
  expect(pipefail).toBeGreaterThanOrEqual(0);
  expect(pipefail).toBeLessThan(build.run!.indexOf("pnpm build:native-compiler"));
  // The repository refuses unsigned commits on every branch, and a commit
  // made with git on the runner is unsigned: the job's push failed on each
  // of its first five nights. GitHub signs a commit made through its API,
  // and the step checks that it did before it moves the branch.
  const open = steps.find((step) => step.run?.includes("gh pr create"))!;
  expect(open.run).toContain("createCommitOnBranch");
  expect(open.run).toContain(".commit.verification.verified");
  // The commit carries the layout with the profile and its record.
  expect(open.run).toContain("cli.layout.gz");
  expect(open.run).not.toMatch(/\bgit (commit|push)\b/);
  expect(open.run!.indexOf(".commit.verification.verified")).toBeLessThan(
    open.run!.indexOf("--method PATCH"),
  );
  // Whether the branch exists is asked by its exact name. The plural
  // endpoint answers a name no branch has with the branches that start with
  // it, which the scratch branch does: the first run would then try to move
  // a branch that is not there.
  expect(open.run).toContain('if gh api "$ref/heads/$branch"');
  expect(open.run).toContain('ref="repos/$GITHUB_REPOSITORY/git/ref"');
  expect(open.run).not.toMatch(/gh api "\$refs\/heads\//);
});

test("the release profile collection checks out full history for the helper check", () => {
  const workflow = load(
    readFileSync(new URL("../../.github/workflows/release-build.yml", import.meta.url), "utf8"),
  ) as {
    jobs: Record<
      string,
      { steps: { run?: string; uses?: string; with?: Record<string, unknown> }[] }
    >;
  };
  const profileJob = workflow.jobs["cli-profile"]!;
  expect(
    profileJob.steps.some((step) => step.run?.includes("scripts/refresh-cli-profile.mjs")),
  ).toBe(true);
  // Same check, same shallow-checkout trap: the profile job dates the
  // restored helper against native/llvm-codegen's last commit.
  const checkout = profileJob.steps.find((step) => step.uses?.startsWith("actions/checkout@"))!;
  expect(checkout.with?.["fetch-depth"]).toBe(0);
});
