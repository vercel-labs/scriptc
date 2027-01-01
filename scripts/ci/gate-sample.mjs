// The required gate's corpus sample: a deterministic, cost-stratified subset of the differential corpus
// (scripts/ci/gate-tests.mjs, and tests/harness/shard.ts's corpusSample).
//
// The gate runs before a merge, so it cannot run every program. Cost is what makes a corpus program slow, and a
// sample drawn at random would be dominated by the cheap ones: the corpus's cost curve is long-tailed, and the
// programs that take minutes each are the ones a compiler change is most likely to break. The strata are ordered
// by measured cost, and every stratum contributes the same number of programs, so a slow class of programs is
// represented as well as a fast one.
//
// The selection is a pure function of the program list, the costs and the size, so two runs of the same job pick
// the same programs from the same commit.

/** Programs the gate's sample aims for. The corpus is over eight thousand programs; six hundred is the slice that
 * fits four shards of the shared runner beside the rest of the gate. */
export const GATE_SAMPLE_SIZE = 600;

/** Cost strata the sample draws from. Eight is enough to separate the cheap programs from the minutes-long ones
 * without leaving a stratum too small to sample. */
export const GATE_STRATA = 8;

/**
 * `size` programs from `keys`, spread evenly over the cost strata of `costOf`.
 * Within a stratum the pick is a fixed stride over the cost-sorted programs, so the result depends only on the
 * arguments: no randomness, and a corpus that grows appends to a stratum instead of reshuffling the sample.
 */
export function stratifiedSample(keys, costOf, size = GATE_SAMPLE_SIZE) {
  const sorted = [...keys].sort((a, b) => {
    const difference = costOf(a) - costOf(b);
    if (difference !== 0) return difference;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const perStratum = Math.max(1, Math.ceil(size / GATE_STRATA));
  const picked = [];
  for (let stratum = 0; stratum < GATE_STRATA; stratum += 1) {
    const start = Math.floor((sorted.length * stratum) / GATE_STRATA);
    const end = Math.floor((sorted.length * (stratum + 1)) / GATE_STRATA);
    const slice = sorted.slice(start, end);
    const take = Math.min(perStratum, slice.length);
    const stride = take === 0 ? 1 : slice.length / take;
    for (let index = 0; index < take; index += 1) {
      picked.push(slice[Math.min(slice.length - 1, Math.floor(index * stride))]);
    }
  }
  return [...new Set(picked)];
}
