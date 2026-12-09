"use strict";
// A ReadonlyMap or ReadonlySet view of a collection is the same handle: an own
// iteration member the program gave the Map or Set runs when the view reads
// it, instead of a fast path walking the native collection.

const m = new Map([["a", 1]]);
Object.defineProperty(m, "values", {
  value: function () {
    return Iterator.from([99]);
  },
  configurable: true,
});
/** @type {ReadonlyMap<string, number>} */
const mapView = m;
console.log("map view first", mapView.values().next().value);
const mapSeen = [];
for (const v of mapView.values()) mapSeen.push(v);
console.log("map view for-of", mapSeen.join(","));
console.log("map view get", mapView.get("a"), mapView.size);

const s = new Set([1, 2]);
Object.defineProperty(s, "values", {
  value: function () {
    return Iterator.from([88]);
  },
  configurable: true,
});
/** @type {ReadonlySet<number>} */
const setView = s;
console.log("set view first", setView.values().next().value);
const setSeen = [];
for (const v of setView.values()) setSeen.push(v);
console.log("set view for-of", setSeen.join(","));
console.log("set view has", setView.has(2), setView.size);

// An unshadowed view keeps the builtin walk.
/** @type {ReadonlyMap<string, number>} */
const plainView = new Map([["z", 26]]);
console.log("plain view", [...plainView.values()].join(","));
