#!/usr/bin/env node
// The canary tier's extra tests: the suites that run on a push to canary, in its merge queue and after it merges,
// on top of the fast tier's change-selected tests. They are the compiler source-rule and snapshot suites, plus the
// tests of the CI scripts themselves, which snapshot and validate this workflow.
//
// The workflow calls `node scripts/ci/canary-suite.mjs --shards 4`; anyone checking a change against canary's tier
// calls the same command, so the two run the same selection. `--list` prints the files, `--shard-plan` the plan,
// `--print-command` the single-process command.
//
// Most of the wall time is in a few files whose tests run serially inside one worker (diagnostics, project-config,
// library-int, node-island-marks, source-package). Those files take SCRIPTC_CANARY_SHARD="i/n" (tests/harness/
// shard.ts) and every shard process runs them, each running its own share of their cases; the remaining small
// files are placed whole on the shard with the least measured cost. Every test still runs exactly once.
//
// usage: node scripts/ci/canary-suite.mjs [--shards N] [--list | --shard-plan | --print-command]
import { spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Files whose cases split across the shard processes. Each runs on every
// shard and skips the cases another shard owns.
export const CANARY_CASE_SHARDED = [
  "tests/harness/diagnostics.test.ts",
  "tests/harness/node-island-marks.test.ts",
  "tests/harness/project-config.test.ts",
  "tests/harness/library-int.test.ts",
  "tests/harness/source-package.test.ts",
  "tests/harness/decl-boundary.test.ts",
];

// Suites that read tests/harness/__snapshots__ are here; coverage.test.ts is the coverage lane's whole suite and
// stays out.
export const CANARY_SUITES = [
  "tests/harness/diagnostics.test.ts",
  "tests/harness/node-island-marks.test.ts",
  "tests/harness/project-config.test.ts",
  "tests/harness/library-int.test.ts",
  "tests/harness/surface-manifest.test.ts",
  "tests/harness/decl-boundary.test.ts",
  "tests/harness/workspace-source.test.ts",
  "tests/harness/source-package.test.ts",
  "tests/harness/partial-assertion-read-rule.test.ts",
  "packages/compiler/src/program-facts.test.ts",
  // asserted-dictionary-read-emission joins this list once #5006 reaches the
  // branch. At this head `record[key]!` lowers to the undefined-armed index
  // value that fix replaced, so the suite is red here and would fail every
  // canary-gate run.
  "packages/compiler/test/builtin-attributes.test.ts",
  "tests/harness/ci-lanes.test.ts",
  "tests/harness/ci-test-plan.test.ts",
  "tests/harness/ci-bisect.test.ts",
  "tests/harness/ci-green-tag.test.ts",
  "tests/harness/ci-queue-tests.test.ts",
  "tests/harness/ci-review-gate.test.ts",
  "tests/harness/ci-merge-guard.test.ts",
  "tests/harness/ci-canary-suite.test.ts",
];

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/** The canary tier's suite list, in the order the runner hands it to Vitest. */
export function canarySuites() {
  return [...CANARY_SUITES];
}

/** The argv that runs the canary tier in one process, relative to the repository root. */
export function canaryCommand() {
  return ["pnpm", "test", ...CANARY_SUITES];
}

/** The whole-file suites: every suite that is not split by case. */
export function canaryWholeFiles() {
  return CANARY_SUITES.filter((file) => !CANARY_CASE_SHARDED.includes(file));
}

/** Measured single-worker milliseconds of a whole-file suite, from the table
 * scripts/ci-test-costs.mjs refreshes; an unmeasured file weighs the median. */
function wholeFileCosts(files) {
  let table = {};
  try {
    table =
      JSON.parse(readFileSync(join(repoRoot, "scripts/ci-test-costs.json"), "utf8")).plain ?? {};
  } catch {
    table = {};
  }
  const known = files.map((file) => table[file]).filter((ms) => typeof ms === "number");
  const sorted = known.sort((a, b) => a - b);
  const median = sorted.length === 0 ? 1000 : sorted[Math.floor(sorted.length / 2)];
  return new Map(files.map((file) => [file, table[file] ?? median]));
}

/**
 * The file list, environment and display name of each shard process.
 * One shard (the default) is the whole suite in one process, as before.
 * With N > 1, every shard runs the case-sharded files and its share of the
 * whole-file suites; the whole files are placed longest first on the shard
 * with the least planned cost.
 */
/** A fresh private directory under `parent`, with a `tmp` inside it, and the
 * check that it is private: the shard writes its caches there and the test
 * processes build and execute from it, so a directory another local user
 * prepared under a predictable name would be code of their choosing running as
 * this user. `mkdtemp` makes the name, and a fresh directory is mode 0700. */
export function privateTemporaryDirectory(parent, prefix) {
  const root = mkdtempSync(join(parent, prefix));
  assertPrivateDirectory(root);
  mkdirSync(join(root, "tmp"), { recursive: true, mode: 0o700 });
  assertPrivateDirectory(join(root, "tmp"));
  return root;
}

/** Refuses a path that is not this user's own, mode 0700 directory. */
export function assertPrivateDirectory(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error(`refusing ${path}: not a directory`);
  if (typeof process.getuid === "function" && info.uid !== process.getuid())
    throw new Error(`refusing ${path}: owned by another user`);
  if ((info.mode & 0o777) !== 0o700) throw new Error(`refusing ${path}: not mode 0700`);
  return path;
}

export function canaryShardPlan(shards = 1) {
  if (!Number.isInteger(shards) || shards < 1)
    throw new Error(`--shards must be a positive integer, got ${shards}`);
  if (shards === 1) return [{ label: "canary", files: [...CANARY_SUITES], env: {} }];
  const whole = canaryWholeFiles();
  const costs = wholeFileCosts(whole);
  const loads = new Array(shards).fill(0);
  const assigned = Array.from({ length: shards }, () => []);
  for (const file of [...whole].sort((a, b) => costs.get(b) - costs.get(a) || a.localeCompare(b))) {
    const index = loads.indexOf(Math.min(...loads));
    assigned[index].push(file);
    loads[index] += costs.get(file);
  }
  return Array.from({ length: shards }, (_, index) => {
    // Each shard caches and falls back to a temporary directory of its own:
    // the shard processes run at once, and a path they share is read and
    // written by all of them (a build reading another's half-written cache
    // entry is how the island matrix's cases lost their expectations).
    const work = privateTemporaryDirectory(tmpdir(), `scriptc-canary-${index + 1}-of-${shards}-`);
    return {
      label: `canary ${index + 1}/${shards}`,
      files: [...CANARY_CASE_SHARDED, ...assigned[index]],
      env: {
        SCRIPTC_CANARY_SHARD: `${index + 1}/${shards}`,
        SCRIPTC_TEST_WORKERS: "1",
        SCRIPTC_CACHE_DIR: join(work, "cache"),
        TMPDIR: join(work, "tmp"),
      },
    };
  });
}

function missingSuites() {
  return CANARY_SUITES.filter((file) => !existsSync(join(repoRoot, file)));
}

/** The Vitest command the shard processes run. The local binary is spawned
 * directly: four concurrent `pnpm test` invocations would each run pnpm's
 * dependency check over one workspace. */
function testInvocation() {
  const local = join(repoRoot, "node_modules", "vitest", "vitest.mjs");
  return existsSync(local)
    ? { command: process.execPath, args: [local, "run"] }
    : { command: "pnpm", args: ["test"] };
}

/** Runs one shard, prefixing each output line with its label so concurrent
 * shards stay readable in one CI log. */
function runShard(shard) {
  const invocation = testInvocation();
  return new Promise((resolve) => {
    const child = spawn(invocation.command, [...invocation.args, ...shard.files], {
      cwd: repoRoot,
      env: { ...process.env, ...shard.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const forward = (stream, target) => {
      let pending = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        pending += chunk;
        const lines = pending.split("\n");
        pending = lines.pop();
        for (const line of lines) target.write(`[${shard.label}] ${line}\n`);
      });
      stream.on("end", () => {
        if (pending !== "") target.write(`[${shard.label}] ${pending}\n`);
      });
    };
    forward(child.stdout, process.stdout);
    forward(child.stderr, process.stderr);
    child.on("error", (error) => {
      process.stderr.write(`[${shard.label}] could not spawn pnpm: ${error.message}\n`);
      resolve(1);
    });
    child.on("close", (status) => resolve(status ?? 1));
  });
}

async function main() {
  const args = process.argv.slice(2);
  let shards = 1;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--shards") {
      shards = Number(args[++i]);
    } else if (arg.startsWith("--shards=")) {
      shards = Number(arg.slice("--shards=".length));
    } else {
      rest.push(arg);
    }
  }
  const plan = canaryShardPlan(shards);
  if (rest.includes("--list")) {
    for (const file of CANARY_SUITES) console.log(file);
    return;
  }
  if (rest.includes("--shard-plan")) {
    for (const shard of plan) {
      console.log(
        `${shard.label}${
          Object.keys(shard.env).length === 0
            ? ""
            : ` (${Object.entries(shard.env)
                .map(([k, v]) => `${k}=${v}`)
                .join(" ")})`
        }`,
      );
      for (const file of shard.files) console.log(`  ${file}`);
    }
    return;
  }
  if (rest.includes("--print-command")) {
    console.log(canaryCommand().join(" "));
    return;
  }
  const unknown = rest.filter((arg) => arg !== "--");
  if (unknown.length > 0) {
    console.error(`canary-suite: unknown argument ${unknown[0]}`);
    process.exitCode = 2;
    return;
  }
  const missing = missingSuites();
  if (missing.length > 0) {
    console.error(`canary-suite: missing suite files:\n  ${missing.join("\n  ")}`);
    process.exitCode = 1;
    return;
  }
  const statuses = await Promise.all(plan.map((shard) => runShard(shard)));
  process.exitCode = statuses.some((status) => status !== 0) ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
