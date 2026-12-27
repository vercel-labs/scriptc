// A Map or Set lookup whose argument is `any` — a key whose value only the
// runtime knows — compares the value with the stored keys and never converts
// it. ECMAScript compares by SameValueZero, so a value of another runtime kind
// than the key type cannot equal any key: the call answers its miss result
// (false, or undefined for Map.get) instead of throwing the key conversion's
// TypeError. The kind test stands in for the type: the key type's own runtime
// kind reaches the lookup, and every other kind answers the miss.

const verbs = new Set<string>(['add', 'commit', 'push']);
const counts = new Map<string, number>([
  ['add', 1],
  ['push', 2],
]);
const numbers = new Set<number>([1, 2, 3]);
const flags = new Map<boolean, string>([
  [true, 'yes'],
  [false, 'no'],
]);
const nullable = new Map<string | null, number>([
  ['a', 1],
  [null, 2],
]);
const mixed = new Map<string | number, string>([
  ['a', 'str'],
  [2, 'num'],
]);

// The same three values no string-keyed collection can hold.
const missing: any = undefined;
const alsoMissing: any = null;
const wrongKind: any = 7;
const objectKey: any = { n: 1 };

console.log('set.has(undefined)', verbs.has(missing));
console.log('set.delete(undefined)', verbs.delete(missing));
console.log('set.has(null)', verbs.has(alsoMissing));
console.log('set.delete(null)', verbs.delete(alsoMissing));
console.log('set.has(number)', verbs.has(wrongKind));
console.log('set.has(object)', verbs.has(objectKey));
console.log('set.size after misses', verbs.size);

console.log('map.get(undefined)', counts.get(missing));
console.log('map.has(null)', counts.has(alsoMissing));
console.log('map.get(number)', counts.get(wrongKind));
console.log('map.delete(object)', counts.delete(objectKey));
console.log('map.size after misses', counts.size);

// A value of the key type still reaches the lookup and finds its entry.
const hit: any = 'add';
console.log('set.has(hit)', verbs.has(hit));
console.log('map.get(hit)', counts.get(hit));
console.log('set.delete(hit)', verbs.delete(hit));
console.log('set.has after delete', verbs.has(hit));
console.log('set.size after delete', verbs.size);

// Number and boolean key types take the same guard.
const one: any = 1;
const twoAsString: any = '2';
console.log('numbers.has(1)', numbers.has(one));
console.log('numbers.has("2")', numbers.has(twoAsString));
console.log('numbers.delete("2")', numbers.delete(twoAsString));
console.log('numbers.size after miss', numbers.size);
const flag: any = true;
const notFlag: any = 'yes';
console.log('flags.get(true)', flags.get(flag));
console.log('flags.get("yes")', flags.get(notFlag));

// A key type that holds null still matches the null key, and a key type of
// primitives matches whichever primitive arm the value holds.
const nullKey: any = null;
const strKey: any = 'a';
const numKey: any = 2;
const absentKey: any = 3;
console.log('nullable.get(null)', nullable.get(nullKey));
console.log('nullable.get("a")', nullable.get(strKey));
console.log('nullable.get(number)', nullable.get(wrongKind));
console.log('mixed.get("a")', mixed.get(strKey));
console.log('mixed.get(2)', mixed.get(numKey));
console.log('mixed.get(3)', mixed.get(absentKey));

// The argument is evaluated once, after the receiver, even when the guard's
// miss branch skips the lookup.
function key(label: string): any {
  console.log('key ' + label);
  return label === 'missing' ? null : 'commit';
}
function collection(): Set<string> {
  console.log('collection');
  return verbs;
}
console.log('set.has(pure)', collection().has(key('commit')));
console.log('set.has(nullish)', collection().has(key('missing')));

// A key that replaces the receiver looks in the Set the call started with.
let current = new Set<string>(['add']);
function replaceSet(hit: boolean): any {
  current = new Set<string>(['remove']);
  return hit ? 'add' : null;
}
console.log('set.has(key replaces receiver, hit)', current.has(replaceSet(true)));
console.log('set.has(key replaces receiver, miss)', current.has(replaceSet(false)));
console.log('set.has after replacement', current.has('add'));
