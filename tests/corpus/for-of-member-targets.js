const record = {};
for (record.v of [1, 2]) {}
console.log(record.v);
const text = "ab";
const holder = {};
for (holder.c of text) {}
console.log(holder.c);
const map = new Map([["k", 1], ["j", 2]]);
const pair = {};
for (pair.p of map) {}
console.log(pair.p[0], pair.p[1]);
const set = new Set([3, 4]);
const element = {};
for (element.e of set) {}
console.log(element.e);
const bytes = new Uint8Array([7, 8]);
const byte = {};
for (byte.b of bytes) {}
console.log(byte.b);
const params = new URLSearchParams("a=1&b=2");
const entry = {};
for (entry.q of params) {}
console.log(entry.q[0], entry.q[1]);
class Iter {
  *[Symbol.iterator]() {
    yield "x";
    yield "y";
  }
}
const custom = {};
for (custom.v of new Iter()) {}
console.log(custom.v);
const keys = ["a", "b"];
const dict = {};
let index = 0;
for (dict[keys[index++]] of [10, 20]) {}
console.log(dict.a, dict.b, index);
const target = {};
let reads = 0;
function receiver() {
  reads++;
  return target;
}
for (receiver().n of [1, 2]) {}
console.log(target.n, reads);
