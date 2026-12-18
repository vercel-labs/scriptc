#!/usr/bin/env node
/* The failing-set delta at the top of the canary post-merge corpus summary.
 *
 * The workflow's summary job downloads every shard's failure report
 * (scripts/ci-failure-reporter.mjs writes one JSON per task:
 * { tests: [{ file, name, fullName }], other: [string] }). This script turns
 * this run's reports into one canonical failing set, finds the failing set the
 * previous completed run with results uploaded as the `canary-failing-set`
 * artifact, and writes the NEW failures and the newly fixed entries at the top
 * of the job summary, so a burst of merges cannot hide which entries are new.
 *
 * "Previous completed run WITH results" is an artifact question, not a run
 * question: the workflow uploads the artifact only from a summary job whose
 * corpus shards finished (success or failure), so a cancelled or skipped run
 * leaves no artifact to find and the next completed result compares against
 * the last one that has results.
 *
 *   node scripts/canary-failing-delta.mjs --find-previous
 *     The artifacts list (`?name=canary-failing-set`) names the candidates; the
 *     list does not describe a run's event or conclusion, so each candidate's
 *     run is read until the newest earlier push run on canary with a result is
 *     found. Writes its id, head sha and conclusion to GITHUB_OUTPUT for the
 *     download step that follows.
 *
 *   node scripts/canary-failing-delta.mjs --delta --current <dir> \
 *     [--previous <dir>] [--corpus-result <result>] [--write-current <file>]
 *     Appends the delta to GITHUB_STEP_SUMMARY and, when the corpus shards
 *     finished, writes this run's canonical failing set for the next run.
 *
 * Neither mode ever fails the job: a summary is a report, and every error is
 * written into the summary instead (the workflow also marks the steps
 * continue-on-error).
 */
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

export const SET_SCHEMA = "scriptc.canary-failing-set.v1";
export const ARTIFACT_NAME = "canary-failing-set";

/** The canonical key of one failing entry: its source file and the reporter's
 * full test name (the suite path plus the test), so a shard-parametrised
 * repeat of the same test is one entry. */
export function entryKey(test) {
  return `${test.file}\u0000${test.fullName ?? test.name ?? ""}`;
}

/** One entry's line in the summary: the full test name, then its file. */
export function entryDisplay(test) {
  const name = test.fullName ?? test.name ?? "(unnamed test)";
  return `${name} — ${test.file}`;
}

/** Every JSON report under `root` (the download-artifact directory, one
 * subdirectory per shard artifact) folded into one failing set. An absent
 * root is a green run's empty report. */
export function readFailingSet(root) {
  const entries = new Map();
  const other = new Map();
  if (root !== undefined && existsSync(root)) {
    const files = [];
    const walk = (directory) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        const stat = statSync(path);
        if (stat.isDirectory()) walk(path);
        else if (name.endsWith(".json")) files.push(path);
      }
    };
    walk(root);
    for (const file of files.sort()) {
      let report;
      try {
        report = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        other.set(`unreadable\u0000${file}`, `unreadable failure report: ${file}`);
        continue;
      }
      for (const test of report.tests ?? []) {
        if (test === null || typeof test !== "object") continue;
        const key = entryKey(test);
        if (!entries.has(key)) entries.set(key, entryDisplay(test));
      }
      for (const text of report.other ?? []) {
        if (typeof text !== "string") continue;
        other.set(`other\u0000${text}`, text);
      }
    }
  }
  return {
    entries: [...entries]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([key, display]) => ({ key, display })),
    other: [...other]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([key, display]) => ({ key, display })),
  };
}

/** The artifact a previous run uploaded, reduced to what the comparison and
 * the summary need. */
export function readFailingSetFile(path) {
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (
    parsed.schema !== SET_SCHEMA ||
    !Array.isArray(parsed.entries) ||
    !Array.isArray(parsed.other)
  )
    throw new Error(`not a ${SET_SCHEMA} document: ${path}`);
  return parsed;
}

/** The entries of `current` that are not in `previous`, and the once-failing
 * entries `previous` lists that no longer fail. Keys are the stable entry
 * keys, so the comparison never depends on list order. */
export function diffFailingSets(current, previous) {
  const previousKeys = new Set(previous.entries.map((entry) => entry.key));
  const currentKeys = new Set(current.entries.map((entry) => entry.key));
  const previousOtherKeys = new Set(previous.other.map((entry) => entry.key));
  const currentOtherKeys = new Set(current.other.map((entry) => entry.key));
  return {
    added: current.entries.filter((entry) => !previousKeys.has(entry.key)),
    removed: previous.entries.filter((entry) => !currentKeys.has(entry.key)),
    otherAdded: current.other.filter((entry) => !previousOtherKeys.has(entry.key)),
    otherRemoved: previous.other.filter((entry) => !currentOtherKeys.has(entry.key)),
  };
}

/** The artifacts that could be the previous result, newest first: not expired,
 * the delta's artifact, and not this run. The artifacts list describes its run
 * with only the id, branch and head (`workflow_run` has no `event` or
 * `conclusion`), so a candidate's run is resolved before it can be chosen. */
export function candidateArtifacts(artifacts, currentRunId) {
  return (artifacts ?? [])
    .filter((artifact) => artifact?.expired !== true)
    .filter((artifact) => artifact?.name === ARTIFACT_NAME)
    .filter((artifact) => String(artifact?.workflow_run?.id ?? "") !== String(currentRunId))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

/** Whether a workflow run is a completed canary push that reached a result.
 * The artifacts list omits these fields, so the run object answers them. */
export function isCompletedCanaryPush(run) {
  return (
    run !== undefined &&
    run !== null &&
    run.event === "push" &&
    run.head_branch === "canary" &&
    (run.conclusion === "success" || run.conclusion === "failure")
  );
}

/** The newest artifact whose run is a completed canary push with results.
 * `loadRun(runId)` answers that run (null when it cannot be read); at most
 * `limit` candidates are resolved, newest first. */
export async function choosePreviousArtifact(artifacts, currentRunId, loadRun, limit = 10) {
  for (const artifact of candidateArtifacts(artifacts, currentRunId).slice(0, limit)) {
    const runId = String(artifact.workflow_run?.id ?? "");
    if (runId === "") continue;
    const run = await loadRun(runId);
    if (!isCompletedCanaryPush(run)) continue;
    return {
      runId,
      headSha: run.head_sha ?? artifact.workflow_run?.head_sha ?? "",
      conclusion: run.conclusion,
      createdAt: artifact.created_at ?? "",
    };
  }
  return null;
}

/** The summary section. `previous` is null when no earlier completed result
 * exists; `diff` is null then too. Lines beyond `limit` are counted, not
 * printed. */
export function renderDelta({
  previousRun,
  current,
  previous,
  diff,
  corpusResult,
  currentKnown = true,
  limit = 100,
}) {
  const lines = ["## Failing-set delta", ""];
  if (corpusResult !== "success" && corpusResult !== "failure") {
    lines.push(
      `This run's corpus shards did not finish (result: ${corpusResult || "unknown"}), so there is no failing set to compare.`,
      "",
    );
    return `${lines.join("\n")}\n`;
  }
  const currentCount = current.entries.length + current.other.length;
  if (!currentKnown) {
    // A failure whose shards left no reports is UNKNOWN, not empty: every
    // previous failure would look fixed and an empty baseline would publish.
    lines.push(
      "This run's corpus jobs failed before writing failure reports, so its failing set is unknown.",
      "",
      "No new or fixed entries are reported, and the previous baseline is kept for the next run.",
      "",
    );
    return `${lines.join("\n")}\n`;
  }
  if (previousRun === null || previous === null) {
    lines.push(
      "No earlier completed post-merge run with results was found; this is the first result in the window.",
      "",
      `This run: ${currentCount} failing entr${currentCount === 1 ? "y" : "ies"}.`,
      "",
    );
    if (currentCount > 0) lines.push(...entryLines(current, limit));
    return `${lines.join("\n")}\n`;
  }
  const previousCount = previous.entries.length + previous.other.length;
  lines.push(
    `Previous completed result: run ${previousRun.runId} (${previousRun.headSha.slice(0, 10)}, ${previousRun.conclusion}) had ${previousCount} failing entr${previousCount === 1 ? "y" : "ies"}.`,
    "",
    `This run: ${currentCount} failing entr${currentCount === 1 ? "y" : "ies"}.`,
    "",
  );
  const addedTotal = diff.added.length + diff.otherAdded.length;
  const removedTotal = diff.removed.length + diff.otherRemoved.length;
  lines.push(`### New failures (${addedTotal})`, "");
  if (addedTotal === 0)
    lines.push("None: every failing entry also failed in the previous completed result.", "");
  else lines.push(...entryLines({ entries: diff.added, other: diff.otherAdded }, limit), "");
  lines.push(`### Newly fixed (${removedTotal})`, "");
  if (removedTotal === 0) lines.push("None.", "");
  else lines.push(...entryLines({ entries: diff.removed, other: diff.otherRemoved }, limit), "");
  return `${lines.join("\n")}\n`;
}

function entryLines(set, limit) {
  const all = [...set.entries, ...set.other];
  const lines = all.slice(0, limit).map((entry) => `- ${entry.display}`);
  if (all.length > limit) lines.push(`- (+${all.length - limit} more)`);
  return lines;
}

/** The JSON artifact the next run reads. */
export function snapshot({ runId, headSha, conclusion, failingSet }) {
  return {
    schema: SET_SCHEMA,
    runId,
    headSha,
    conclusion,
    entries: failingSet.entries,
    other: failingSet.other,
  };
}

const ARTIFACTS_URL = (repo) =>
  `https://api.github.com/repos/${repo}/actions/artifacts?name=${ARTIFACT_NAME}&per_page=30`;
const RUN_URL = (repo, runId) => `https://api.github.com/repos/${repo}/actions/runs/${runId}`;

/** Finds the previous completed result and writes its id, head and conclusion
 * to GITHUB_OUTPUT. `request` is `fetch`, injectable for tests. */
export async function findPrevious(env, request = fetch) {
  const token = env.GITHUB_TOKEN ?? env.GH_TOKEN ?? "";
  const repo = env.GITHUB_REPOSITORY ?? "";
  const currentRunId = env.GITHUB_RUN_ID ?? "";
  const output = env.GITHUB_OUTPUT;
  const result = { previous_run_id: "", previous_sha: "", previous_conclusion: "" };
  try {
    if (!token || !repo) throw new Error("GITHUB_TOKEN and GITHUB_REPOSITORY are required");
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    };
    const getJson = async (url) => {
      const response = await request(url, { headers });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return response.json();
    };
    const artifacts = (await getJson(ARTIFACTS_URL(repo))).artifacts;
    const chosen = await choosePreviousArtifact(artifacts, currentRunId, async (runId) => {
      try {
        return await getJson(RUN_URL(repo, runId));
      } catch (error) {
        console.error(
          `failing-set delta: run ${runId} unreadable (${error instanceof Error ? error.message : error})`,
        );
        return null;
      }
    });
    if (chosen !== null) {
      result.previous_run_id = chosen.runId;
      result.previous_sha = chosen.headSha;
      result.previous_conclusion = chosen.conclusion;
    }
    console.log(JSON.stringify(chosen));
  } catch (error) {
    console.error(
      `failing-set delta: no previous run (${error instanceof Error ? error.message : error})`,
    );
  }
  if (output !== undefined && output !== "") {
    appendFileSync(
      output,
      Object.entries(result)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  }
  return 0;
}

function delta(values, env) {
  const currentRun = { runId: env.GITHUB_RUN_ID ?? "", headSha: env.GITHUB_SHA ?? "" };
  const current = readFailingSet(values.current);
  const corpusResult = values["corpus-result"] ?? "";
  const currentCount = current.entries.length + current.other.length;
  // A success with no failures is a known-empty set; a failure with no reports
  // is a run whose shards died before writing them (a build failure), not a
  // run that fixed everything.
  const currentKnown = corpusResult === "success" || currentCount > 0;
  let previous = null;
  let diff = null;
  try {
    const file = values.previous === undefined ? null : findFailingSetFile(values.previous);
    if (file !== null) previous = readFailingSetFile(file);
  } catch (error) {
    console.error(
      `failing-set delta: previous set unreadable (${error instanceof Error ? error.message : error})`,
    );
  }
  if (previous !== null) diff = diffFailingSets(current, previous);
  const previousRun =
    previous === null
      ? null
      : {
          runId: values["previous-run-id"] ?? "",
          headSha: values["previous-sha"] ?? "",
          conclusion: values["previous-conclusion"] ?? "",
        };
  const text = renderDelta({
    previousRun,
    current,
    previous,
    diff: currentKnown ? diff : null,
    corpusResult,
    currentKnown,
  });
  if (env.GITHUB_STEP_SUMMARY !== undefined && env.GITHUB_STEP_SUMMARY !== "")
    appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  else process.stdout.write(text);
  if (
    values["write-current"] !== undefined &&
    currentKnown &&
    (corpusResult === "success" || corpusResult === "failure")
  )
    writeFileSync(
      values["write-current"],
      `${JSON.stringify(
        snapshot({
          runId: currentRun.runId,
          headSha: currentRun.headSha,
          conclusion: corpusResult,
          failingSet: current,
        }),
        null,
        1,
      )}\n`,
    );
  return 0;
}

export function findFailingSetFile(root) {
  const wanted = join(root, `${ARTIFACT_NAME}.json`);
  if (existsSync(wanted)) return wanted;
  if (!existsSync(root)) return null;
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) {
        const found = walk(path);
        if (found !== null) return found;
      } else if (name === `${ARTIFACT_NAME}.json`) return path;
    }
    return null;
  };
  return walk(root);
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      "find-previous": { type: "boolean", default: false },
      delta: { type: "boolean", default: false },
      current: { type: "string" },
      previous: { type: "string" },
      "previous-run-id": { type: "string" },
      "previous-sha": { type: "string" },
      "previous-conclusion": { type: "string" },
      "corpus-result": { type: "string" },
      "write-current": { type: "string" },
    },
    strict: true,
  });
  if (values["find-previous"]) return findPrevious(env);
  if (values.delta) return delta(values, env);
  console.error("usage: canary-failing-delta.mjs --find-previous | --delta --current <dir> ...");
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      // A summary must never fail the job: report the reason and carry on.
      console.error(
        `failing-set delta: ${error instanceof Error ? (error.stack ?? error.message) : error}`,
      );
      process.exit(0);
    },
  );
}
