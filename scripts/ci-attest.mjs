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
 * Whether the artifact's record ties it to this tree and this run: the artifact names the tree it recorded, the
 * record names the run's head, and the recorded commit is GitHub's merge preview for the pull request, with that
 * same tree. `merge` is `{commit, tree}` read from `refs/pull/<number>/merge`, or null when it could not be read.
 */
export function attestationMatches({ content, tree, head, merge }) {
  if (content === undefined || content === null) return false;
  if (content.tree !== tree) return false;
  if (typeof content.head !== "string" || content.head !== head) return false;
  if (typeof content.commit !== "string" || content.commit.length === 0) return false;
  return merge !== null && merge.commit === content.commit && merge.tree === tree;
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
  for (const artifact of artifacts ?? []) {
    if (artifact.expired || !artifact.workflow_run) continue;
    const run = JSON.parse(gh(`repos/${repo}/actions/runs/${artifact.workflow_run.id}`));
    if (!eligibleAttestation({ run, repository: repo })) continue;
    const pull = run.pull_requests[0];
    // The artifact's own record, and GitHub's merge preview for the pull request, must agree with the name and the
    // run: a run cannot vouch for a tree it did not check out.
    let merge = null;
    try {
      execFileSync(
        "git",
        ["fetch", "--depth=1", "origin", `refs/pull/${pull.number}/merge:refs/attest/merge`],
        {
          stdio: "ignore",
        },
      );
      merge = {
        commit: execFileSync("git", ["rev-parse", "refs/attest/merge"], {
          encoding: "utf8",
        }).trim(),
        tree: execFileSync("git", ["rev-parse", "refs/attest/merge^{tree}"], {
          encoding: "utf8",
        }).trim(),
      };
    } catch {
      merge = null;
    }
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
    if (!attestationMatches({ content, tree, head: run.head_sha, merge })) continue;
    output({ attested: "true", attested_run: String(run.id), attested_sha: run.head_sha, tree });
    console.log(
      `::notice title=Attested by a full-tier pull request run::Tree ${tree} passed every lane in ` +
        `run ${run.id} (${run.head_sha}, merge preview ${merge.commit}); the push run does not repeat them.`,
    );
    return;
  }
  output({ attested: "false", tree });
  console.log(
    `No green full-tier pull-request run covers tree ${tree}; this push runs every lane.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
