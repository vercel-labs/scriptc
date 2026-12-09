"use strict";
// An own iteration member a collection gets through Object.defineProperty
// under a key that is not a literal replaces the builtin member: the key's
// value names the member, not the variable's spelling, and a key whose value
// the compiler cannot know may name any member. A fast path that walks the
// native collection declines the member, so the one the program added runs.

// A constant key: the member its value names.
const keyed = new Map([["a", 1]]);
const key = "values";
Object.defineProperty(keyed, key, {
  value: function () {
    return Iterator.from([99]);
  },
  configurable: true,
});
const stored = keyed.values;
console.log("constant stored", stored.call(keyed).next().value);
console.log("constant direct", keyed.values().next().value);
console.log("constant for-of", [...keyed.values()].join(","));
delete keyed.values;
console.log("constant restored", keyed.values().next().value);

// A key variable spelled like a member names the member its value holds.
const plain = new Map([["b", 2]]);
const values = "label";
Object.defineProperty(plain, values, { value: 5, configurable: true, enumerable: true });
console.log("spelled", plain.values().next().value, plain.label);

// A key built at runtime may name any member.
let built = "val";
built += "ues";
const opened = new Set([3]);
Object.defineProperty(opened, built, {
  value: function () {
    return Iterator.from([77]);
  },
  configurable: true,
});
console.log("built direct", opened.values().next().value);
const seen = [];
for (const v of opened.values()) seen.push(v);
console.log("built for-of", seen.join(","));
console.log("built has", opened.has(3), opened.size);

// A computed descriptor name in defineProperties.
const described = new Map([["c", 3]]);
Object.defineProperties(described, {
  [key]: {
    value: function () {
      return Iterator.from([55]);
    },
    configurable: true,
  },
});
console.log("described", described.values().next().value);
