"use strict";
// Own iteration members the program adds to a collection handle replace that
// handle's iterator methods: a fast path that walks the native collection
// declines the shadowed member, so the member the program added runs, and
// deleting it restores the builtin. An unshadowed typed collection still maps
// onto the native walk. Every own member yields values of the type the
// collection's member declares.

// map.values().next().value, then the member deleted again.
const first = new Map([["a", 1]]);
console.log("plain first", first.values().next().value);
Object.defineProperty(first, "values", {
  get() {
    return function () {
      return Iterator.from([97]);
    };
  },
  configurable: true,
});
console.log("own first", first.values().next().value);
console.log("own terminal", first.values().toArray().join(","));
console.log("own chained", first
  .values()
  .map((value) => value + "!")
  .toArray()
  .join(","));
delete first.values;
console.log("restored first", first.values().next().value);

// Direct helper terminal and a fused for-of chain over a shadowed projection.
const chained = new Map([["k", 1]]);
let chainReads = 0;
Object.defineProperty(chained, "values", {
  get() {
    chainReads++;
    return function () {
      return Iterator.from([7, 8]);
    };
  },
  configurable: true,
});
console.log("fused for-of");
for (const value of chained.values().map((value) => value + "!")) console.log(value);
console.log("fused reads", chainReads);

// map.entries() consumed by a for-of head, and by a new Map over the member.
const pairs = new Map([["k", 1]]);
Object.defineProperty(pairs, "entries", {
  get() {
    return function () {
      return Iterator.from([["own", 2]]);
    };
  },
  configurable: true,
});
for (const [key, value] of pairs.entries()) console.log("own for-of", key, value);
console.log("own spread", [...pairs.entries()].join("|"));
const ingested = new Map(pairs.entries());
console.log("own ingested", ingested.size, ingested.get("own"));

// new Set over a shadowed map member.
const seeded = new Map([["s", 1]]);
Object.defineProperty(seeded, "values", {
  get() {
    return function () {
      return Iterator.from([7, 8]);
    };
  },
  configurable: true,
});
console.log("own seed", [...new Set(seeded.values())].join(","));

// A typed iterator slot over the shadowed member: the member runs when the
// call does, once, and its values flow through the slot.
let slotReads = 0;
const slotMap = new Map([["a", 1]]);
Object.defineProperty(slotMap, "values", {
  get() {
    slotReads++;
    return function () {
      return Iterator.from([42]);
    };
  },
  configurable: true,
});
/** @param {Map<string, number>} rows @returns {IterableIterator<number>} */
function slotValues(rows) {
  return rows.values();
}
const slot = slotValues(slotMap);
console.log("slot reads after call", slotReads);
console.log("slot value", slot.next().value, "reads", slotReads);

// A typed iterator slot over an unshadowed projection opens the builtin
// cursor: it yields the native entries and never reads the own values member.
let cursorReads = 0;
const cursorMap = new Map([["c", 3]]);
Object.defineProperty(cursorMap, "values", {
  get() {
    cursorReads++;
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
/** @param {Map<string, number>} rows @returns {IterableIterator<[string, number]>} */
function slotPairs(rows) {
  return rows.entries();
}
console.log("slot pairs", JSON.stringify([...slotPairs(cursorMap)]), "cursor reads", cursorReads);

// set.values() and its consumers.
const s = new Set([1, 2]);
Object.defineProperty(s, "values", {
  get() {
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
console.log("own set first", s.values().next().value);
const spreadSet = new Set(["x"]);
Object.defineProperty(spreadSet, "values", {
  get() {
    return function () {
      return Iterator.from(["own-set"]);
    };
  },
  configurable: true,
});
for (const value of spreadSet.values()) console.log("own set for-of", value);
console.log("own set spread", [...spreadSet.values()].join(","));
console.log("own set new", [...new Set(spreadSet.values())].join(","));
console.log("own set from", Array.from(spreadSet.values()).join(","));

// The default iterator of a collection is its prototype method, so a shadowed
// values member never answers Iterator.from, for-of directly, or a spread.
const fromMap = new Map([["f", 5]]);
Object.defineProperty(fromMap, "values", {
  get() {
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
console.log("default entries", JSON.stringify([...Iterator.from(fromMap)]));
console.log("direct spread", JSON.stringify([...fromMap]));
const fromSet = new Set([4]);
Object.defineProperty(fromSet, "values", {
  get() {
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
console.log("default set", [...Iterator.from(fromSet)].join(","), [...fromSet].join(","));

// A stored stage over Iterator.from(set) walks the default iterator too: the
// helper object built from it reads Symbol.iterator and never the own values
// member.
let fromStageReads = 0;
const fromStageSet = new Set([4]);
Object.defineProperty(fromStageSet, "values", {
  get() {
    fromStageReads++;
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
const fromStage = Iterator.from(fromStageSet).map((v) => v + 1);
console.log("stored stage", fromStage.next().value, fromStageReads);

// An Iterable slot over a shadowed collection consumes the collection's
// default iterator: consumption reads Symbol.iterator, never the own values
// member, so the member the program added does not run and the slot yields
// the native entries.
let iterableSetReads = 0;
const iterableSet = new Set([1, 2]);
Object.defineProperty(iterableSet, "values", {
  get() {
    iterableSetReads++;
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
/** @param {Iterable<number>} source */
function consumeIterable(source) {
  const seen = [];
  for (const value of source) seen.push(value);
  return seen.join(",");
}
/** @param {Iterable<number>} source */
function spreadIterable(source) {
  return [...source].join(",");
}
console.log("iterable set", consumeIterable(iterableSet), iterableSetReads);
console.log("iterable spread", spreadIterable(iterableSet), iterableSetReads);

let iterableMapReads = 0;
const iterableMap = new Map([["a", 1], ["b", 2]]);
Object.defineProperty(iterableMap, "values", {
  get() {
    iterableMapReads++;
    return function () {
      return Iterator.from([99]);
    };
  },
  configurable: true,
});
/** @param {Iterable<[string, number]>} source */
function consumePairs(source) {
  const seen = [];
  for (const [key, value] of source) seen.push(`${key}=${value}`);
  return seen.join(",");
}
console.log("iterable map", consumePairs(iterableMap), iterableMapReads);
