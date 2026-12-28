#!/usr/bin/env node
// The corpus the required gate runs before a merge (.github/workflows/ci.yml, gate_sample).
//
// The gate cannot run the whole differential corpus, so it runs two sets:
//
//   1. a stratified sample of the corpus (scripts/ci/gate-sample.mjs): programs drawn from every cost stratum, so
//      the minutes-long programs are represented as well as the cheap ones;
//   2. every corpus program whose Node module the diff touches, the same module map the fast tier's corpus step
//      uses (scripts/ci-fast-tests.mjs): a change to the runtime or the compiler's builtin tables runs the
//      programs that exercise what it changed, whatever the sample picked.
//
// The gate writes this list and sets SCRIPTC_CORPUS_SAMPLE to the file; tests/harness/shard.ts reads it and each
// gate shard runs its own slice (SCRIPTC_TEST_SHARD), so every listed program runs exactly once.
//
// usage: node scripts/ci/gate-tests.mjs --base <sha> --head <sha> [--size N] [--write FILE] [--list]
//        node scripts/ci/gate-tests.mjs --changed FILE        a diff's paths, one per line
import { execFileSync } from "node:child_process";
import { appendFileSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { corpusModuleIndex, moduleTokens } from "../ci-fast-tests.mjs";
import { GATE_SAMPLE_SIZE, stratifiedSample } from "./gate-sample.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** The corpus's measured costs: tests/harness/corpus-costs.json with the per-program files applied, which is how
 * tests/harness/shard.ts balances the shards. Read here rather than imported, because that helper is TypeScript and
 * this script runs before the workspace is built. */
function loadCorpusCosts() {
  const table = JSON.parse(readFileSync(join(repoRoot, "tests/harness/corpus-costs.json"), "utf8"));
  const dir = join(repoRoot, "tests/harness/corpus-costs");
  for (const rel of globSync("**/*.json", { cwd: dir }).map((path) => path.replaceAll("\\", "/"))) {
    const entry = JSON.parse(readFileSync(join(dir, rel), "utf8"));
    const key = rel.slice(0, -".json".length);
    if (entry.plain !== undefined) table.plain[key] = entry.plain;
    if (entry.san !== undefined) table.san[key] = entry.san;
  }
  return table;
}
const corpusDir = join(repoRoot, "tests/corpus");

/** Every corpus program's key: its path under tests/corpus, in the form the differential suite names it. */
export function corpusPrograms(dir = corpusDir) {
  return [
    ...globSync(join(dir, "*.{ts,js,mjs,cjs}")),
    ...globSync(join(dir, "*/main.{ts,js,mjs,cjs}")),
  ]
    .map((entry) => entry.slice(dir.length + 1).replaceAll("\\", "/"))
    .sort();
}

/** The corpus programs whose entry imports a module one of the changed files names. */
export function changedPrograms(changed, index) {
  const programs = new Set();
  for (const file of changed) {
    for (const module of moduleTokens(file)) {
      for (const program of index.get(module) ?? []) programs.add(program);
    }
  }
  return programs;
}

/** The gate's program list: the stratified sample plus the change-adjacent programs, sorted. */
export function gateCorpus({ changed = [], size = GATE_SAMPLE_SIZE } = {}) {
  const programs = corpusPrograms();
  const costs = loadCorpusCosts().plain;
  const measured = Object.values(costs).sort((a, b) => a - b);
  // A program without a measurement weighs as much as the median measured one, as the shard balance does.
  const median = measured.length === 0 ? 1 : measured[Math.floor(measured.length / 2)];
  const costOf = (program) => costs[program] ?? median;
  const sample = stratifiedSample(programs, costOf, size);
  const adjacent = changedPrograms(changed, corpusModuleIndex(corpusDir));
  return [...new Set([...sample, ...adjacent])].sort();
}

/**
 * The paths whose change can move a build command, so the gate's parity sweep has to run: `pnpm test:ts7` checks
 * that each package declares the exact build command, and the manifests and configs below are where that command
 * lives. A package's own `package.json` counts wherever it is, and so does any `tsconfig`; the workspace's lockfile,
 * its TypeScript and Vitest configs, the CI itself and the scripts it runs count at the root, which is where they
 * are.
 */
export const PARITY_PATH =
  /(^|\/)(package\.json|tsconfig[^/]*\.json)$|^(pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.ts|\.github\/|scripts\/)/;

/** The changed paths that make the parity sweep necessary, in the order the diff lists them. */
export function parityReasons(paths) {
  return paths.filter((path) => PARITY_PATH.test(path));
}

function gitDiff(base, head) {
  return execFileSync("git", ["diff", "--name-only", "--no-color", `${base}...${head}`], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function main() {
  const argv = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = argv.indexOf(`--${name}`);
    return index === -1 ? fallback : argv[index + 1];
  };
  const parityPlan = option("parity-plan", undefined);
  if (parityPlan !== undefined) {
    const paths = readFileSync(parityPlan, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const reasons = parityReasons(paths);
    if (argv.includes("--github-output") && process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `needs_parity=${reasons.length > 0}\n`);
    console.log(
      reasons.length > 0
        ? `The parity sweep runs: ${reasons.join(", ")}`
        : "No build command, toolchain config or CI file changed: the post-merge sweep covers the parity fixtures.",
    );
    return;
  }
  const changedFile = option("changed", undefined);
  const changed =
    changedFile === undefined
      ? gitDiff(option("base", ""), option("head", "HEAD"))
      : readFileSync(changedFile, "utf8")
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "");
  const size = Number(option("size", String(GATE_SAMPLE_SIZE)));
  const programs = gateCorpus({ changed, size });
  const adjacent = changedPrograms(changed, corpusModuleIndex(corpusDir));
  console.log(
    `${programs.length} corpus programs in the gate: a stratified sample of ${size} plus ` +
      `${adjacent.size} the diff's modules reach, out of ${corpusPrograms().length}`,
  );
  const write = option("write", undefined);
  if (write !== undefined) {
    writeFileSync(write, `${programs.join("\n")}\n`);
    console.log(`Wrote ${write}`);
  }
  if (process.argv.includes("--github-output") && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `programs=${programs.length}\n`);
  }
  if (process.argv.includes("--list")) for (const program of programs) console.log(program);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
