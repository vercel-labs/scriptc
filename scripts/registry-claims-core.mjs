/* Collision aggregation for scripts/registry-claims.mjs, kept pure so its
 * trust rules are unit-tested without gh.
 *
 * A source is one claimant: { name, local, trusted, claims: [registry, number,
 * label] }. `name` is display only and may contain untrusted pull request
 * titles, so ownership is the structured `local` flag, never a substring of
 * `name`. Only `trusted` claimants (same-repository branches, and this
 * checkout) can make a collision fail the gate: an open fork's claim must
 * never redden another contributor's required check. */

/** registry → number → label → claimants, then the printed lines for every
 * collision (all of them, or with `check` only those involving the local
 * checkout). `failures` is the number of printed collisions: `--check` fails
 * exactly when it is non-zero, so a collision that concerns only foreign
 * claims can never fail an unrelated checkout. */
export function claimCollisions(sources, { check, BASE, baseTags }) {
  const table = new Map();
  for (const { name, local, trusted, claims } of sources) {
    const labelOf = new Map();
    for (const [registry, number, label] of claims) {
      const key = `${registry}\0${number}`;
      const row = registry === "dyn handle tag" || !label.includes(": ");
      if (!labelOf.has(key) || (row && !labelOf.get(key).row))
        labelOf.set(key, { registry, number, label, row });
    }
    for (const { registry, number, label } of labelOf.values()) {
      const numbers = table.get(registry) ?? table.set(registry, new Map()).get(registry);
      const labels = numbers.get(number) ?? numbers.set(number, new Map()).get(number);
      (labels.get(label) ?? labels.set(label, []).get(label)).push({
        name,
        local: local === true,
        trusted: trusted !== false,
      });
    }
  }

  const lines = [];
  let failures = 0;
  for (const [registry, numbers] of [...table].sort()) {
    for (const [number, labels] of [...numbers].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const onMain = registry === "dyn handle tag" ? baseTags.get(number) : undefined;
      // Collisions are judged among trusted claimants only; fork claims are
      // still listed below so a developer sees them, but they cannot fail.
      const trustedLabels = [...labels].filter(([, who]) =>
        who.some((claimant) => claimant.trusted),
      );
      const clash =
        trustedLabels.length > 1 ||
        (onMain !== undefined &&
          trustedLabels.length > 0 &&
          !trustedLabels.some(([label]) => label === onMain));
      const ours = [...labels.values()].some((who) => who.some((claimant) => claimant.local));
      if (check && !(clash && ours)) continue;
      if (clash) failures++;
      lines.push(`${clash ? "COLLISION" : "claimed"}  ${registry} ${number}`);
      if (onMain !== undefined && !labels.has(onMain)) lines.push(`    ${BASE}: ${onMain}`);
      for (const [label, who] of labels)
        lines.push(`    ${label}`, ...who.map((claimant) => `      ${claimant.name}`));
    }
  }
  return { lines, failures };
}
