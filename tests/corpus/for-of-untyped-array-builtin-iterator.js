"use strict";
// for...of over untyped arrays steps them by index only while their
// Symbol.iterator is still the builtin values(): the length is read live at
// every step, holes read through the prototype, and an iterator method the
// program installs (own, through a replaced prototype, or on
// Array.prototype itself, as a value or a getter) is read once and called,
// with return() on an early exit, as in Node.

/** @param {any} list */
function collect(list) {
  const out = [];
  for (const item of list) out.push(item);
  return out;
}

/** @param {any} list */
function show(label, list) {
  try {
    console.log(label, JSON.stringify(collect(list)));
  } catch (error) {
    console.log(label, "threw", error.constructor.name, error.message);
  }
}

// Mutation during the loop: the index advances over the live array.
/** @param {any} list */
function shiftWhileIterating(list) {
  const seen = [];
  for (const item of list) {
    seen.push(item);
    list.shift();
  }
  return seen;
}
console.log(JSON.stringify(shiftWhileIterating(JSON.parse("[1, 2, 3, 4, 5, 6]"))));

/** @param {any} list */
function spliceWhileIterating(list) {
  const seen = [];
  for (const item of list) {
    seen.push(item);
    if (item === 2 && seen.length === 2) list.splice(0, 0, "front");
    if (item === 3) list.splice(4, 1);
  }
  return seen;
}
console.log(JSON.stringify(spliceWhileIterating(JSON.parse("[1, 2, 3, 4, 5]"))));

/** @param {any} list */
function refillAfterEmptying(list) {
  const seen = [];
  for (const item of list) {
    seen.push(item);
    if (item === "a") {
      list.length = 0;
      list.push("x", "y", "z");
    }
  }
  return seen;
}
console.log(JSON.stringify(refillAfterEmptying(JSON.parse('["a", "b", "c"]'))));

/** @param {any} list */
function sparseWrite(list) {
  const seen = [];
  for (const item of list) {
    seen.push(String(item));
    if (seen.length === 1) list[4] = "far";
  }
  return seen;
}
console.log(sparseWrite(JSON.parse("[0, 1]")).join(","));

// Nested loops over one array keep their own positions.
/** @param {any} list */
function nestedGrowth(list) {
  const pairs = [];
  for (const a of list) {
    for (const b of list) {
      pairs.push(`${a}${b}`);
      if (a === "p" && b === "q" && list.length < 3) list.push("r");
    }
  }
  return pairs.join(" ");
}
console.log(nestedGrowth(JSON.parse('["p", "q"]')));

// Holes, before and after the last element, read as undefined.
/** @type {any} */
const holes = JSON.parse("[1]");
holes[3] = 4;
holes.length = 6;
console.log(collect(holes).map((value) => String(value)).join(","));

// An unrelated own symbol property leaves the builtin iterator in place.
/** @type {any} */
const tagged = JSON.parse("[7, 8]");
tagged[Symbol.for("tag")] = "kept";
show("tagged", tagged);

// A replaced prototype supplies the iterator method.
/** @type {any} */
const reparented = JSON.parse("[1, 2]");
Object.setPrototypeOf(reparented, {
  [Symbol.iterator]: function* () {
    yield "from prototype";
  },
});
show("reparented", reparented);

// Array.prototype[Symbol.iterator] replaced with a function that counts its
// calls and closes on an early exit, then restored.
const builtinValues = Array.prototype[Symbol.iterator];
let opened = 0;
Array.prototype[Symbol.iterator] = function () {
  opened++;
  const inner = builtinValues.call(this);
  return {
    next: () => inner.next(),
    return() {
      console.log("return called");
      return {};
    },
  };
};
show("replaced", JSON.parse("[1, 2, 3]"));
/** @param {any} list */
function firstOver(list, limit) {
  for (const item of list) if (item > limit) return item;
  return null;
}
console.log("first", firstOver(JSON.parse("[1, 5, 9]"), 2), "opened", opened);
Array.prototype[Symbol.iterator] = builtinValues;
show("restored", JSON.parse("[4, 5]"));
console.log("opened", opened);

// A getter for Array.prototype[Symbol.iterator] runs once per loop.
let reads = 0;
Object.defineProperty(Array.prototype, Symbol.iterator, {
  configurable: true,
  get() {
    reads++;
    return builtinValues;
  },
});
show("getter", JSON.parse('["g", "h"]'));
console.log("reads", reads);
Object.defineProperty(Array.prototype, Symbol.iterator, {
  configurable: true,
  writable: true,
  value: builtinValues,
});

// Deleting the method makes arrays not iterable.
delete Array.prototype[Symbol.iterator];
show("deleted", JSON.parse("[1]"));
Array.prototype[Symbol.iterator] = builtinValues;
show("reinstalled", JSON.parse("[1, 2]"));

// An own iterator method installed during the loop is not consulted until
// the next loop opens.
/** @type {any} */
const late = JSON.parse('["m", "n"]');
const seenLate = [];
for (const item of late) {
  seenLate.push(item);
  late[Symbol.iterator] = function* () {
    yield "own";
  };
}
console.log(JSON.stringify(seenLate));
show("late", late);

// Exceptions and early exits from the body leave the array as it is.
/** @param {any} list */
function throwing(list) {
  try {
    for (const item of list) if (item === 2) throw new Error(`stop at ${item}`);
  } catch (error) {
    return error.message;
  }
  return "finished";
}
console.log(throwing(JSON.parse("[1, 2, 3]")), throwing(JSON.parse("[1]")));
