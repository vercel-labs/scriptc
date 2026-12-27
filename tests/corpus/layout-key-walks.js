// Key walks over objects in layout mode reuse each layout's key strings:
// for-in, Object.keys, Object.entries, Object.values, Object.assign and
// spread. Objects that share a key sequence share the strings; an object
// that gains or deletes a key during a walk, a returned key array that the
// program changes, and a key string the program extends must never change
// what a later walk over another object of the same keys reports.
function keysIn(o) {
  const out = [];
  for (const k in o) out.push(k);
  return out;
}

function make(i) {
  return { name: "n" + i, count: i, ratio: i / 4, on: i % 2 === 0, none: null, list: [i] };
}
const a = make(1);
const b = make(2);
console.log(keysIn(a).join(","), Object.keys(b).join(","));
console.log(JSON.stringify(Object.entries(a)), JSON.stringify(Object.values(b)));

// Array-index keys come first in ascending order, the rest in insertion order.
const indexed = [];
for (let i = 0; i < 3; i++) indexed.push({ 10: i, b: "x", 2: true, a: i * 2, 0: "zero" });
for (const o of indexed) console.log(keysIn(o).join(","), Object.keys(o).join(","));
console.log(JSON.stringify(Object.entries(indexed[1])), JSON.stringify({ ...indexed[2] }));
console.log(JSON.stringify(Object.assign({ first: 1 }, indexed[0])));
console.log(keysIn({ 4294967294: 1, 4294967295: 2, "01": 3, 1: 4 }).join(","));

// A changed key array is the program's own copy.
const ks = Object.keys(a);
ks.push("extra");
ks[0] = "renamed";
ks.sort();
console.log(ks.join(","), "|", Object.keys(b).join(","), "|", keysIn(a).join(","));

// Extending a key string leaves the next walk's keys alone.
for (let k in a) {
  k += "!";
  if (k.length > 5) k += "?";
}
let joined = "";
for (const k of Object.keys(b)) joined += k + ";";
joined += "end";
console.log(joined, keysIn(make(3)).join(","));

// Keys added and deleted during for-in: the walk visits the snapshot and
// skips deleted keys, and later walks see each object's own keys.
const grow = make(4);
const seen = [];
for (const k in grow) {
  seen.push(k);
  if (k === "count") {
    grow.added = 1;
    delete grow.ratio;
  }
}
console.log(seen.join(","), "|", Object.keys(grow).join(","), "|", Object.keys(make(5)).join(","));

// An object that leaves the layout (a key deleted) and one that stays.
const left = make(6);
const stay = make(7);
delete left.on;
console.log(keysIn(left).join(","), "|", keysIn(stay).join(","));
left.on = false;
console.log(Object.keys(left).join(","), JSON.stringify(Object.entries(left).slice(-2)));

// Number slots read after a key walk keep their values.
const nums = { x: 1.5, y: -0, z: 2 ** 53, w: NaN };
console.log(Object.keys(nums).join(","), Object.is(nums.y, -0), nums.z, nums.w);
console.log(JSON.stringify(Object.values(nums)), Object.is(Object.values(nums)[1], -0));
nums.x += 1;
console.log(nums.x, JSON.stringify(Object.entries(nums)));

// Many objects of one shape, walked repeatedly.
let total = 0;
let lengths = 0;
for (let i = 0; i < 2000; i++) {
  const o = make(i);
  for (const k in o) lengths += k.length;
  for (const [k, v] of Object.entries(o)) if (typeof v === "number") total += v + k.length;
  const copy = { ...o, extra: i };
  total += copy.count + Object.keys(copy).length;
}
console.log(total, lengths);

// Wide objects walked after every added key: past the thread's budget for
// cached key strings, walks build their keys per walk, and both kinds of
// walk report the same keys in the same order.
let wideKeys = 0;
let wideHash = 0;
for (let c = 0; c < 10; c++) {
  const wide = {};
  for (let i = 0; i < 250; i++) {
    wide[i % 7 === 0 ? String(1000 - i) : "c" + c + "_" + i] = i;
    const keys = Object.keys(wide);
    wideKeys += keys.length;
    let walked = 0;
    for (const k in wide) walked += k.length;
    wideHash = (wideHash * 31 + walked + keys[keys.length - 1].length + keys[0].length) | 0;
  }
  const entries = Object.entries(wide);
  console.log(c, entries.length, entries[0].join("="), entries[entries.length - 1].join("="), JSON.stringify({ ...wide }).length);
}
console.log(wideKeys, wideHash);

// The empty object and an object with a prototype that adds keys.
console.log(keysIn({}).length, Object.keys({}).length, JSON.stringify(Object.entries({})));
const proto = { inherited: 1 };
const child = Object.create(proto);
child.own = 2;
console.log(keysIn(child).join(","), Object.keys(child).join(","));
