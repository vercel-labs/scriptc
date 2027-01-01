import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { expect, test } from "vitest";

type Job = {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: { id?: string; name?: string; if?: string; run?: string; uses?: string }[];
};
const workflow = load(
  readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
) as { jobs: Record<string, Job> };
const scopeJob = workflow.jobs.validation_scope!;
const scopeScript = scopeJob.steps!.find((step) => step.id === "scope")!.run!;
// Validation jobs that run only nightly and on manual runs, outside the
// required check (the shape overlay over the real-package suites).
const nightlyJobs = ["shape_overlay_native", "shape_overlay"];
const heavyJobs = Object.keys(workflow.jobs).filter(
  (name) =>
    !["validation_scope", "code_quality", "registry_claims", "test", ...nightlyJobs].includes(name),
);

const repository = "vercel-labs/scriptc";
const stacked = (base: string, position = 3) => ({
  repository: { full_name: repository },
  pull_request: {
    author_association: "MEMBER",
    head: { repo: { full_name: repository } },
    base: { ref: base, repo: { full_name: repository } },
    stack: { base: { ref: "main" }, position },
  },
});
const upper = stacked("feature/lower");

function runScope(eventName: string, event: unknown) {
  return runScopeOutputs(eventName, event).replace(/^tier=.*\n/m, "");
}

function runScopeOutputs(eventName: string, event: unknown, sha = "", gatePresent = "true") {
  const directory = mkdtempSync(join(tmpdir(), "ci-stack-scope-"));
  try {
    const eventPath = join(directory, "event.json");
    const outputPath = join(directory, "output");
    writeFileSync(eventPath, JSON.stringify(event));
    writeFileSync(outputPath, "");
    // Execute the actual workflow step, rather than a second copy of its policy.
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", scopeScript], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: eventName,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputPath,
        GITHUB_SHA: sha,
        GATE_PRESENT: gatePresent,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    return readFileSync(outputPath, "utf8");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.each([
  ["ordinary PR", "pull_request", { pull_request: { base: { ref: "main" } } }, true],
  ["bottom layer", "pull_request", stacked("main", 1), true],
  ["new bottom after a merge", "pull_request", stacked("main", 2), true],
  ["upper layer", "pull_request", upper, false],
  [
    "a PR into the default branch whose stack names another base",
    "pull_request",
    {
      ...stacked("main"),
      repository: { full_name: repository, default_branch: "main" },
      pull_request: { ...stacked("main").pull_request, stack: { base: { ref: "ni/base" } } },
    },
    true,
  ],
  [
    "upper layer with the default branch known",
    "pull_request",
    { ...upper, repository: { full_name: repository, default_branch: "main" } },
    false,
  ],
  ["main push", "push", {}, true],
  ["push with stack metadata", "push", upper, true],
  ["merge queue group", "merge_group", upper, true],
  ["missing PR", "pull_request", {}, true],
  ["missing repository", "pull_request", { pull_request: upper.pull_request }, true],
  ["empty repository", "pull_request", { ...upper, repository: { full_name: "" } }, true],
  [
    "missing stack base",
    "pull_request",
    { ...upper, pull_request: { ...upper.pull_request, stack: {} } },
    true,
  ],
  [
    "empty stack base",
    "pull_request",
    { ...upper, pull_request: { ...upper.pull_request, stack: { base: { ref: "" } } } },
    true,
  ],
  [
    "invalid stack base",
    "pull_request",
    { ...upper, pull_request: { ...upper.pull_request, stack: { base: { ref: 42 } } } },
    true,
  ],
  [
    "missing PR base",
    "pull_request",
    { ...upper, pull_request: { ...upper.pull_request, base: undefined } },
    true,
  ],
  ["empty PR base", "pull_request", stacked(""), true],
  [
    "missing head repository",
    "pull_request",
    { ...upper, pull_request: { ...upper.pull_request, head: { repo: null } } },
    true,
  ],
  [
    "different base repository",
    "pull_request",
    {
      ...upper,
      pull_request: {
        ...upper.pull_request,
        base: { ref: "feature/lower", repo: { full_name: "someone/scriptc" } },
      },
    },
    true,
  ],
])("CI selects the correct scope for %s", (_name, eventName, event, full) => {
  expect(runScope(eventName as string, event)).toBe(`full=${full}\n`);
});

test.each(["OWNER", "MEMBER", "COLLABORATOR"])(
  "only trusted same-repository %s stacks can defer full CI",
  (association) => {
    const event = {
      ...upper,
      pull_request: { ...upper.pull_request, author_association: association },
    };
    expect(runScope("pull_request", event)).toBe("full=false\n");
    expect(
      runScope("pull_request", {
        ...event,
        pull_request: {
          ...event.pull_request,
          head: { repo: { full_name: "someone/scriptc" } },
        },
      }),
    ).toBe("full=true\n");
  },
);

test.each(["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE", "unknown", undefined])(
  "outside contributors with association %s retain full CI",
  (association) => {
    expect(
      runScope("pull_request", {
        ...upper,
        pull_request: { ...upper.pull_request, author_association: association },
      }),
    ).toBe("full=true\n");
  },
);

test("scope selection treats branch metadata as data, without executing it", () => {
  expect(runScope("pull_request", stacked("feature/$(exit 1)\n'\"; exit 1"))).toBe("full=false\n");
  expect(scopeScript).not.toContain("${{");
  expect(scopeJob.permissions).toEqual({ contents: "read" });
  expect(scopeJob.steps).toHaveLength(1);
  expect(scopeScript).not.toContain("scripts/ci-stack-scope");
});

const full = "needs.validation_scope.outputs.full == 'true'";
const laneNames = [
  "linux",
  "macos",
  "effects",
  "bootstrap",
  "profile",
  "islands",
  "macos_smoke",
  "fast",
  "ir_contract",
  "frontend_python",
  "frontend_go",
];
const laneOf = (name: string) => {
  const condition = workflow.jobs[name]!.if ?? "";
  return laneNames.find((lane) => condition.includes(`needs.lanes.outputs.${lane} == 'true'`));
};

test("a pull request runs the fast tier unless the ci:full label asks for the full suite", () => {
  const ordinary = {
    repository: { full_name: repository, default_branch: "main" },
    pull_request: {
      author_association: "MEMBER",
      head: { repo: { full_name: repository } },
      base: { ref: "main", repo: { full_name: repository } },
      labels: [{ name: "enhancement" }],
    },
  };
  expect(runScopeOutputs("pull_request", ordinary)).toBe("full=true\ntier=fast\n");
  // The ci:full label asks for the full suite in the pull request's own run.
  const labeled = {
    ...ordinary,
    pull_request: { ...ordinary.pull_request, labels: [{ name: "ci:full" }] },
  };
  expect(runScopeOutputs("pull_request", labeled)).toBe("full=true\ntier=full\n");
  // A fork's pull request runs the fast tier too: nothing is dispatched on its branch.
  const fork = {
    ...ordinary,
    pull_request: { ...ordinary.pull_request, head: { repo: { full_name: "someone/scriptc" } } },
  };
  expect(runScopeOutputs("pull_request", fork)).toBe("full=true\ntier=fast\n");
  for (const eventName of ["push", "merge_group", "schedule"])
    expect(runScopeOutputs(eventName, { repository: ordinary.repository }), eventName).toBe(
      "full=true\ntier=full\n",
    );
  // A hand-dispatched full tier names the commit it runs on, and does nothing once the branch moved on.
  const gated = { repository: ordinary.repository, inputs: { pr: "12", sha: "abc", scope: "all" } };
  expect(runScopeOutputs("workflow_dispatch", gated, "abc")).toBe("full=true\ntier=full\n");
  expect(runScopeOutputs("workflow_dispatch", gated, "def")).toBe("full=false\ntier=superseded\n");
  const manual = { repository: ordinary.repository, inputs: { pr: "", sha: "", scope: "all" } };
  expect(runScopeOutputs("workflow_dispatch", manual, "def")).toBe("full=true\ntier=full\n");
});

test("a superseded dispatch passes the required check and reports no status", () => {
  const superseded = runGate("false", {}, undefined, "superseded");
  expect(superseded.status).toBe(0);
  expect(superseded.stdout).toContain("its new head runs its own CI");
  // The required check writes no commit status of its own.
  expect(workflow.jobs.test!.steps!.some((step) => step.name === "Report ci/full")).toBe(false);
});

test("nightly validation jobs run only on schedule or manual runs, outside the required check", () => {
  for (const name of nightlyJobs) {
    expect(workflow.jobs[name], name).toBeDefined();
    // A post-merge call (only_lane) starts from a schedule or manual caller too, and runs none of them.
    expect(workflow.jobs[name]!.if, name).toBe(
      "${{ !inputs.only_lane && (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' && inputs.pr == '') }}",
    );
    expect(workflow.jobs.test!.needs, name).not.toContain(name);
  }
});

test("every CI job is gated and included in the required test check", () => {
  for (const name of heavyJobs) {
    const job = workflow.jobs[name]!;
    expect(job.needs, name).toContain("validation_scope");
    expect(job.if, name).toBeDefined();
    // The stack scope gates every lane job; the queue and post guards decide the tier on top of it.
    expect(job.if, name).toContain(full);
    expect(workflow.jobs.test!.needs, name).toContain(name);
  }
  expect(workflow.jobs.lanes!.if).toBe(`\${{ ${full} }}`);
  expect(workflow.jobs.queue_plan!.if).toBe(
    `\${{ ${full} && needs.lanes.outputs.linux == 'true' }}`,
  );
  expect(workflow.jobs.code_quality!.if).toBeUndefined();
  expect(workflow.jobs.registry_claims!.if).toBe(
    "${{ github.event_name == 'pull_request' || github.event_name == 'merge_group' }}",
  );
  expect(workflow.jobs.test!.needs).toContain("validation_scope");
  expect(workflow.jobs.test!.needs).toContain("code_quality");
  expect(workflow.jobs.test!.needs).toContain("registry_claims");
  // A skipped required job reports success, so aggregate even on cancellation.
  expect(workflow.jobs.test!.if).toBe("${{ always() }}");
});

test("the queue runs the fast gate, and a push to main runs the full suite including plain and sanitized shards", () => {
  // Every job whose lane the queue no longer runs is switched off there; the plain shards, their build and the
  // checks above them are what is left.
  const postOnly = [
    "tests_macos_smoke",
    "effects",
    "island_conformance",
    "coverage",
    "three_nodes_san",
    "native_frontend_san",
    "bootstrap_seed_plain",
    "bootstrap_seed_san",
    "native_compiler",
    "bootstrap_plain",
    "bootstrap_san",
    "linux_host_clang",
    "checker_identity",
    "llvm_artifacts_linux_x64",
    "llvm_artifacts_linux_x64_musl",
    "llvm_artifacts_linux_x64_wasi",
    "windows_cli",
    "llvm_artifacts_windows_x64",
    "mobile_runtime_packs",
  ];
  for (const name of postOnly)
    expect(workflow.jobs[name]!.if, name).toContain("needs.lanes.outputs.queue != 'true'");
  // The merge queue runs the plain flavor only, with the shard list the plan job reports; a push to main runs both
  // the 20 plain shards and the 30 sanitized shards.
  const tests = workflow.jobs.tests!;
  expect(tests.if).not.toContain("post != 'true'");
  expect(tests.strategy!.matrix!.flavor).toContain("needs.lanes.outputs.queue == 'true'");
  expect(tests.strategy!.matrix!.flavor).not.toContain("needs.lanes.outputs.post == 'true'");
  expect(tests.strategy!.matrix!.flavor).toContain('fromJSON(\'["plain", "san"]\')');
  expect(tests.strategy!.matrix!.shard).toContain("needs.queue_plan.outputs.plain_shards");
  expect(tests.needs).toContain("queue_plan");
  // The full parity sweep is off in the queue; the baseline completeness pass runs in code_quality, which every
  // tier needs.
  expect(workflow.jobs.ts7_parity!.if).toContain("needs.lanes.outputs.queue != 'true'");
  expect(workflow.jobs.code_quality!.steps!.map((step) => step.run)).toContain(
    "pnpm test:ts7 --baselines-only",
  );
});

test("a lane the base revision's selector does not name leaves its job off", () => {
  // A pull request runs the base revision's selector, and one older than a
  // lane emits no output for it. Off keeps the required check passing on that
  // skip; an empty lane would fail it.
  // effect_shards is not a lane: it names the shards of the effects lane, and
  // every shard when the selector says nothing (ci-lanes.test.ts).
  const {
    effect_shards: effectShards,
    effect_shards_total: effectShardsTotal,
    ...outputs
  } = workflow.jobs.lanes!.outputs!;
  expect(effectShards).toBeDefined();
  // Not a lane: the denominator the effects job runs its shards with.
  expect(effectShardsTotal).toContain("steps.effects.outputs.total");
  // E1 and Stage 4 add outputs when this lands on top of them; accept them when present.
  const optional = ["attested", "complete", "urgent"].filter((key) => key in outputs);
  const expected = [
    "bootstrap",
    "effects",
    "fast",
    "frontend_go",
    "frontend_python",
    "gate_build",
    "ir_contract",
    "islands",
    "linux",
    "macos",
    "macos_smoke",
    "post",
    "profile",
    "queue",
    "self_build",
    ...optional,
  ];
  expect(Object.keys(outputs).sort()).toEqual(expected.sort());
  for (const [lane, output] of Object.entries(outputs))
    // `complete` comes from the following step, not the selector.
    if (lane !== "complete")
      expect(output, lane).toBe(`\${{ steps.lanes.outputs.${lane} || 'false' }}`);
});

// The jobs each tier requires. Everything else is skipped there, and a skip is not a failure unless the job is
// in that tier's set.
const queueJobs = new Set([
  "validation_scope",
  "lanes",
  "queue_plan",
  "code_quality",
  "native_linux",
  "tests",
  "ir_contract",
  "frontend_python",
  "frontend_go",
]);
const postJobs = new Set([
  "validation_scope",
  "lanes",
  "queue_plan",
  "code_quality",
  "native_linux",
  "tests",
  "ir_contract",
  "frontend_python",
  "frontend_go",
  "native_compiler",
  "effects",
  "island_conformance",
  "three_nodes_san",
  "coverage",
  "native_frontend_san",
  "bootstrap_seed_plain",
  "bootstrap_seed_san",
  "bootstrap_plain",
  "bootstrap_san",
  "linux_host_clang",
  "ts7_parity",
  "checker_identity",
  "llvm_artifacts_linux_x64",
  "llvm_artifacts_linux_x64_musl",
  "llvm_artifacts_linux_x64_wasi",
  "tests_macos_smoke",
  "windows_cli",
  "llvm_artifacts_windows_x64",
  "mobile_runtime_packs",
]);

function runGate(
  full: string,
  results: Record<string, string> = {},
  lanes: Record<string, string> = {
    linux: "true",
    macos: "true",
    effects: "true",
    bootstrap: "true",
    macos_smoke: "true",
    fast: "true",
    self_build: "true",
    ir_contract: "true",
    frontend_python: "true",
    frontend_go: "true",
  },
  tier = "full",
  mode: "full" | "queue" | "post" = "full",
) {
  const tierOutputs =
    mode === "queue"
      ? { queue: "true", post: "false" }
      : mode === "post"
        ? { queue: "false", post: "true" }
        : { queue: "false", post: "false" };
  const needs = Object.fromEntries(
    (workflow.jobs.test!.needs as string[]).map((name) => {
      const lane = laneOf(name);
      const skipped =
        full === "false"
          ? heavyJobs.includes(name)
          : mode === "queue"
            ? !queueJobs.has(name)
            : mode === "post"
              ? !postJobs.has(name)
              : lane !== undefined && lanes[lane] === "false";
      return [
        name,
        {
          result: results[name] ?? (skipped ? "skipped" : "success"),
          outputs: { full, tier, ...lanes, ...tierOutputs },
        },
      ];
    }),
  );
  const script = workflow.jobs
    .test!.steps!.find((step) => step.run)!
    .run!.replace(
      /\$\{\{ needs\.(\w+)\.(result|outputs\.\w+) \}\}/g,
      (_expression, name: string, field: string) =>
        field === "result"
          ? needs[name]!.result
          : (needs[name]!.outputs as Record<string, string>)[field.slice("outputs.".length)]!,
    );
  expect(script).not.toContain("${{");
  return spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], { encoding: "utf8" });
}

test("the fast tier needs no gate on the default branch, and other events never take it", () => {
  const ordinary = {
    repository: { full_name: repository, default_branch: "main" },
    pull_request: {
      author_association: "MEMBER",
      head: { repo: { full_name: repository } },
      base: { ref: "main", repo: { full_name: repository } },
      labels: [],
    },
  };
  expect(runScopeOutputs("pull_request", ordinary)).toBe("full=true\ntier=fast\n");
  // The label asks for the full suite in the pull request's own run.
  const labeled = {
    ...ordinary,
    pull_request: { ...ordinary.pull_request, labels: [{ name: "ci:full" }] },
  };
  expect(runScopeOutputs("pull_request", labeled)).toBe("full=true\ntier=full\n");
  expect(runScopeOutputs("push", { repository: ordinary.repository })).toBe(
    "full=true\ntier=full\n",
  );
});

test("the required test check passes only after full validation", () => {
  expect(runGate("true").status).toBe(0);
  // A lane that is off may skip its jobs; a lane that is on may not.
  const linuxOnly = {
    linux: "true",
    macos: "false",
    effects: "false",
    bootstrap: "false",
    macos_smoke: "false",
    ir_contract: "false",
    frontend_python: "false",
    frontend_go: "false",
  };
  expect(runGate("true", {}, linuxOnly).status).toBe(0);
  expect(runGate("true", { tests_macos: "skipped" }).status).toBe(1);
  // A push to main runs the macOS smoke job in place of the macOS lane.
  const mainPush = {
    linux: "true",
    macos: "false",
    effects: "true",
    bootstrap: "true",
    macos_smoke: "true",
    ir_contract: "true",
    frontend_python: "true",
    frontend_go: "true",
  };
  expect(runGate("true", {}, mainPush).status).toBe(0);
  expect(runGate("true", { tests_macos_smoke: "skipped" }, mainPush).status).toBe(1);
  expect(runGate("true", { tests_macos_smoke: "failure" }, mainPush).status).toBe(1);
  expect(runGate("true", { effects: "failure" }, linuxOnly).status).toBe(1);
  expect(runGate("true", { lanes: "failure" }).status).toBe(1);
  const deferred = runGate("false");
  expect(deferred.status).toBe(1);
  expect(deferred.stdout).toContain("Merge the stack from the bottom up");
  // Even a green top layer cannot make untested middle layers mergeable.
  expect(
    runGate("false", Object.fromEntries(heavyJobs.map((name) => [name, "success"]))).status,
  ).toBe(1);
});

test("the light PR tier passes the required check on code_quality and registry_claims with every heavy lane off", () => {
  const lightTier = {
    linux: "false",
    macos: "false",
    effects: "false",
    bootstrap: "false",
    profile: "false",
    islands: "false",
    macos_smoke: "false",
    fast: "false",
    self_build: "false",
    gate_build: "false",
    ir_contract: "false",
    frontend_python: "false",
    frontend_go: "false",
  };
  expect(runGate("true", {}, lightTier, "fast").status).toBe(0);
  // queue_plan is skipped when linux is off, and failing or cancelled registry_claims fails the gate.
  expect(runGate("true", { queue_plan: "skipped" }, lightTier, "fast").status).toBe(0);
  for (const result of ["failure", "cancelled"])
    expect(runGate("true", { registry_claims: result }, lightTier, "fast").status, result).toBe(1);
  // Path-selected zero-LLVM checks still fail the gate when selected and red.
  const irPr = { ...lightTier, ir_contract: "true", frontend_go: "true" };
  expect(runGate("true", {}, irPr, "fast").status).toBe(0);
  expect(runGate("true", { ir_contract: "failure" }, irPr, "fast").status).toBe(1);
  expect(runGate("true", { frontend_go: "failure" }, irPr, "fast").status).toBe(1);
});

test("the canary tier passes on the light gate without heavy lanes", () => {
  const canaryTier = {
    linux: "false",
    macos: "false",
    effects: "false",
    bootstrap: "false",
    profile: "false",
    islands: "false",
    macos_smoke: "false",
    fast: "false",
    self_build: "false",
    gate_build: "false",
    ir_contract: "false",
    frontend_python: "false",
    frontend_go: "false",
  };
  expect(runGate("true", {}, canaryTier, "canary").status).toBe(0);
  expect(runGate("true", { code_quality: "failure" }, canaryTier, "canary").status).toBe(1);
});

test("the fast tier's gate requires its Linux smoke and its parity sweep, and reports its corpus sample", () => {
  const fastTier = {
    linux: "false",
    macos: "false",
    effects: "false",
    bootstrap: "false",
    profile: "false",
    islands: "false",
    macos_smoke: "false",
    fast: "true",
    self_build: "false",
    gate_build: "true",
    ir_contract: "false",
    frontend_python: "false",
    frontend_go: "false",
  };
  expect(runGate("true", {}, fastTier, "fast").status).toBe(0);
  for (const result of ["failure", "cancelled", "skipped"])
    expect(runGate("true", { gate_smoke_linux: result }, fastTier, "fast").status, result).toBe(1);
  // The corpus sample and the parity sweep run after a merge until canary is green: a red corpus and the two
  // parity cases at the base make them fail for reasons a change did not cause, so the aggregate accepts either
  // result and a pull request pays neither. Putting them back in the gate is one condition each in ci.yml.
  for (const job of ["gate_sample", "gate_ts7"])
    for (const result of ["failure", "cancelled", "skipped"])
      expect(runGate("true", { [job]: result }, fastTier, "fast").status, `${job}: ${result}`).toBe(
        0,
      );
  // The Windows smoke is not the gate's: it stays on the Linux lane, which a fast-tier pull request turns off, so
  // its usual result there is a skip, which the lane helper forgives. It does not forgive a failed or cancelled
  // job whose lane is off - and a cancelled one is what a 30-minute-timeout job leaves on a cold cache, which is
  // why the fast tier must not turn this lane on.
  for (const result of ["failure", "cancelled"])
    expect(runGate("true", { windows_cli: result }, fastTier, "fast").status, result).toBe(1);
  // The gate's Linux packages are built for it when no other lane asks for them.
  expect(runGate("true", { native_linux: "failure" }, fastTier, "fast").status).toBe(1);
  // A run with every lane on leaves the gate's own jobs off and requires their suites instead.
  const fullRun = {
    linux: "true",
    macos: "true",
    effects: "true",
    bootstrap: "true",
    profile: "true",
    islands: "true",
    macos_smoke: "true",
    fast: "false",
    self_build: "true",
    gate_build: "false",
    ir_contract: "true",
    frontend_python: "true",
    frontend_go: "true",
  };
  for (const job of ["gate_sample", "gate_smoke_linux", "gate_ts7"])
    expect(runGate("true", { [job]: "skipped" }, fullRun).status, job).toBe(0);
});

test("full validation rejects any failed, cancelled or skipped expensive job", () => {
  // gate_sample and gate_ts7 report until canary is green (the comments above them say why), so their results do
  // not decide a merge; every other job does.
  for (const job of heavyJobs.filter((name) => name !== "gate_sample" && name !== "gate_ts7"))
    for (const result of ["failure", "cancelled", "skipped"])
      expect(runGate("true", { [job]: result }).status, `${job}: ${result}`).toBe(1);
});

test("a selected contract or frontend lane failing fails the required check in every mode", () => {
  const selected = {
    linux: "true",
    macos: "false",
    effects: "true",
    bootstrap: "true",
    profile: "true",
    islands: "true",
    macos_smoke: "true",
    fast: "false",
    ir_contract: "true",
    frontend_python: "true",
    frontend_go: "true",
  };
  for (const mode of ["full", "queue", "post"] as const)
    for (const job of ["ir_contract", "frontend_python", "frontend_go"])
      expect(
        runGate("true", { [job]: "failure" }, selected, "full", mode).status,
        `${mode}: ${job}`,
      ).toBe(1);
  // A lane that is off may skip its job in every mode.
  const off = {
    ...selected,
    ir_contract: "false",
    frontend_python: "false",
    frontend_go: "false",
  };
  for (const mode of ["full", "queue", "post"] as const)
    expect(runGate("true", {}, off, "full", mode).status, mode).toBe(0);
});

test("the merge queue's required check passes on the fast gate alone", () => {
  const queue = {
    linux: "true",
    macos: "false",
    effects: "false",
    bootstrap: "false",
    profile: "false",
    islands: "false",
    macos_smoke: "false",
    fast: "false",
    ir_contract: "true",
    frontend_python: "true",
    frontend_go: "true",
  };
  expect(runGate("true", {}, queue, "full", "queue").status).toBe(0);
  for (const job of ["queue_plan", "native_linux", "tests"])
    expect(runGate("true", { [job]: "failure" }, queue, "full", "queue").status, job).toBe(1);
  // A job the queue leaves to the post-merge run is skipped there, and a skip is not a failure.
  expect(runGate("true", { effects: "failure" }, queue, "full", "queue").status).toBe(0);
});

test("a push to main requires the global lanes, including the sanitized shards", () => {
  const post = {
    linux: "true",
    macos: "false",
    effects: "true",
    bootstrap: "true",
    profile: "true",
    islands: "true",
    macos_smoke: "true",
    fast: "false",
    ir_contract: "true",
    frontend_python: "true",
    frontend_go: "true",
  };
  expect(runGate("true", {}, post, "full", "post").status).toBe(0);
  for (const job of [
    "native_linux",
    "tests",
    "effects",
    "island_conformance",
    "bootstrap_seed_plain",
    "bootstrap_seed_san",
    "bootstrap_plain",
    "bootstrap_san",
    "native_compiler",
    "checker_identity",
    "ts7_parity",
    "windows_cli",
    "mobile_runtime_packs",
    "tests_macos_smoke",
  ])
    expect(runGate("true", { [job]: "failure" }, post, "full", "post").status, job).toBe(1);
  expect(runGate("true", { tests_macos_smoke: "skipped" }, post, "full", "post").status).toBe(1);
});

test("both scopes require successful planning and code quality", () => {
  for (const full of ["true", "false"])
    for (const job of ["validation_scope", "code_quality"])
      for (const result of ["failure", "cancelled", "skipped"])
        expect(runGate(full, { [job]: result }).status, `${full}: ${job}: ${result}`).toBe(1);
  for (const full of ["", "unknown"]) expect(runGate(full).status).toBe(1);
});
