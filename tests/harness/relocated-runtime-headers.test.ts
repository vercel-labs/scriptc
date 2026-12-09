import { expect, test } from "vitest";
import { checkedRuntimeSources } from "../../scripts/runtime-header-check-core.mjs";

// The relocated-header check compiles every runtime unit under the
// executable and sanitizer include lists. scr_intl.c and
// scr_intl_icu_system.c include ICU headers unconditionally, so a host with
// neither the ICU source cache nor installed pack headers must leave both
// out instead of failing on includes its list cannot carry.
const sources = ["scr_array.c", "scr_intl.c", "scr_intl_icu_system.c", "scr_regex.c"];

test("without ICU headers both ICU units are skipped", () => {
  expect(checkedRuntimeSources(sources, null)).toEqual(["scr_array.c", "scr_regex.c"]);
});

test("with ICU headers every unit is checked", () => {
  const icu = { dirs: ["/icu/common", "/icu/i18n"] };
  expect(checkedRuntimeSources(sources, icu)).toEqual(sources);
});
