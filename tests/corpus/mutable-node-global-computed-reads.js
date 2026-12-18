'use strict';
// A Node global object that application code can add its own properties to
// answers a member the compiler's Node census does not list from the object
// itself. `crypto` and `crypto.subtle` are the real WebCrypto objects, so a
// property, a getter, or an `Object.assign` member installed on them is read
// back by every spelling Node answers — dot, bracket, a folded key, an
// alias, a destructuring pattern, `typeof` and `in` — and a name nobody
// installed still reads undefined. `Array`'s statics are the constructor
// object's own properties and take the same treatment. An object the program
// cannot install a member on keeps its census answer.

crypto.customProp = 41;
crypto["otherProp"] = 42;
Object.defineProperty(crypto, "getterProp", {
  configurable: true,
  get() {
    return 43;
  },
});
Object.assign(crypto, { assignedProp: 44 });

const cryptoAlias = crypto;
const { customProp } = crypto;

console.log("crypto dot", crypto.customProp);
console.log("crypto bracket", crypto["customProp"]);
console.log("crypto folded key", crypto[`customProp`]);
console.log("crypto globalThis dot", globalThis.crypto.customProp);
console.log("crypto globalThis bracket", globalThis.crypto["otherProp"]);
console.log("crypto alias", cryptoAlias.customProp, cryptoAlias["customProp"]);
console.log("crypto destructure", customProp);
console.log("crypto assigned", crypto.assignedProp, crypto["assignedProp"]);
console.log("crypto getter", crypto.getterProp, crypto["getterProp"]);
console.log("crypto typeof", typeof crypto.customProp, typeof crypto["getterProp"]);
console.log("crypto in", "customProp" in crypto);
console.log("crypto absent", crypto.neverInstalled, crypto["neverInstalled"]);

crypto.subtle.customProp = 51;
Object.defineProperty(crypto.subtle, "subtleGetter", {
  configurable: true,
  get() {
    return 52;
  },
});

const subtleAlias = crypto.subtle;
const { customProp: subtleDestructured } = crypto.subtle;

console.log("subtle dot", crypto.subtle.customProp);
console.log("subtle bracket", crypto.subtle["customProp"]);
console.log("subtle alias", subtleAlias.customProp, subtleAlias["customProp"]);
console.log("subtle destructure", subtleDestructured);
console.log("subtle getter", crypto.subtle.subtleGetter, crypto.subtle["subtleGetter"]);
console.log("subtle typeof", typeof crypto.subtle.customProp);
console.log("subtle absent", crypto.subtle.neverInstalled, crypto.subtle["neverInstalled"]);
console.log("subtle identity", crypto["subtle"] === crypto.subtle);

Array.customProp = 61;
const arrayKey = "customProp";

console.log("array dot", Array.customProp);
console.log("array bracket", Array["customProp"]);
console.log("array dynamic key", Array[arrayKey]);
console.log("array statics", typeof Array["isArray"], Array["isArray"] === Array.isArray);
console.log("array metadata", Array["name"], Array["length"], Array["prototype"] === Array.prototype);
console.log("array species", Array[Symbol.species] === Array);

// The objects the program cannot install a member on keep the census answer:
// a name the pinned Node does not list reads undefined.
console.log("fixed", process.customProp, console.customProp);
console.log("fixed performance", performance.customProp, typeof performance.customProp);
console.log("fixed symbol", Symbol["customProp"]);

// The global object itself is mutable: a name the declarations type and Node
// does not define that the program installs there is read back, and `typeof`
// follows the write. A name the program never writes stays the constant.
globalThis.localStorage = { installed: 71 };
console.log("globalThis read", globalThis.localStorage.installed);
console.log("globalThis typeof", typeof globalThis.localStorage);
if (typeof globalThis.localStorage === "undefined") console.log("globalThis branch", "absent");
else console.log("globalThis branch", globalThis.localStorage.installed);
console.log("globalThis unwritten", typeof globalThis.temporal);

// A key the compiler cannot fold reads the constructor object by the key's
// runtime value: a builtin member name answers the value the property
// spelling answers, and any other key reads the constructor object, where
// the program's own members live.
function readArrayMember(key) {
  return Array[key];
}
function readSymbolMember(key) {
  return Symbol[key];
}
const arraySymbolKey = Symbol.for("scriptc.mutable-node-global");
Array[arraySymbolKey] = 62;

console.log("array unfurled static", typeof readArrayMember("isArray"));
console.log("array unfurled metadata", readArrayMember("name"), readArrayMember("length"));
console.log("array unfurled static call", readArrayMember("isArray")([]));
console.log("array custom symbol", readArrayMember(arraySymbolKey));
console.log("array species key", readArrayMember(Symbol.species) === Array);
console.log("symbol unfurled well-known", readSymbolMember("iterator") === Symbol.iterator);

// A name that is another constructor's static is not a Symbol static: Node's
// `Symbol` does not define `of`, `fromAsync`, `isArray` or `from`, so a folded
// read of one answers the constructor value's own property — undefined until
// the program stores a value there — and a stored value is read back.
console.log(
  "symbol absent statics",
  Symbol["of"],
  Symbol["fromAsync"],
  Symbol["isArray"],
  Symbol["from"],
);
const SymbolStaticAlias = Symbol;
SymbolStaticAlias.of = 66;
SymbolStaticAlias.fromAsync = 67;
console.log("symbol stored statics", Symbol["of"], Symbol["fromAsync"]);

// A value that aliases a constructor is an ordinary dynamic function value:
// a fresh member stored through it is answered by reads through that value
// and by the constructor's computed read.
const SymbolAlias = Symbol;
SymbolAlias.customProp = 63;
const DateAlias = Date;
DateAlias.customProp = 64;
const ObjectAlias = Object;
ObjectAlias.customProp = 65;
console.log("symbol alias", SymbolAlias.customProp, Symbol["customProp"]);
console.log("date alias", DateAlias.customProp, DateAlias["customProp"]);
console.log("object alias", ObjectAlias.customProp, ObjectAlias["customProp"]);

// Destructuring reads the same runtime members the property spellings read:
// a global the program installs on the global object, a member the program
// stores on a constructor, and a member the constructor already has.
const { localStorage: installedGlobal } = globalThis;
const { customProp: arrayCustomProp } = Array;
const { name: arrayName } = Array;
console.log("destructured global", installedGlobal.installed);
console.log("destructured constructor", arrayCustomProp, arrayName);

// A CommonJS name that is not a property by default follows an explicit
// write on the global object for the dot read and `typeof` too.
globalThis.require = 71;
console.log("globalThis require", globalThis.require, typeof globalThis.require);
