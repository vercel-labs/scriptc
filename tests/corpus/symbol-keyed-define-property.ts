// Object.defineProperty with a symbol key on a plain object is an ordinary
// program's path, with no Node island anywhere: the symbol-keyed define
// lives in the unit every program links, so this pins that nothing it reads
// is defined only in the island units.
const key = Symbol.for("k");
const object: Record<symbol, number> = {};
Object.defineProperty(object, key, { value: 1 });
console.log("sym", object[key]);
