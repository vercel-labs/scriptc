// The ES2025 Set compositions read their set-like argument through the
// argument's own prototype (GetSetRecord's Get(size), Get(has), Get(keys)), so
// an overridden Set.prototype.has, keys or size changes union, intersection,
// difference, symmetricDifference, isSubsetOf, isSupersetOf and isDisjointFrom,
// and Map.prototype's members do the same for a Map argument. A native Set or
// Map keeps its members in internal slots, so these reads have to reach the
// program's own member instead of the slots.
//
// Every argument here is a real Set or Map whose element type is not the
// receiver's (a member of another type, or a set built empty and filled), so
// the composition runs the runtime's set-like protocol rather than the typed
// desugar that substitutes the builtin members.

const show = (set) => [...set].join(",");
const log = (label, value) => console.log(label, value);

const builtinHas = Set.prototype.has;
const builtinKeys = Set.prototype.keys;

// has decides membership: the composition calls the argument's own has with
// the argument as `this`, whichever side of the algorithm it walks.
Set.prototype.has = function (value) {
  return value === 1;
};
log("has intersection", show(new Set([1, 2]).intersection(new Set([1, 2, "x"]))));
log("has intersection wide", show(new Set([1, 2, 3, 4]).intersection(new Set([1, 2, "x"]))));
log("has difference", show(new Set([1, 2]).difference(new Set([1, 2, "x"]))));
log("has symmetric", show(new Set([1, 2]).symmetricDifference(new Set([2, "x"]))));
log("has subset", new Set([1, 2]).isSubsetOf(new Set([1, 2, "x"])));
log("has disjoint", new Set([1, 2]).isDisjointFrom(new Set([1, 2, "x"])));
Set.prototype.has = builtinHas;

// A set built empty and filled has no element type of its own; its record
// reads the same three members.
const filled = new Set();
filled.add(1);
filled.add(2);
Set.prototype.has = function (value) {
  return value === 2;
};
log("filled intersection", show(new Set([1, 2]).intersection(filled)));
Set.prototype.has = builtinHas;

// keys drives the argument's side: an override that yields one other member
// changes every composition that walks it.
Set.prototype.keys = function () {
  let step = 0;
  return {
    next() {
      return step++ < 1 ? { value: 2, done: false } : { done: true };
    },
  };
};
log("keys union", show(new Set([1]).union(new Set([3, "x"]))));
log("keys intersection", show(new Set([1, 2, 3]).intersection(new Set([9, "x"]))));
log("keys symmetric", show(new Set([1]).symmetricDifference(new Set([9, "x"]))));
log("keys superset", new Set([1, 2, 3]).isSupersetOf(new Set([2, 9, "x"])));
Set.prototype.keys = builtinKeys;

// size is read once per composition, with the argument as `this`, and decides
// which side the algorithm walks: an argument claiming one member cannot hold
// a two-member receiver, so isSubsetOf answers false without testing a member.
const sizeDescriptor = Object.getOwnPropertyDescriptor(Set.prototype, "size");
const sized = new Set([1, 2, "x"]);
let sizeReads = 0;
let sizeReceiver;
Object.defineProperty(Set.prototype, "size", {
  configurable: true,
  get() {
    sizeReads += 1;
    sizeReceiver = this;
    return 1;
  },
});
log("size subset", new Set([1, 2]).isSubsetOf(sized));
log("size reads", sizeReads);
log("size receiver", sizeReceiver === sized);
Object.defineProperty(Set.prototype, "size", sizeDescriptor);

// has installed as an accessor is read once per record with the argument as
// the getter's `this`, and the function it answers is what the record calls.
let hasReceiver;
Object.defineProperty(Set.prototype, "has", {
  configurable: true,
  get() {
    hasReceiver = this;
    return function (value) {
      return value === 2;
    };
  },
});
log("accessor intersection", show(new Set([1, 2]).intersection(sized)));
log("accessor receiver", hasReceiver === sized);
Object.defineProperty(Set.prototype, "has", {
  value: builtinHas,
  writable: true,
  enumerable: false,
  configurable: true,
});

// A throwing has surfaces from the composition that called it.
Set.prototype.has = function () {
  throw new RangeError("has threw");
};
try {
  new Set([1]).intersection(new Set([1, "x"]));
  log("throwing has", "reached no throw");
} catch (error) {
  log("throwing has", error.name + " " + error.message);
}
Set.prototype.has = builtinHas;

// A Map argument reads Map.prototype's members, never Set.prototype's.
const builtinMapHas = Map.prototype.has;
const builtinMapKeys = Map.prototype.keys;
const entries = [
  [1, "a"],
  ["b", 2],
  [3, "c"],
];
Map.prototype.has = function (key) {
  return key === 2;
};
log("map intersection", show(new Set([1, 2]).intersection(new Map(entries))));
log("map difference", show(new Set([1, 2]).difference(new Map(entries))));
Map.prototype.has = builtinMapHas;
Map.prototype.keys = function () {
  let step = 0;
  return {
    next() {
      return step++ < 1 ? { value: "b", done: false } : { done: true };
    },
  };
};
log("map keys union", show(new Set([1]).union(new Map(entries))));
log("map keys symmetric", show(new Set([1]).symmetricDifference(new Map(entries))));
Map.prototype.keys = builtinMapKeys;

// With every prototype member restored, a native Set argument answers the
// builtin members again.
log("restored intersection", show(new Set([1, 2]).intersection(new Set([1, 2, "x"]))));
log("restored union", show(new Set([1, 2]).union(new Set([2, "x"]))));
log("restored subset", new Set([1, 2]).isSubsetOf(new Set([1, 2, "x"])));
