import { readFileSync } from "node:fs";

/** The file the gate's corpus selection was written to (scripts/ci/gate-tests.mjs), or undefined when this suite
 * runs a whole slice of the corpus. */
const SAMPLE = "SCRIPTC_CORPUS_SAMPLE";

/**
 * The programs a run was told to run, from `SCRIPTC_CORPUS_SAMPLE` (a file of repo-relative program keys, one per
 * line), or every item when the variable is unset.
 *
 * The gate's corpus job writes that list and each of its shards runs its own slice of it, so the sample is chosen
 * once rather than per shard. It lives here rather than in shard.ts because the corpus suites are the only readers:
 * a change to the shard helper relates every corpus-driven test to that change, and those suites are the expensive
 * tier's work, not the fast tier's.
 */
export function corpusSample<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const path = process.env[SAMPLE];
  if (path === undefined || path === "") return [...items];
  const keys = new Set(
    readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
  );
  return items.filter((item) => keys.has(keyOf(item)));
}
