/* The ICU units a relocated-header check may compile, kept pure so the
 * include-table rule is unit-tested without a compiler.
 *
 * scr_intl.c and scr_intl_icu_system.c include ICU headers unconditionally
 * (UNIT_VENDOR_INCLUDES). A host with neither the source cache nor installed
 * pack headers has no include list for them, so the executable and sanitizer
 * checks must leave both out instead of compiling them against a list that
 * cannot carry ICU. */
import { unitVendorIncludes } from "../packages/runtime-pack-common/scripts/unit-includes.mjs";

/** `sources` (runtime source file names) the check compiles: every unit, or
 * every unit whose vendor includes need no ICU headers when `icu` is null. */
export function checkedRuntimeSources(sources, icu) {
  if (icu !== null) return [...sources];
  return sources.filter((name) => !unitVendorIncludes(name).includes("icu"));
}
