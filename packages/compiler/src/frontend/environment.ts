/** SCRIPTC_* variables that report on a build, place its cache or control
 * backend emission (its parallelism, a requested worker failure). The
 * frontend's output does not depend on them, so they are left out of its
 * cache key. */
const FRONTEND_INDEPENDENT_VARIABLES = new Set([
  "SCRIPTC_CACHE_DIR",
  "SCRIPTC_CACHE_MAX_MB",
  // The shared checker server answers as the build's own checker does.
  "SCRIPTC_CHECKER_SERVER",
  // Prints the stack of a compiler crash beside its diagnostic.
  "SCRIPTC_CRASH_STACK",
  "SCRIPTC_EMIT_WORKERS",
  "SCRIPTC_EMIT_WORKER_FAIL",
  "SCRIPTC_EMIT_WORKER_FUNCTIONS",
  // Checking reused units leaves the lowered module as it is. Reusing them
  // (SCRIPTC_INCR_LOWERING) does not in a build with `--define`, which then
  // leaves the conditions the define decides to the run
  // (constant-conditions.ts), so that variable is part of the key.
  "SCRIPTC_INCR_VERIFY",
  // Recording first-build units changes cache population, never lowering output.
  "SCRIPTC_INCR_LOWERING_FIRST",
  // The backend's report of which module initializers it defers.
  "SCRIPTC_INITIALIZERS_TRACE",
  // SCRIPTC_UNITS is NOT here. Its M0 mode, `observe`, changes no output, so
  // it could be left out for that one value; the list has no way to say
  // "only for one value", and later modes change output and must stay in the
  // key. Observe builds therefore miss the frontend cache (they run the full
  // lowering the observation reads), which is the cost of keeping one list.
  "SCRIPTC_TIMING",
]);

/** The SCRIPTC_* variables the frontend's output can depend on, sorted by name. */
export function frontendEnvironment(): [string, string | undefined][] {
  return Object.entries(process.env)
    .filter(([name]) => name.startsWith("SCRIPTC_") && !FRONTEND_INDEPENDENT_VARIABLES.has(name))
    .sort(([a], [b]) => a.localeCompare(b));
}
