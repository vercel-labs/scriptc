// `map.values().next().value` reads the map's first value. A program that
// installs its own `values` on a map instance (a write or a definition)
// replaces that member, so the read must call the own function or getter
// instead of the map's native storage.

/** @type {Map<string, number>} */
const wrapped = new Map();
wrapped.set("a", 1);
wrapped.set("b", 2);
wrapped.values = () => ({ next: () => ({ value: "own wrapper", done: false }) });
console.log(wrapped.values().next().value);

/** @type {Map<string, number>} */
const defined = new Map();
defined.set("x", 1);
Object.defineProperty(defined, "values", {
  value: () => ({ next: () => ({ value: 7, done: false }) }),
});
console.log(defined.values().next().value);

/** @type {Map<string, number>} */
const throwing = new Map();
throwing.set("x", 1);
Object.defineProperty(throwing, "values", {
  get() {
    throw new Error("values getter");
  },
});
try {
  console.log(throwing.values().next().value);
} catch (error) {
  console.log("caught:", error.message);
}

// Deleting the own member restores the map's own first value.
/** @type {Map<string, number>} */
const restored = new Map();
restored.set("first", 10);
restored.set("second", 20);
restored.values = () => ({ next: () => ({ value: -1, done: false }) });
console.log(restored.values().next().value);
delete restored.values;
console.log(restored.values().next().value);

// An untouched map keeps its native first value and first key.
const plain = new Map();
plain.set("k", 9);
console.log(String(plain.values().next().value), String(plain.keys().next().value));
