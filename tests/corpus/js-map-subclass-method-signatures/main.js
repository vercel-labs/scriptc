// A JavaScript class that extends Map and overrides its methods with
// signatures TypeScript's structural check rejects (generator results in
// place of MapIterator, an extra optional parameter on set). Node dispatches
// on the instance's class, and the class lowering compiles the JavaScript
// bodies; the checker's TS2416 is not a compile blocker.

class TracingMap extends Map {
  constructor(entries, onTrace) {
    super();
    this.traces = [];
    this.onTrace = onTrace;
    this.raw = entries === undefined || entries === null ? [] : [...entries];
    for (const [key, value] of this.raw) this.set(key, value);
  }

  set(key, value, options) {
    this.traces.push(['set', key, options === undefined ? null : options]);
    return super.set(key, value);
  }

  *keys() {
    for (const [key] of this) {
      yield key;
    }
  }

  *values() {
    for (const [, value] of this) {
      yield value;
    }
  }

  *entries() {
    for (const entry of this) {
      yield entry;
    }
  }

  *[Symbol.iterator]() {
    yield* this.raw;
  }
}

const map = new TracingMap([['a', 1]], () => {});
map.set('b', 2);
map.set('c', 3, { tag: 'c' });
console.log([...map.keys()].join(','), [...map.values()].join(','));
console.log([...map.entries()].map(([key, value]) => `${key}:${value}`).join(','));
console.log([...map].length, map.size, map.get('b'), map.has('a'), map.delete('a'));
console.log(map.traces.map((trace) => JSON.stringify(trace)).join('\n'));
console.log(map instanceof Map, map instanceof TracingMap);

// A subclass's accessor for an inherited Map member shadows the method, also
// for a descendant: a call through the ancestor type runs the getter, never
// the hidden Map storage.
let hasReads = 0;
class HasAccessor extends Map {
  get has() {
    hasReads += 1;
    return (key) => key === 'a';
  }
}
const accessor = new HasAccessor();
accessor.set('z', 1);
/** @type {Map<string, number>} */
const asMap = accessor;
console.log(asMap.has('a'), asMap.has('z'), hasReads);
