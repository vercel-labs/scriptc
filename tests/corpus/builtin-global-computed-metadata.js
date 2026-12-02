console.log("array", Array["name"], Array["length"], Array.isArray(Array["prototype"]), Array["prototype"] === Array.prototype);
console.log("symbol", Symbol["name"], Symbol["length"]);
console.log("species", Array[Symbol.species] === Array, Symbol[Symbol.species] === undefined);
const k = Symbol.species;
console.log("dyn", Array[k] === Array, Symbol[k] === undefined);
const nk = "name";
console.log("dynamic string", Array[nk], Symbol[nk]);
const idx = 0;
console.log("index", Array[idx] === undefined);
