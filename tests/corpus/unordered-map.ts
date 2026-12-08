// UnorderedMap: the flat integer-keyed Map. get/set/has/delete/clear/size
// only, with keys taken from literals, Int32 values and integer arithmetic.
import { UnorderedMap } from "@scriptc/experimental";
import type { Int32 } from "@scriptc/types";

const m = new UnorderedMap<number, number>();
console.log("empty", m.size, m.has(0), m.get(0) === undefined);

m.set(0, 10);
m.set(-5, 20);
m.set(2147483647, 30);
m.set(4294967295, 40);
console.log("size", m.size);
console.log("has", m.has(0), m.has(-5), m.has(1), m.has(2147483647), m.has(4294967295));

const zero = m.get(0);
if (zero !== undefined) console.log("zero", zero, zero + 1);
const miss = m.get(1);
console.log("miss", miss === undefined, miss !== undefined);

// Overwrite keeps one entry and replaces the value.
m.set(0, 11);
m.set(0, 12);
const overwritten = m.get(0);
if (overwritten !== undefined) console.log("overwrite", m.size, overwritten);

// Packed keys (id * 32 + kind) and a running sum, all Int32 facts.
let sum = 0;
for (let i: Int32 = 0; i < 500; i++) {
  const key = i * 32 + 7;
  m.set(key, i);
  const got = m.get(key);
  if (got !== undefined) sum += got;
}
console.log("packed sum", sum, m.size);

// uint32 hash keys: bitwise operations prove the exact integer.
let hits = 0;
for (let i: Int32 = 0; i < 50; i++) {
  const h = ((i * 2654435761) | 0) >>> 0;
  m.set(h, i);
  if (m.has(h)) hits++;
}
console.log("hash hits", hits);
const h0 = ((7 * 2654435761) | 0) >>> 0;
const hashCode = m.get(h0);
const hashMiss = m.get(h0 + 1);
console.log("hash value", hashCode === 7, hashMiss === undefined);

// delete returns whether the key existed; deleted keys can come back.
console.log("delete", m.delete(0), m.delete(0), m.size);
m.set(0, 99);
const back = m.get(0);
if (back !== undefined) console.log("back", back);

// Clear drops everything.
m.clear();
console.log("clear", m.size, m.has(0), m.get(-5) === undefined, m.delete(0));

// String values exercise the reference-value ownership (retain/release).
const names = new UnorderedMap<number, string>();
for (let i: Int32 = 0; i < 100; i++) names.set(i, "v" + (i % 10));
const name = names.get(7);
const missingName = names.get(1000);
if (name !== undefined) console.log("names", names.size, name, missingName === undefined);
console.log("names delete", names.delete(7), names.size, names.get(7) === undefined);
names.set(7, "again");
const again = names.get(7);
if (again !== undefined) console.log("names set", again);

// Boolean values.
const flags = new UnorderedMap<number, boolean>();
flags.set(3, true);
flags.set(4, false);
const yes = flags.get(3);
const no = flags.get(4);
if (yes !== undefined && no !== undefined) console.log("flags", flags.size, yes, no, flags.get(5) === undefined);
flags.delete(3);
console.log("flags delete", flags.size, flags.get(3) === undefined);

names.clear();
console.log("names clear", names.size, names.get(7) === undefined);

// Object values with a reference cycle exercise the traced-value path.
class Entry {
  id: number;
  next: Entry | undefined;
  constructor(id: number) {
    this.id = id;
    this.next = undefined;
  }
}
const nodes = new UnorderedMap<number, Entry>();
const first = new Entry(1);
const second = new Entry(2);
first.next = second;
second.next = first;
nodes.set(10, first);
nodes.set(20, second);
const gotNode = nodes.get(10);
if (gotNode !== undefined) console.log("nodes", nodes.size, gotNode.id, gotNode.next === second);
nodes.delete(10);
console.log("nodes after delete", nodes.size, nodes.get(10) === undefined);
nodes.clear();
console.log("nodes cleared", nodes.size);
