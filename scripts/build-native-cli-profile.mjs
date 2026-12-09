/* How well the profile a native compiler build uses still describes the
 * compiler (scripts/build-native-cli.mts). A function whose control flow
 * changed since the profile was collected is optimized as without one, so
 * the share of the profiled functions that still match falls as compiler
 * code changes, and with it the profile's gain. */

// A profile refreshed on the same commit, with the same layout, matches all
// of the native compiler's profiled functions. The one #2679 replaced was 1.7
// days and 625 commits old and matched 85.4%; it left the compiler with 11 MB
// more text and 13 MiB more peak RSS on a cold build than the fresh profile.
// The committed profile matched 91.0% on main, 90 commits after collection.
// Below WARN_BELOW a build warns. The share is reported, not enforced: the
// nightly profile refresh (.github/workflows/profile-refresh.yml) moves the
// committed profile forward, and a build with SCRIPTC_NATIVE_PROFILE_CHECK=1
// fails only when the profile cannot be judged at all — it is missing, cannot
// be read, or describes a build laid out differently (scripts/build-native-cli.mts).
export const WARN_BELOW = 0.95;

/** How far a build's mismatched functions may exceed the record beside the
 * profile, as a share of the functions the profile describes. The refresh
 * writes the record with the profile, so a build that is more mismatched than
 * that describes compiler code that moved without a refresh. */
export const MAX_MISMATCH_GROWTH_SHARE = 0.005;

/** The record beside a profile: how many of the functions it describes the
 * build that collected it matched (`<profile without .gz>.json`, written by
 * the refresh with SCRIPTC_NATIVE_PROFILE_RECORD). */
export function profileRecordPath(profile) {
  return profile.replace(/\.gz$/, "") + ".json";
}

/** What a build reports against the record beside its profile, or null when
 * its mismatch is within MAX_MISMATCH_GROWTH_SHARE of the record's. */
export function judgeProfileRecord(match, recorded) {
  const described = recorded.annotated + recorded.mismatched;
  const allowed = recorded.mismatched + Math.floor(described * MAX_MISMATCH_GROWTH_SHARE);
  if (match.mismatched <= allowed) return null;
  return `the native compiler profile describes ${match.mismatched} of the compiler's functions as changed, against ${recorded.mismatched} of ${described} when it was collected (more than ${MAX_MISMATCH_GROWTH_SHARE * 100}% of what it describes has moved); refresh packages/compiler/native/cli.profdata.gz with \`${REFRESH_COMMAND}\` on a Linux x64 host and commit it with its record`;
}

export const REFRESH_COMMAND = "node scripts/refresh-cli-profile.mjs --tsc-ts <tsc-ts checkout>";

/** The report on a build's profile match: the summary line, and a warning
 * below WARN_BELOW. A build laid out differently from the instrumented build,
 * or one that reused partitions from its cache without their counts, has no
 * comparable match, so it gets neither. */
export function judgeProfileMatch(
  match,
  { layoutMatchesProfile = true, recorded = undefined, strict = true } = {},
) {
  const profiled = match.annotated + match.mismatched;
  const share = profiled === 0 ? 0 : match.annotated / profiled;
  const percent = (Math.floor(share * 1000) / 10).toFixed(1);
  // The same by the profile's counters: a changed hot function loses more
  // of the profile's gain than a changed cold one.
  const counts =
    match.annotatedCounts === undefined || match.mismatchedCounts === undefined
      ? 0
      : match.annotatedCounts + match.mismatchedCounts;
  const summary =
    `native compiler profile: ${match.annotated} of ${profiled} profiled functions match (${percent}%); ${match.missing} functions have no profile` +
    (counts > 0
      ? `; changed functions hold ${((100 * match.mismatchedCounts) / counts).toFixed(1)}% of its counts`
      : "") +
    (match.recovered > 0
      ? `; ${match.recovered} functions annotated from the profile's block counts`
      : "") +
    (match.unknownPartitions > 0
      ? `; ${match.unknownPartitions} partitions reused without counts`
      : "");
  if (match.unknownPartitions > 0 || !layoutMatchesProfile) return { summary };
  const failure = recorded === undefined ? null : judgeProfileRecord(match, recorded);
  const stale =
    failure === null
      ? null
      : strict
        ? { failure }
        : {
            warning: `${failure}; a pull request warns here instead of failing, and the profile refresh moves the committed profile forward`,
          };
  const below =
    share < WARN_BELOW
      ? `the native compiler profile matches ${percent}% of the functions it describes, below ${WARN_BELOW * 100}%; refresh packages/compiler/native/cli.profdata.gz with \`${REFRESH_COMMAND}\` on a Linux x64 host and commit it`
      : null;
  const warnings = [below, stale?.warning].filter(
    (entry) => typeof entry === "string" && entry !== "",
  );
  return {
    summary,
    ...(warnings.length === 0 ? {} : { warning: warnings.join(" ") }),
    ...(stale?.failure === undefined ? {} : { failure: stale.failure }),
  };
}
