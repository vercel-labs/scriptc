// Two weak-only records whose ref fields are a number[] and a Key[]
// respectively, in the same sorted positions: allocation and teardown are the
// same instructions, but the weak analysis's trace visits the Key[] and not
// the number[]. Folding their descriptors would give both shapes one collector
// registry id, and one layout's weak trace would run over the other.
interface Key {
  tag: string;
}
interface NumericArray {
  arr: number[];
  k: Key;
}
interface KeyArray {
  arr: Key[];
  k: Key;
}

const weak = new WeakMap<object, unknown>();
let live: KeyArray[] = [];
for (let i = 0; i < 20000; i++) {
  const k: Key = { tag: `k${i}` };
  const a: NumericArray = { arr: [i], k };
  const b: KeyArray = { arr: [k], k };
  const ring: { a: NumericArray; b: KeyArray; next?: unknown } = { a, b };
  ring.next = ring;
  // The key is the record a and b hold: the shapes reaching it are the
  // weak-only ones whose traces must stay apart.
  weak.set(k, i % 2 === 0 ? a : b);
  if (i % 97 === 0) live.push(b);
  if (live.length > 32) live = live.slice(-32);
}
let check = 0;
for (const b of live) check += b.arr.length + b.arr[0]!.tag.length + b.k.tag.length;
console.log("check", check, "live", live.length);
