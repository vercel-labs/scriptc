/* The Intl capability a runtime pack's configuration promises, checked on the
 * manifest the build is about to install. A pack that opts into ICU with
 * `icu: true` (built-in) or `icu: "system"` (the host's ICU library) must
 * carry the units and the data that answer Intl: without them a program that
 * reaches Intl fails with SC3002 at link selection, which is how 0.5.0
 * published a macOS pack that could not build Intl apps even though the
 * source build of the same tree could. The pack build fails here, before it
 * installs or publishes, rather than leaving the gap for a later release. */

/** Every non-library executable flavor carries scr_intl.c; a system-ICU pack
 * carries scr_intl_icu_system.c too. `data` is the pack's run-time ICU data
 * file (a system-only build may deliberately ship none). */
export function missingPackIcu({
  config,
  flavors,
  archives = [],
  data = [],
  systemOnlyData = false,
}) {
  if (config.icu !== true && config.icu !== "system") return [];
  const problems = [];
  const required =
    config.icu === "system" ? ["scr_intl.c", "scr_intl_icu_system.c"] : ["scr_intl.c"];
  for (const [name, flavor] of Object.entries(flavors)) {
    if (name.startsWith("library")) continue;
    const sources = new Set(flavor.runtime_units.map((unit) => unit.source));
    for (const source of required)
      if (!sources.has(source)) problems.push(`its ${name} flavor has no ${source}`);
  }
  if (config.icu === true && !archives.some((archive) => archive.id === "icu"))
    problems.push("it has no icu archive");
  if (!systemOnlyData && data.length === 0) problems.push("it has no icu data");
  return problems;
}

/** Throws with the pack's name and every missing piece. */
export function assertPackIcu(packName, pieces) {
  const problems = missingPackIcu(pieces);
  if (problems.length === 0) return;
  throw new Error(
    `${packName} is configured for ICU (${JSON.stringify(pieces.config.icu)}) but ` +
      `${problems.join(", ")}; a pack that promises Intl must ship it, or its programs fail with SC3002`,
  );
}
