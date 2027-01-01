import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import {
  effectShardCount,
  effectShardList,
  effectShardTotal,
  select,
} from "../../scripts/ci-lanes.mjs";
import { darwinCorpusFiles, darwinFiles } from "../../scripts/ci-test-plan.mjs";

type Job = {
  if?: string;
  "runs-on"?: string;
  outputs?: Record<string, string>;
  env?: Record<string, string>;
  strategy?: { matrix?: { shard?: unknown; include?: { runner?: string }[] } };
  steps: { id?: string; run?: string; env?: Record<string, string> }[];
};
const workflow = load(
  readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
) as { on: { workflow_dispatch: { inputs: Record<string, unknown> } }; jobs: Record<string, Job> };
const lanesScript = workflow.jobs["lanes"]!.steps.find((step) => step.id === "lanes")!.run!;

type Selection = { on: Record<string, boolean>; reasons: string[] };
const lanesOf = (files: string[], lines: { file: string; text: string }[] = []) =>
  (select(files, lines) as Selection).on;

// The table below states the lanes a change turns on; every lane it does not name is off.
const ALL_LANES = [
  "linux",
  "macos",
  "effects",
  "bootstrap",
  "profile",
  "islands",
  "self_build",
  "ir_contract",
  "frontend_python",
  "frontend_go",
] as const;
const withDefaults = (expected: Record<string, boolean | undefined>) =>
  Object.fromEntries(ALL_LANES.map((lane) => [lane, expected[lane] ?? false]));

test.each([
  [
    "a compiler change",
    ["packages/compiler/src/backend/emit.ts"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: true,
      islands: false,
      self_build: true,
    },
  ],
  [
    "a compiler test",
    ["packages/compiler/test/emit.test.ts"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "a refreshed profile",
    ["packages/compiler/native/cli.profdata.gz"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: true,
      islands: false,
      self_build: false,
    },
  ],
  [
    "a raised self-compile budget",
    ["scripts/self-compile-budget.json"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: true,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the probe that measures the self-compile's heap",
    ["scripts/self-compile-heap-probe.mjs"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: true,
      islands: false,
      self_build: false,
    },
  ],
  [
    "a Python frontend change",
    ["frontends/python/prog.py"],
    {
      frontend_python: true,
    },
  ],
  [
    "the Python conformance corpus",
    ["conformance/python/m1/hello.py"],
    {
      frontend_python: true,
    },
  ],
  [
    "a Go frontend change",
    ["frontends/go/main.go"],
    {
      frontend_go: true,
    },
  ],
  [
    "the Go conformance corpus",
    ["conformance/go/m1/hello.go"],
    {
      frontend_go: true,
    },
  ],
  [
    "the IR types",
    ["packages/compiler/src/ir/ir.ts"],
    {
      linux: true,
      effects: true,
      profile: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "the experimental IR entry",
    ["packages/experimental/src/index.ts"],
    {
      linux: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "the IR format document",
    ["docs/content/docs/ir-format.mdx"],
    {
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "the IR conformance fixtures",
    ["conformance/ir/golden/empty.json"],
    {
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "a frontend change beside a TypeScript test",
    ["frontends/python/prog.py", "packages/compiler/test/emit.test.ts"],
    {
      linux: true,
      frontend_python: true,
    },
  ],
  [
    "a runtime C change",
    ["packages/runtime/src/scr_array.c"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "a corpus program",
    ["tests/corpus/1234-example.ts"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "documentation only",
    ["docs/content/guide.mdx", "README.md"],
    {
      linux: false,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "a darwin package",
    ["packages/runtime-darwin-arm64/scripts/build.mjs"],
    {
      linux: true,
      macos: true,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the LLVM helper",
    ["native/llvm-codegen/src/emit.cpp"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: false,
      profile: true,
      islands: false,
      self_build: false,
    },
  ],
  [
    "a darwin test file",
    ["tests/harness/ffi-frameworks.test.ts"],
    {
      linux: true,
      macos: true,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the kqueue event loop",
    ["packages/runtime/src/scr_loop_kqueue.c"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the runtime's platform header",
    ["packages/runtime/src/scr_platform.h"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the Effect harness",
    ["tests/harness/effect.test.ts"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: false,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the bootstrap scripts",
    ["scripts/build-native-cli.mts"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: true,
      profile: true,
      islands: false,
      self_build: false,
    },
  ],
  [
    "the island decision",
    ["packages/compiler/src/node-islands/policy.ts"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: true,
      islands: true,
      self_build: true,
    },
  ],
  [
    "the island boundary lowering",
    ["packages/compiler/src/frontend/lowering/lower-node-island.ts"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: true,
      islands: true,
      self_build: true,
    },
  ],
  [
    "an island runtime unit",
    ["packages/runtime/src/scr_node_island_handle.c"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: false,
      islands: true,
      self_build: false,
    },
  ],
  [
    "the island host script",
    ["packages/runtime/src/scr_node_island_host.cjs"],
    {
      linux: true,
      macos: false,
      effects: true,
      bootstrap: false,
      profile: false,
      islands: true,
      self_build: false,
    },
  ],
  [
    "the libnode bridge",
    ["packages/libnode-common/bridge/scr_node_bridge.cc"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: true,
      self_build: false,
    },
  ],
  [
    "the island conformance list",
    ["tests/harness/island-conformance/known-failures.json"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: true,
      self_build: false,
    },
  ],
  [
    "an npm suite package",
    ["tests/fixtures/npm/node_modules/zod/index.js"],
    {
      linux: true,
      macos: false,
      effects: false,
      bootstrap: false,
      profile: false,
      islands: true,
      self_build: false,
    },
  ],
  [
    "CI configuration",
    [".github/workflows/ci.yml"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: true,
      profile: true,
      islands: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "this script",
    ["scripts/ci-lanes.mjs"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: true,
      profile: true,
      islands: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "a script the queue's plan runs",
    ["scripts/ci/queue-tests.mjs"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: true,
      profile: true,
      islands: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "the lockfile",
    ["pnpm-lock.yaml"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: true,
      profile: true,
      islands: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "a package manifest",
    ["packages/compiler/package.json"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: true,
      profile: true,
      islands: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
  [
    "the shard partitioner",
    ["tests/harness/shard.ts"],
    {
      linux: true,
      macos: true,
      effects: true,
      bootstrap: true,
      profile: true,
      islands: true,
      self_build: true,
      ir_contract: true,
      frontend_python: true,
      frontend_go: true,
    },
  ],
])("CI lanes for %s", (_name, files, expected) => {
  expect(lanesOf(files)).toEqual(withDefaults(expected as Record<string, boolean>));
});

test("the frontend lanes isolate in both directions", () => {
  // A TypeScript-only change starts none of the contract lanes.
  for (const file of [
    "packages/compiler/src/backend/emit.ts",
    "packages/compiler/test/emit.test.ts",
    "tests/corpus/1234-example.ts",
  ]) {
    const on = lanesOf([file]);
    expect(on.ir_contract, file).toBe(false);
    expect(on.frontend_python, file).toBe(false);
    expect(on.frontend_go, file).toBe(false);
  }
  // A Python-only or Go-only change runs its lane and no TypeScript lane.
  const python = lanesOf(["frontends/python/prog.py"]);
  const go = lanesOf(["conformance/go/m1/hello.go"]);
  for (const lane of [
    "linux",
    "macos",
    "effects",
    "bootstrap",
    "profile",
    "islands",
    "self_build",
    "ir_contract",
    "frontend_go",
  ] as const)
    expect(python[lane], lane).toBe(false);
  expect(python.frontend_python).toBe(true);
  for (const lane of [
    "linux",
    "macos",
    "effects",
    "bootstrap",
    "profile",
    "islands",
    "self_build",
    "ir_contract",
    "frontend_python",
  ] as const)
    expect(go[lane], lane).toBe(false);
  expect(go.frontend_go).toBe(true);
  // Every IR-contract path starts all three contract lanes.
  for (const file of [
    "packages/compiler/src/ir/ir.ts",
    "packages/experimental/ir.d.ts",
    "docs/content/docs/ir-format.mdx",
    "conformance/ir/golden/empty.json",
  ]) {
    const on = lanesOf([file]);
    expect(on.ir_contract, file).toBe(true);
    expect(on.frontend_python, file).toBe(true);
    expect(on.frontend_go, file).toBe(true);
  }
});

test("compiler and runtime changes sample one Effect shard; the Effect harness runs all sixteen", () => {
  const shards = (files: string[]) =>
    (select(files, []) as Selection & { effectShards: string }).effectShards;
  const every = Array.from({ length: effectShardCount }, (_, index) => index + 1);
  for (const file of [
    "packages/compiler/src/backend/emit.ts",
    "packages/runtime/src/scr_array.c",
    "native/llvm-codegen/src/emit.cpp",
  ]) {
    expect(lanesOf([file]).effects, file).toBe(true);
    expect(shards([file]), file).toBe("sample");
  }
  // The harness, its fixtures, or anything that runs every lane, with or
  // without a compiler change beside it.
  for (const file of [
    "tests/harness/effect4.test.ts",
    "tests/fixtures/effect/main.ts",
    ".github/workflows/ci.yml",
  ])
    for (const files of [[file], [file, "packages/compiler/src/backend/emit.ts"]]) {
      expect(lanesOf(files).effects, files.join()).toBe(true);
      expect(shards(files), files.join()).toBe("all");
    }
  // Compiler tests and corpus programs leave the lane off.
  for (const file of ["packages/compiler/test/emit.test.ts", "tests/corpus/1234-example.ts"])
    expect(lanesOf([file]).effects, file).toBe(false);
  expect(JSON.parse(effectShardList("all", "7"))).toEqual(every);
  // A pull request keeps one shard from push to push, and the numbers of
  // sixteen consecutive pull requests cover every shard.
  expect(JSON.parse(effectShardList("sample", "3104"))).toEqual([(3104 % effectShardCount) + 1]);
  expect(
    Array.from({ length: effectShardCount }, (_, index) =>
      JSON.parse(effectShardList("sample", String(3100 + index))),
    )
      .flat()
      .toSorted((a, b) => a - b),
  ).toEqual(every);
  for (const pr of [undefined, "", "x", "0", "-4"])
    expect(JSON.parse(effectShardList("sample", pr)), String(pr)).toEqual([1]);
});

test("the Effect job runs the shards the lane selection names", () => {
  const every = Array.from({ length: effectShardCount }, (_, index) => index + 1);
  const lanes = workflow.jobs["lanes"]!;
  const effects = workflow.jobs["effects"]!;
  // Pushes, the nightly sweep, manual runs and a base selector that predates
  // the sample name no shards: the job then runs all of them.
  const output = /^\$\{\{ steps\.lanes\.outputs\.effect_shards \|\| '(.*)' \}\}$/.exec(
    lanes.outputs!["effect_shards"]!,
  );
  expect(JSON.parse(output![1]!)).toEqual(every);
  expect(effects.strategy!.matrix!.shard).toBe(
    "${{ fromJSON(needs.lanes.outputs.effect_shards) }}",
  );
  // An older base selector emits sixteen shards; they run with a /16 denominator, and a sampled shard with /32.
  expect(effects.env!["SCRIPTC_TEST_SHARD"]).toBe(
    "${{ matrix.shard }}/${{ needs.lanes.outputs.effect_shards_total }}",
  );
  expect(lanes.outputs!["effect_shards_total"]).toContain("steps.effects.outputs.total");
  // A pull request's expensive tier, dispatched on its branch (ci-review-gate.yml), samples as its pull request.
  expect(lanes.steps.find((step) => step.id === "lanes")!.env!["PR"]).toBe(
    "${{ github.event.pull_request.number || inputs.pr }}",
  );
  expect(lanesScript).toContain('--pr "$PR" --github-output');
});

test("a changed line that mentions a darwin-specific API runs the macOS lane", () => {
  const file = "packages/runtime/src/scr_event_loop.c";
  expect(lanesOf([file], [{ file, text: "#if defined(__APPLE__)" }]).macos).toBe(true);
  expect(lanesOf([file], [{ file, text: "  epoll_wait(fd, events, n, timeout);" }]).macos).toBe(
    false,
  );
  expect(lanesOf([file], [{ file, text: "  struct kevent change;" }]).macos).toBe(true);
});

test("every file of the darwin suite runs the macOS lane", () => {
  for (const file of [...darwinCorpusFiles, ...darwinFiles])
    expect(lanesOf([file]).macos, file).toBe(true);
});

test("a script only a macOS job runs turns the macOS lane on", () => {
  // The packed installation check with the opt-in libnode pack runs in the
  // macOS packed npm installation job and nowhere else.
  const install = workflow.jobs["llvm_artifacts_macos_arm64_install"]!;
  const script = "scripts/smoke-libnode-opt-in.mjs";
  expect(install.steps.some((step) => step.run?.includes(`node ${script}`))).toBe(true);
  expect(
    Object.entries(workflow.jobs)
      .filter(([, job]) => job.steps?.some((step) => step.run?.includes(script)))
      .map(([name]) => name),
  ).toEqual(["llvm_artifacts_macos_arm64_install"]);
  expect(lanesOf([script]).macos).toBe(true);
});

test("the packed npm installation smoke packs every tarball it installs", () => {
  // Each "$RUNNER_TEMP/scriptc-…-$(node -p …version).tgz" the smoke installs
  // must be produced by a pack step in the same job: a job cannot see another
  // job's $RUNNER_TEMP, and the helper tarball used to come from a step in
  // the contracts job.
  const install = workflow.jobs["llvm_artifacts_macos_arm64_install"]!;
  const runs = install.steps
    .flatMap((step) => (step.run === undefined ? [] : [step.run]))
    .join("\n");
  const packs = [...runs.matchAll(/pnpm --dir packages\/([A-Za-z0-9-]+) pack/g)].map(
    (match) => match[1]!,
  );
  const installed = [
    ...runs.matchAll(
      /\$RUNNER_TEMP\/scriptc-(?:[A-Za-z0-9-]+-)?\$\(node -p "require\('\.\/packages\/([^']+)\/package\.json'\)\.version"\)\.tgz/g,
    ),
  ].map((match) => match[1]!);
  expect(installed.length).toBeGreaterThan(0);
  for (const pkg of installed) expect(packs, pkg).toContain(pkg);
});

test("CI runs the base commit's lane selection against the pull request's diff", () => {
  expect(lanesScript).toContain('git show "$BASE:scripts/ci-lanes.mjs"');
  expect(lanesScript).toContain(
    'node "$RUNNER_TEMP/ci-lanes.mjs" --base "$BASE" --head "$HEAD" --pr "$PR" --github-output',
  );
  // The nightly sweep and manual runs, and a base without the script, run every lane.
  expect(lanesScript.match(/every$/gm)).toHaveLength(2);
});

function runLanes(event: string, tier = "full", onlyLane = "") {
  const directory = mkdtempSync(join(tmpdir(), "ci-lanes-"));
  try {
    const output = join(directory, "output");
    writeFileSync(output, "");
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", lanesScript], {
      encoding: "utf8",
      env: { ...process.env, EVENT: event, TIER: tier, ONLY_LANE: onlyLane, GITHUB_OUTPUT: output },
    });
    expect(result.status, result.stderr).toBe(0);
    return readFileSync(output, "utf8");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("pushes to main and merge queue groups run every lane except macos, and the macOS smoke job, and say which tier they run; the nightly sweep runs every lane but macos, and manual runs every lane", () => {
  // A push to main runs the global lanes the merge queue leaves out; a merge queue group runs the fast gate.
  expect(runLanes("push")).toBe(
    "linux=true\nmacos=false\neffects=true\nbootstrap=true\nprofile=true\nislands=true\nself_build=true\nir_contract=true\nfrontend_python=true\nfrontend_go=true\nmacos_smoke=true\ngate_build=false\nqueue=false\npost=true\n",
  );
  expect(runLanes("merge_group")).toBe(
    "linux=true\nmacos=false\neffects=true\nbootstrap=true\nprofile=true\nislands=true\nself_build=true\nir_contract=true\nfrontend_python=true\nfrontend_go=true\nmacos_smoke=true\ngate_build=false\nqueue=true\npost=false\n",
  );
  // The workflow starts on a merge queue group, which is what would become main.
  expect("merge_group" in workflow.on).toBe(true);
  // The complete macOS suite runs in the post-merge lanes (postmerge.yml), not in the nightly sweep.
  expect(runLanes("schedule")).toBe(
    "linux=true\nmacos=false\neffects=true\nbootstrap=true\nprofile=true\nislands=true\nself_build=true\nir_contract=true\nfrontend_python=true\nfrontend_go=true\nmacos_smoke=false\ngate_build=false\nqueue=false\npost=false\n",
  );
  expect(runLanes("workflow_dispatch")).toBe(
    "linux=true\nmacos=true\neffects=true\nbootstrap=true\nprofile=true\nislands=true\nself_build=true\nir_contract=true\nfrontend_python=true\nfrontend_go=true\nmacos_smoke=false\ngate_build=false\nqueue=false\npost=false\n",
  );
  expect(workflow.on.workflow_dispatch.inputs["macos_suite"]).toEqual({
    description: "The test suite to run on macOS",
    type: "choice",
    options: ["full", "darwin"],
    default: "full",
  });
});

test("a pull request's fast tier turns every heavy lane off and keeps only path-gated zero-LLVM checks", () => {
  // Only the zero-LLVM contract/frontend checks (ir_contract, frontend_go) can turn on from the pull request's diff;
  // every LLVM, native-package, self-build, corpus, Python-frontend, Windows and macOS lane stays off until push to
  // main or a ci:full opt-in.
  const outputs = Object.fromEntries(
    runLanes("pull_request", "fast")
      .trim()
      .split("\n")
      .map((line) => line.split("=") as [string, string]),
  );
  expect(outputs).toMatchObject({
    linux: "false",
    macos: "false",
    effects: "false",
    bootstrap: "false",
    profile: "false",
    islands: "false",
    self_build: "false",
    frontend_python: "false",
    macos_smoke: "false",
    fast: "false",
    gate_build: "false",
    queue: "false",
    post: "false",
  });
  for (const lane of ["ir_contract", "frontend_go"])
    expect(["true", "false"], lane).toContain(outputs[lane]);
  // If the pull-request files API fails, the light gate fails closed on the zero-LLVM contract and Go checks
  // rather than silently disabling them.
  const runFastWithStubGh = (ghBody: string) => {
    const directory = mkdtempSync(join(tmpdir(), "ci-lanes-gh-"));
    try {
      const bin = join(directory, "bin");
      const output = join(directory, "output");
      spawnSync("mkdir", ["-p", bin]);
      writeFileSync(join(bin, "gh"), `#!/bin/sh\n${ghBody}\n`, { mode: 0o755 });
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", lanesScript], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          EVENT: "pull_request",
          TIER: "fast",
          ONLY_LANE: "",
          PR: "5843",
          GITHUB_REPOSITORY: "vercel-labs/scriptc",
          GITHUB_OUTPUT: output,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      return Object.fromEntries(
        readFileSync(output, "utf8")
          .trim()
          .split("\n")
          .map((line) => line.split("=") as [string, string]),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  expect(runFastWithStubGh("exit 1")).toMatchObject({
    ir_contract: "true",
    frontend_go: "true",
    linux: "false",
    self_build: "false",
    fast: "false",
  });
  expect(runFastWithStubGh("printf 'README.md\\n'")).toMatchObject({
    ir_contract: "false",
    frontend_go: "false",
  });
  expect(runFastWithStubGh("printf 'frontends/go/main.go\\n'")).toMatchObject({
    ir_contract: "false",
    frontend_go: "true",
  });
  expect(runFastWithStubGh("printf 'packages/compiler/src/ir/ir.ts\\n'")).toMatchObject({
    ir_contract: "true",
    frontend_go: "true",
  });
  // Its expensive tier is a dispatch on the pull request's branch, which selects lanes as the pull request would.
  const step = workflow.jobs["lanes"]!.steps.find((candidate) => candidate.id === "lanes")!;
  expect(step.env!["EVENT"]).toBe("${{ inputs.pr != '' && 'pull_request' || github.event_name }}");
  expect(step.env!["TIER"]).toBe("${{ needs.validation_scope.outputs.tier }}");
});

test("a canary merge queue or post-merge run takes the light gate, not the full lanes", () => {
  for (const event of ["push", "merge_group"])
    expect(runLanes(event, "canary"), event).toBe(
      "linux=false\nmacos=false\neffects=false\nbootstrap=false\nprofile=false\nislands=false\nself_build=false\nir_contract=false\nfrontend_python=false\nfrontend_go=false\nmacos_smoke=false\nfast=false\ngate_build=false\nqueue=false\npost=false\n",
    );
});

test("every job on a macOS runner is in the macos lane, but the main push smoke job", () => {
  const macosJobs = Object.entries(workflow.jobs).filter(([, job]) =>
    [job["runs-on"], ...(job.strategy?.matrix?.include ?? []).map((entry) => entry.runner)].some(
      (runner) => runner?.startsWith("macos"),
    ),
  );
  expect(macosJobs.map(([name]) => name).sort()).toEqual([
    "llvm_artifacts_macos_arm64",
    "llvm_artifacts_macos_arm64_contracts",
    "llvm_artifacts_macos_arm64_install",
    "llvm_artifacts_macos_x64",
    "mobile_runtime_packs_ios",
    "native_macos",
    "tests_macos",
    "tests_macos_smoke",
  ]);
  for (const [name, job] of macosJobs)
    expect(job.if, name).toContain(
      name === "tests_macos_smoke"
        ? "needs.lanes.outputs.macos_smoke == 'true'"
        : "needs.lanes.outputs.macos == 'true'",
    );
  // The smoke job runs the darwin smoke suite on one runner, building its own
  // native packages.
  const smoke = workflow.jobs["tests_macos_smoke"]!;
  expect(smoke.needs).toEqual(["validation_scope", "lanes", "code_quality"]);
  expect(smoke.strategy).toBeUndefined();
  expect(smoke.env).toMatchObject({ SCRIPTC_CI_SUITE: "darwin-smoke", SCRIPTC_TEST_SHARD: "1/1" });
});

test("a post-merge call runs only the lane it names, whatever event started its caller", () => {
  for (const event of ["workflow_run", "schedule", "workflow_dispatch", "push"])
    expect(runLanes(event, "full", "macos"), event).toBe(
      "linux=false\nmacos=true\neffects=false\nbootstrap=false\nprofile=false\nislands=false\nself_build=false\nmacos_smoke=false\n",
    );
  const directory = mkdtempSync(join(tmpdir(), "ci-lanes-"));
  try {
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", lanesScript], {
      encoding: "utf8",
      env: {
        ...process.env,
        EVENT: "schedule",
        ONLY_LANE: "linux",
        GITHUB_OUTPUT: join(directory, "out"),
      },
    });
    expect(result.status).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a shard list runs with its own count, a sample with the workflow's count", () => {
  expect(effectShardTotal([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])).toBe(16);
  expect(effectShardTotal(Array.from({ length: effectShardCount }, (_, index) => index + 1))).toBe(
    effectShardCount,
  );
  expect(effectShardTotal([7])).toBe(effectShardCount);
  expect(effectShardTotal(JSON.stringify([1, 2]))).toBe(2);
  expect(() => effectShardTotal([])).toThrow("non-empty");
});
