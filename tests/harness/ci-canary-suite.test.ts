import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import {
  CANARY_CASE_SHARDED,
  CANARY_SUITES,
  assertPrivateDirectory,
  canaryCommand,
  privateTemporaryDirectory,
  canaryShardPlan,
  canarySuites,
  canaryWholeFiles,
} from "../../scripts/ci/canary-suite.mjs";

const workflow = load(
  readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
) as {
  jobs: Record<
    string,
    {
      steps?: { name?: string; if?: string; run?: string }[];
    }
  >;
};

const repoFile = (path: string) => new URL(`../../${path}`, import.meta.url);

test("the canary suites exist, are test files, and are unique", () => {
  expect(CANARY_SUITES.length).toBeGreaterThan(0);
  expect(new Set(CANARY_SUITES).size).toBe(CANARY_SUITES.length);
  for (const file of CANARY_SUITES) {
    expect(file, `${file} is a test file`).toMatch(/\.test\.ts$/);
    expect(existsSync(repoFile(file)), `${file} exists`).toBe(true);
  }
});

test("the canary tier runs through the suite script", () => {
  const steps = workflow.jobs.fast_tests!.steps ?? [];
  const step = steps.find(
    (candidate) => candidate.name === "Canary source-rule and snapshot tests",
  );
  expect(step, "the canary step is in the fast_tests job").toBeDefined();
  expect(step!.if).toContain("needs.validation_scope.outputs.tier == 'canary'");
  expect(step!.run!.trim()).toBe("node scripts/ci/canary-suite.mjs --shards 4");
  // The workflow no longer names suites itself: the script is the one list both the workflow and a local run use.
  expect(step!.run).not.toContain("pnpm test");
});

test("the script builds the same command the workflow used to spell out", () => {
  expect(canaryCommand()).toEqual(["pnpm", "test", ...CANARY_SUITES]);
  expect(canarySuites()).toEqual(CANARY_SUITES);
  expect(canarySuites()).not.toBe(CANARY_SUITES);
});

test("a sharded canary run covers every suite exactly once", () => {
  const plan = canaryShardPlan(4);
  expect(plan).toHaveLength(4);
  const whole = canaryWholeFiles();
  expect(whole).not.toContain(CANARY_CASE_SHARDED[0]);
  // Every whole-file suite is on exactly one shard.
  const placed = plan.flatMap((shard) => shard.files.filter((file) => whole.includes(file)));
  expect(placed.sort()).toEqual([...whole].sort());
  expect(new Set(placed).size).toBe(whole.length);
  // Every case-sharded suite runs on every shard, with its own slice.
  for (const shard of plan) {
    for (const file of CANARY_CASE_SHARDED) expect(shard.files).toContain(file);
    expect(shard.files.length).toBe(new Set(shard.files).size);
    expect(shard.env["SCRIPTC_CANARY_SHARD"]).toMatch(/^[1-4]\/4$/);
    expect(shard.env["SCRIPTC_TEST_WORKERS"]).toBe("1");
  }
  expect(new Set(plan.map((shard) => shard.env["SCRIPTC_CANARY_SHARD"]))).toEqual(
    new Set(["1/4", "2/4", "3/4", "4/4"]),
  );
  // The union of the shards is the whole suite.
  expect(new Set(plan.flatMap((shard) => shard.files))).toEqual(new Set(CANARY_SUITES));
});

test("one shard is the unchanged whole-suite run", () => {
  expect(canaryShardPlan(1)).toEqual([{ label: "canary", files: CANARY_SUITES, env: {} }]);
  expect(() => canaryShardPlan(0)).toThrow();
});

test("the script lists its shard plan", () => {
  const result = spawnSync(
    "node",
    [
      new URL("../../scripts/ci/canary-suite.mjs", import.meta.url).pathname,
      "--shards",
      "2",
      "--shard-plan",
    ],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("canary 1/2");
  expect(result.stdout).toContain("canary 2/2");
  for (const file of CANARY_CASE_SHARDED) expect(result.stdout).toContain(file);
});

test("the script lists its suites", () => {
  const result = spawnSync(
    "node",
    [new URL("../../scripts/ci/canary-suite.mjs", import.meta.url).pathname, "--list"],
    { encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n")).toEqual(CANARY_SUITES);
});

test("a shard root is made fresh under a name no other user can predict", () => {
  const a = privateTemporaryDirectory(tmpdir(), "scriptc-canary-test-");
  const b = privateTemporaryDirectory(tmpdir(), "scriptc-canary-test-");
  expect(a).not.toBe(b);
  expect(() => assertPrivateDirectory(a)).not.toThrow();
  expect(() => assertPrivateDirectory(join(a, "tmp"))).not.toThrow();
});

test("the check refuses a shard root that is a symlink", () => {
  const target = mkdtempSync(join(tmpdir(), "scriptc-canary-test-"));
  const link = join(mkdtempSync(join(tmpdir(), "scriptc-canary-test-")), "root");
  symlinkSync(target, link);
  expect(() => assertPrivateDirectory(link)).toThrow(/not a directory/);
});

test("the check refuses a shard root another user could open", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-canary-test-"));
  chmodSync(dir, 0o755);
  expect(() => assertPrivateDirectory(dir)).toThrow(/not mode 0700/);
});
