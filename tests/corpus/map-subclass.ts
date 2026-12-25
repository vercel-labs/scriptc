// Classes that extend the builtin Map: the instance carries Map's storage
// in a hidden slot, super() seeds it with the Map constructor's supported
// seeds, and the Map methods the class does not declare run over that slot.
// A declared override can call the base implementation through super. A
// class that overrides set seeds by calling super() and then this.set, the
// same dispatch Node's Map constructor performs (and the class lowering
// refuses super(seed) there, because the constructor-time dispatch differs).

class Cache<Key, Value> extends Map<Key, Value> {
  hits = 0;

  constructor(entries?: [Key, Value][]) {
    super();
    for (const [key, value] of entries ?? []) this.set(key, value);
  }

  get(key: Key): Value | undefined {
    this.hits++;
    return super.get(key);
  }

  set(key: Key, value: Value): this {
    super.set(key, value);
    return this;
  }
}

const cache = new Cache<string, number>([
  ['a', 1],
  ['b', 2],
]);
console.log(cache.size, cache.get('a'), cache.hits, cache.has('b'), cache.has('c'));
console.log([...cache.keys()].join(','), [...cache.values()].join(','));
console.log(cache.set('c', 3) === cache, cache.size);
console.log(cache.delete('a'), cache.delete('a'), cache.size);
cache.clear();
console.log(cache.size, [...cache.entries()].length);

// The class's own fields follow the hidden Map slot and keep their values.
const counters = new Cache<number, string>(undefined);
counters.set(1, 'one');
console.log(counters.get(1), counters.hits, counters instanceof Map, counters instanceof Cache);

// A class without a constructor inherits the default one; an empty map.
class Empty extends Map<string, number> {}
const empty = new Empty();
console.log(empty.size, empty instanceof Map, empty instanceof Empty, empty.get('x'));

// The hidden Map storage is the instance's own entries.
counters.set(2, 'two');
console.log(counters.size, counters.get(2), counters instanceof Map);

// A class with no set override takes the seed in super(entries) directly:
// the Map constructor's per-entry calls land on the inherited Map.prototype
// set, which seeds the same hidden storage.
class Plain extends Map<number, string> {
  constructor(entries: [number, string][]) {
    super(entries);
  }
}
const plain = new Plain([
  [1, 'one'],
  [2, 'two'],
]);
console.log(plain.size, plain.get(1), plain.has(2), plain instanceof Map);
