'use strict';

// Set and Map lookups compare their argument with the stored keys and never
// convert it: a null or undefined key that a typed collection cannot hold
// answers the miss result (false, or undefined for Map.get) instead of
// throwing the key conversion's TypeError. This is JavaScript input because
// the checker rejects such an argument at a typed call site.

const verbs = new Set(['add', 'commit', 'push']);
const counts = new Map([
  ['add', 1],
  ['push', 2],
]);
const numbers = new Set([1, 2, 3]);
const seen = [];

function parseVerb(command) {
  return command.includes('-c') ? null : 'add';
}

function parseCount(command) {
  return command.includes('-d') ? undefined : 2;
}

function report(label, value) {
  seen.push(label + '=' + String(value));
}

const verb = parseVerb('git -c alias.x=1 x');
const count = parseCount('git -d x');

// A union key the collection cannot match answers the miss result.
report('set.has(maybe null)', verbs.has(verb));
report('set.delete(maybe null)', verbs.delete(verb));
report('map.has(maybe null)', counts.has(verb));
report('map.get(maybe null)', counts.get(verb));
report('map.delete(maybe null)', counts.delete(verb));
report('map.get(maybe undefined)', counts.get(count));

// The matching arm still answers from the collection, and removes what it
// finds.
report('set.has(match)', verbs.has(parseVerb('git add')));
report('map.get(match)', counts.get(parseVerb('git add')));
report('set.delete(match)', verbs.delete('push'));
report('set.size after delete', verbs.size);
report('set.has after delete', verbs.has('push'));

// A direct null or undefined argument is the same miss.
report('set.has(null)', verbs.has(null));
report('set.has(undefined)', verbs.has(undefined));
report('set.delete(undefined)', verbs.delete(undefined));
report('map.has(null)', counts.has(null));
report('map.get(null)', counts.get(null));
report('map.get(undefined)', counts.get(undefined));

// A key type that holds the unit still matches it.
const nullable = new Set(['a', null]);
const nullableKeys = new Map([
  ['a', 1],
  [null, 2],
]);
report('set of null has(null)', nullable.has(null));
report('map of null get(null)', nullableKeys.get(null));
report('map of null has(undefined)', nullableKeys.has(undefined));

// Number keys take the same miss.
const zero = parseCount('git -d x') === undefined ? null : 1;
report('numbers.has(null)', numbers.has(zero));
report('numbers.has(3)', numbers.has(3));
report('numbers.delete(null)', numbers.delete(zero));
report('numbers.size after delete', numbers.size);

// The argument is evaluated exactly once, and the receiver first.
function key(label) {
  console.log('key ' + label);
  return label === 'missing' ? null : 'add';
}
function collection(label) {
  console.log('collection ' + label);
  return verbs;
}
report('set.has(pure)', collection('first').has(key('add')));
report('set.has(nullish)', collection('second').has(key('missing')));
report('set.has(call)', verbs.has(key('add')));

// A key that replaces the receiver looks in the Set the call started with: the
// receiver is read before the argument runs, so the hit arm still finds 'add'
// and the miss arm answers false rather than throwing.
let current = new Set(['add']);
function replaceSet(hit) {
  current = new Set(['remove']);
  return hit ? 'add' : null;
}
report('set.has(key replaces receiver, hit)', current.has(replaceSet(true)));
report('set.has(key replaces receiver, miss)', current.has(replaceSet(false)));
report('set.has after replacement', current.has('add'));

console.log(seen.join('\n'));
