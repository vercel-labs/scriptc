// A spread of a source whose optional field the caller leaves undefined.
// JavaScript writes the key holding undefined; the copy cannot narrow the
// read into a slot that cannot hold it, so it takes the spread-override
// completion: the earlier contributor's value stays and the key keeps its
// position. The copy used to lower as a key-presence test followed by a
// narrowing, which trapped ("undefined is not representable in the target
// union"). The merge below pins the key set, the other field's value and
// the enumeration order; the value written for an explicitly-undefined key
// is the completion's (see the spread-override completion note in
// 1545-spread-order-and-optional.ts).
type Opts = { a?: number; b?: number };

function merge(d: { a: number; b: number }, o: Opts) {
  return { ...d, ...o };
}

const explicitUndefined = merge({ a: 1, b: 2 }, { a: undefined });
console.log(explicitUndefined.b, "a" in explicitUndefined, Object.keys(explicitUndefined).join(","));

const absent = merge({ a: 1, b: 2 }, {});
console.log(absent.b, "a" in absent, Object.keys(absent).join(","));

const provided = merge({ a: 1, b: 2 }, { b: 4 });
console.log(provided.a, provided.b, Object.keys(provided).join(","));

// A binding in between spreads the same way, and the record it holds keeps
// the shape the caller observes.
const held = merge({ a: 1, b: 2 }, { a: undefined });
console.log(held.b, Object.keys(held).join(","));
