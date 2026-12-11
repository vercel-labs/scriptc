// A generic class whose field type reaches a conditional type through
// `ReturnType<typeof setTimeout>` (`Timer = ReturnType<typeof setTimeout>` is
// conditional, so a type parameter it mentions is literal-sensitive) keeps ONE
// instantiated class identity: the `new` site, the constructor's `this` and
// the method bodies' `this` all name the same instantiation, whose
// `Map<K, { value: V; timer?: Timeout }>` field inserts, reads and clears
// timer handles.
type Entry<T> = { value: T; timer?: ReturnType<typeof setTimeout> };

class TimedEntries<K, V> {
  private readonly entries = new Map<K, Entry<V>>();
  private readonly ttl: number;
  constructor(ttl: number) {
    this.ttl = ttl;
  }
  getTtl(): number {
    return this.ttl;
  }
  // The value's deadline timer lives in the entry itself; a replaced entry
  // clears the timer it is replacing.
  add(key: K, value: V, delay: number): void {
    const previous = this.entries.get(key);
    if (previous !== undefined && previous.timer !== undefined) clearTimeout(previous.timer);
    const entry: Entry<V> = {
      value,
      timer: setTimeout(() => {
        console.log("expire", key);
        this.entries.delete(key);
      }, delay),
    };
    this.entries.set(key, entry);
  }
  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    return entry === undefined ? undefined : entry.value;
  }
  // Clearing reads the timer out of the entry and cancels it: a cleared key
  // never expires.
  clear(key: K): boolean {
    const entry = this.entries.get(key);
    if (entry === undefined) return false;
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    return this.entries.delete(key);
  }
  size(): number {
    return this.entries.size;
  }
}

const entries = new TimedEntries<string, number>(42);
console.log("ttl", entries.getTtl());
entries.add("a", 1, 10);
entries.add("b", 2, 20);
entries.add("c", 3, 20);
console.log("size", entries.size(), entries.get("a"), entries.get("c"), entries.get("missing"));
// Replacing "a" clears its first timer; its second one expires.
entries.add("a", 10, 15);
console.log("replaced", entries.get("a"));
// Clearing "b" cancels its timer: only "a" and "c" expire.
console.log("clear b", entries.clear("b"), "clear missing", entries.clear("missing"));
setTimeout(() => {
  console.log("end", entries.size(), entries.get("a"), entries.get("c"));
}, 30);
