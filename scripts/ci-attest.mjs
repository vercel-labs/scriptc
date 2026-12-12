#!/usr/bin/env node
// Attests a push to main against a full-tier pull-request CI run on the exact same git tree.
//
// A release pull request runs every lane with the `ci:full` label, and the merge lands that same tree on main.
// Rerunning every lane on the push would repeat work on identical content. The pull request's `record tested
// tree` job uploads `ci-tested-tree-<tree>` (the merge preview's `HEAD^{tree}`); this script looks for a
// completed, successful full-tier pull-request run whose artifact names this push commit's tree. The match is
// content-addressed: any green full run on identical content vouches for the tree, whatever branch produced it.
//
// Writes `attested=true` (with the run and tree) when a vouch exists, `attested=false` otherwise; the push run
// then runs every lane as before. A fork can never vouch: the owning run must belong to this repository and
// target main.
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The artifact a full-tier pull-request run uploads, named by the merge preview's tree sha. */
export const attestationArtifactName = (tree) => `ci-tested-tree-${tree}`;

/** The only workflow whose successful pull-request run may vouch: the repository's CI. */
export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";

/**
 * Whether `run` (the workflow run that owns an artifact named for a tree) can vouch for a push of that tree: a
 * completed successful `pull_request` run of this repository's ci.yml whose base is main.
 */
export function eligibleAttestation({ run, repository }) {
  if (run === undefined || run === null) return false;
  if (run.event !== "pull_request" || run.conclusion !== "success" || run.status !== "completed")
    return false;
  if (run.head_repository?.full_name !== repository) return false;
  // Provenance: only ci.yml's own run may produce the artifact.
  if (run.path !== CI_WORKFLOW_PATH) return false;
  const pull = (run.pull_requests ?? [])[0];
  return pull !== undefined && pull?.base?.ref === "main";
}

/**
 * Whether the artifact's record ties it to this tree and this run: the artifact names the tree it recorded and the
 * record names the run's head.
 */
export function attestationMatches({ content, tree, head }) {
  if (content === undefined || content === null) return false;
  return content.tree === tree && typeof content.head === "string" && content.head === head;
}

/**
 * Whether merged pull request `pr` is this push: it is merged, its head is the run's head, and its merge commit is
 * the commit being pushed. Read from the API, so it survives the deletion of refs/pull/<n>/merge after a merge.
 */
export function mergedPullRequestMatches({ pr, head, push }) {
  if (pr === undefined || pr === null) return false;
  return (
    pr.merged === true &&
    pr.head?.sha === head &&
    typeof pr.merge_commit_sha === "string" &&
    pr.merge_commit_sha === push
  );
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("ci-attest.mjs needs GITHUB_REPOSITORY");
  const output = (values) =>
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  const gh = (...args) =>
    execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  const artifacts = JSON.parse(
    gh(`repos/${repo}/actions/artifacts?name=${attestationArtifactName(tree)}&per_page=100`),
  ).artifacts;
  if (process.argv.includes("--dry-run")) {
    // Runs on every pull request to exercise the artifact lookup (and its actions: read permission) without
    // attesting anything.
    output({ attested: "false", tree });
    console.log(
      `Attestation dry run: tree ${tree} has ${(artifacts ?? []).length} matching artifact(s); nothing attested.`,
    );
    return;
  }
  for (const artifact of artifacts ?? []) {
    if (artifact.expired || !artifact.workflow_run) continue;
    const run = JSON.parse(gh(`repos/${repo}/actions/runs/${artifact.workflow_run.id}`));
    if (!eligibleAttestation({ run, repository: repo })) continue;
    const pull = run.pull_requests[0];
    let content;
    try {
      const zip = join(process.env["RUNNER_TEMP"] ?? ".", `attest-${artifact.id}.zip`);
      writeFileSync(
        zip,
        execFileSync("gh", ["api", `repos/${repo}/actions/artifacts/${artifact.id}/zip`], {
          maxBuffer: 16 * 1024 * 1024,
        }),
      );
      content = JSON.parse(execFileSync("unzip", ["-p", zip], { encoding: "utf8" }));
    } catch {
      content = undefined;
    }
    // The artifact belongs to this run's head and this tree; the pull request it names is merged into this push.
    if (!attestationMatches({ content, tree, head: run.head_sha })) continue;
    const pr = JSON.parse(gh(`repos/${repo}/pulls/${pull.number}`));
    if (!mergedPullRequestMatches({ pr, head: run.head_sha, push: process.env.GITHUB_SHA }))
      continue;

    output({ attested: "true", attested_run: String(run.id), attested_sha: run.head_sha, tree });
    console.log(
      `::notice title=Attested by a full-tier pull request run::Tree ${tree} passed every lane in ` +
        `run ${run.id} (${run.head_sha}); the push run does not repeat them.`,
    );
    return;
  }
  output({ attested: "false", tree });
  console.log(
    `No green full-tier pull-request run covers tree ${tree}; this push runs every lane.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
