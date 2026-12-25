// quick-lru 7.3.0 (the published package, MIT) compiles from its own
// JavaScript: a class that extends Map with private fields, generators and
// dual-cache LRU bookkeeping.
import QuickLRU from 'quick-lru';

const evicted: string[] = [];
const lru = new QuickLRU<string, number>({
  maxSize: 3,
  onEviction: (key: string, value: number) => evicted.push(`${key}=${value}`),
});

for (const key of ['a', 'b', 'c', 'd', 'e']) lru.set(key, key.charCodeAt(0));
console.log(lru.size, [...lru.keys()].join(','), evicted.join('|'));
console.log(lru.has('a'), lru.has('e'), lru.get('e'), lru.peek('e'));
console.log(lru.maxSize, lru.maxAge, lru.toString());

lru.resize(2);
console.log(lru.size, [...lru.values()].join(','), evicted.length);
lru.evict(1);
console.log(lru.size, [...lru.entries()].map(([key, value]) => key + value).join(','));

const seen: string[] = [];
lru.forEach((value: number, key: string, map) => {
  seen.push(`${key}=${value}:${map instanceof QuickLRU}`);
});
console.log(seen.join(','));

lru.set('x', 120).set('y', 121);
console.log([...lru.entriesDescending()].map(([key, value]) => `${key}${value}`).join(','));
console.log(lru.delete('x'), lru.size);

const copy = new QuickLRU<string, number>({ maxSize: 2 });
copy.set('q', 1);
console.log(copy instanceof Map, copy.size, [...copy].length);
lru.clear();
console.log(lru.size, [...lru].length);
