// `Object.assign(defaults, opts)` over two object literals — the
// options-merge idiom every configuration library uses: the source's own
// keys copy onto the target in place, keys the target never had stay
// readable through the result, and the expression IS the target (both
// names alias one object, so later writes show through either).
function mergeOptions(defaults, opts) {
  const merged = Object.assign(defaults, opts);
  return { merged, defaults };
}
const { merged, defaults } = mergeOptions(
  { allowShortKeys: false, counterLength: 8, counterRight: false, rounds: 20 },
  { counterRight: true, counterLength: 4 }
);
console.log("overlap", merged.rounds, merged.counterLength, merged.counterRight, merged.allowShortKeys);
console.log("aliased", merged === defaults, defaults.counterLength, defaults.counterRight);

// A key only the source carries lands on the target too.
function hchacha() { return 1; }
const withExtra = mergeOptions(
  { rounds: 20 },
  { extendNonceFn: hchacha, counterLength: 8 }
);
console.log("extra", typeof withExtra.merged.extendNonceFn, withExtra.merged.counterLength, withExtra.merged.rounds);

// Writes through the merged object reach the target's declared keys.
merged.rounds = 12;
console.log("writeback", defaults.rounds, merged.rounds);

// A missing source argument merges nothing.
const alone = mergeOptions({ a: 1 }, undefined);
console.log("empty", alone.merged.a, alone.merged.counterLength);
