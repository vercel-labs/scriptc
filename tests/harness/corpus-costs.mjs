/* The corpus's measured costs, one table plus one file per program.
 *
 * A plain module rather than TypeScript so the CI scripts can read the same table the harness shards by
 * (scripts/ci/gate-tests.mjs, scripts/ci-test-plan.mjs); tests/harness/shard.ts re-exports it with its types.
 *
 * corpus-costs.json is the table scripts/ci-corpus-costs.mjs refreshes from CI logs. A change that adds or
 * remeasures a program records its costs in corpus-costs/<program>.json instead (`{ "plain": ms, "san": ms }`, a
 * directory program as corpus-costs/<dir>/main.ts.json), which overrides the table until the next refresh folds
 * it in. One file per program keeps changes that add programs from editing the same lines.
 */
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The per-program cost files: program key → its file's costs. Throws on a field other than plain/san or a
 * cost that is not a positive finite number. */
export function corpusCostFiles(dir = fileURLToPath(new URL("./corpus-costs", import.meta.url))) {
  const files = new Map();
  for (const rel of globSync("**/*.json", { cwd: dir })
    .map((path) => path.replaceAll("\\", "/"))
    .sort()) {
    const key = rel.slice(0, -".json".length);
    const entry = JSON.parse(readFileSync(join(dir, rel), "utf8"));
    for (const [flavor, cost] of Object.entries(entry)) {
      if (
        (flavor !== "plain" && flavor !== "san") ||
        typeof cost !== "number" ||
        !Number.isFinite(cost) ||
        cost <= 0
      )
        throw new Error(
          `corpus-costs/${rel}: ${flavor} must be "plain" or "san" with a positive cost`,
        );
    }
    files.set(key, entry);
  }
  return files;
}

/** corpus-costs.json with the per-program files applied. */
export function loadCorpusCosts() {
  const table = JSON.parse(readFileSync(new URL("./corpus-costs.json", import.meta.url), "utf8"));
  for (const [key, entry] of corpusCostFiles()) {
    if (entry.plain !== undefined) table.plain[key] = entry.plain;
    if (entry.san !== undefined) table.san[key] = entry.san;
  }
  return table;
}
