// A Map seeded from a JavaScript array literal of spreads stores every
// entry's own key and value. An entry spread the checker types as an
// ordinary array (an untyped callback's [key, value] result) proves neither
// the key nor the value slot, so the map is built at checked-dynamic slots
// instead of the narrow layout inferred from the typed spread beside it.
const OPTIONS = {
  a: { long: '--list-full' },
  d: { long: '--delimiter', value: true },
};
const LONG_ONLY = {
  '--signal': { value: true },
};
const LONG_OPTIONS = new Map([
  ...Object.values(OPTIONS).map((spec) => [spec.long, spec]),
  ...Object.entries(LONG_ONLY),
]);
console.log('size:', LONG_OPTIONS.size, 'a:', JSON.stringify(LONG_OPTIONS.get('--list-full')));
console.log('d:', JSON.stringify(LONG_OPTIONS.get('--delimiter')));
console.log('signal:', JSON.stringify(LONG_OPTIONS.get('--signal')));
// Duplicates keep the last value, in either direction, and the iteration
// order is insertion order.
const merged = new Map([
  ...Object.entries(LONG_ONLY),
  ...[['--signal', { value: false }]],
]);
console.log('merged:', merged.size, JSON.stringify([...merged]));
const typed = new Map([
  ['x', 1],
  ...Object.entries({ y: 2 }),
]);
console.log('typed:', typed.size, typed.get('x'), typed.get('y'));
