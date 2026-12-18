// Dynamic-tier reads of keys an object lacks: the read site caches the
// absent answer and answers it inline, so every change that can give the
// receiver or its prototype chain the key must reach the read: a key added
// to the receiver or to another object of its shape, a key added to, or
// deleted from, the prototype the read walked past, a getter there, a
// replaced prototype, and a prototype that gains its own prototype. (A key
// added to Object.prototype is refused at run time, SC1090, which is what
// lets a receiver with the default prototype cache an absent key.)
function dyn(value) {
  return value;
}
function getStyle(props) {
  return props.style;
}
function hasStyle(props) {
  return props.style !== undefined;
}
function getColor(o) {
  return o.color;
}
function getAt(o, k) {
  return o[k];
}
function show(v) {
  return v === undefined ? "undefined" : typeof v === "function" ? "function" : JSON.stringify(v);
}

// Optional props read on parsed records: absent, absent, absent, then
// present on a record of the same shape and on one that gains the key.
var parsed = JSON.parse('[{"id":1,"title":"a"},{"id":2,"title":"b"},{"id":3,"title":"c"}]');
var misses = 0;
for (var round = 0; round < 200; round++)
  for (var i = 0; i < parsed.length; i++) if (!hasStyle(parsed[i])) misses++;
console.log("parsed absent", misses, show(getStyle(parsed[0])));
var withStyle = JSON.parse('{"id":4,"title":"d","style":{"color":"red"}}');
console.log("parsed present", show(getStyle(withStyle)), hasStyle(withStyle));
parsed[1].style = "late";
var later = [];
for (var i = 0; i < parsed.length; i++) later.push(show(getStyle(parsed[i])));
console.log("added later", later.join(","));
// The other records keep the old shape and stay absent.
for (var round = 0; round < 50; round++) getStyle(parsed[0]);
console.log("still absent", show(getStyle(parsed[0])), show(getStyle(parsed[2])));
parsed[2].style = undefined;
console.log("added undefined", show(getStyle(parsed[2])), "style" in parsed[2]);
delete parsed[1].style;
console.log("deleted", show(getStyle(parsed[1])), "style" in parsed[1]);

// Absent through one prototype: the read walks past `base`, which later
// gains, loses and redefines the key.
var base = dyn({ kind: "base" });
var kids = [];
for (var i = 0; i < 3; i++) {
  var kid = Object.create(base);
  kid.n = i;
  kids.push(kid);
}
function colors() {
  var out = [];
  for (var i = 0; i < kids.length; i++) out.push(show(getColor(kids[i])));
  return out.join(",");
}
for (var round = 0; round < 100; round++) colors();
console.log("proto absent", colors());
base.color = "blue";
console.log("proto gained", colors());
kids[0].color = "own";
console.log("own shadows", colors());
delete base.color;
console.log("proto lost", colors());
for (var round = 0; round < 100; round++) colors();
Object.defineProperty(base, "color", {
  get: function () {
    return "getter:" + this.n;
  },
  configurable: true,
});
console.log("proto getter", colors());
delete base.color;
for (var round = 0; round < 100; round++) colors();
console.log("getter gone", colors());

// One shape, two prototypes, one site: each receiver keeps its own entry,
// and a prototype mismatch on the first entry tries the second.
var protoA = dyn({ tag: "A" });
var protoB = dyn({ tag: "B", color: "green" });
var a = Object.create(protoA);
a.n = 1;
var b = Object.create(protoB);
b.n = 2;
var mixed = [];
for (var round = 0; round < 100; round++) {
  mixed[0] = show(getColor(a));
  mixed[1] = show(getColor(b));
}
console.log("two prototypes", mixed.join(","));
protoA.color = "amber";
console.log("first prototype gained", show(getColor(a)), show(getColor(b)));

// Replacing a receiver's prototype.
var plain = dyn({ n: 5 });
for (var round = 0; round < 100; round++) getColor(plain);
console.log("before setPrototypeOf", show(getColor(plain)));
Object.setPrototypeOf(plain, protoB);
console.log("after setPrototypeOf", show(getColor(plain)));
Object.setPrototypeOf(plain, null);
console.log("null prototype", show(getColor(plain)));

// The walked prototype gains a prototype of its own that has the key.
var middle = dyn({ level: "middle" });
var leaf = Object.create(middle);
leaf.n = 7;
for (var round = 0; round < 100; round++) getColor(leaf);
console.log("before deeper chain", show(getColor(leaf)));
Object.setPrototypeOf(middle, { color: "deep" });
console.log("deeper chain", show(getColor(leaf)));

// Computed reads of absent keys share the same caches.
var record = dyn({ a: 1 });
var keys = ["a", "b", "c"];
var seen = [];
for (var round = 0; round < 100; round++)
  for (var i = 0; i < keys.length; i++) seen[i] = show(getAt(record, keys[i]));
console.log("computed", seen.join(","));
record.c = 3;
console.log("computed added", show(getAt(record, "c")));

// Object.prototype's own members are never cached as absent.
var empty = dyn({ x: 1 });
for (var round = 0; round < 100; round++) {
  getAt(empty, "toString");
  getAt(empty, "constructor");
  getColor(empty);
}
console.log(
  "inherited",
  show(getAt(empty, "toString")),
  getAt(empty, "constructor") === Object,
  show(getColor(empty)),
);

// Unit tests of the values reads answer: stored undefined and null, absent
// keys, and every other kind of value, through === undefined, === null and
// == null.
function units(o) {
  var tests = [o.v === undefined, o.v !== undefined, o.v === null, o.v == null, o.v != null];
  return tests.map(Number).join("");
}
function f() {}
var stored = JSON.parse('[{"v":null},{"v":0},{"v":""},{"v":false},{"v":"s"},{"v":[]},{"v":{}},{}]');
stored.push(dyn({ v: undefined }), dyn({ v: f }), dyn({ v: f() }), dyn({ v: 10n }), dyn({ v: NaN }));
var unitRows = [];
for (var round = 0; round < 50; round++)
  for (var i = 0; i < stored.length; i++) unitRows[i] = units(stored[i]);
console.log("units", unitRows.join(" "));
