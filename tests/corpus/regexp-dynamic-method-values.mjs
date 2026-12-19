// A RegExp method read through an untyped value is the interned
// RegExp.prototype function. `e.test` on a parameter the compiler only types
// at run time reaches the runtime's handle for the native RegExp, which
// answers the same function object every read of that method does; the bound
// function keeps the receiver, so lastIndex advances across calls. The
// program never spells `RegExp.prototype`, so the runtime unit holding those
// values is selected by the dynamic read alone.

function member(value, name) {
  return value[name];
}

function bindTest(e) {
  return e.test.bind(e);
}

const isWord = bindTest(/^word$/);
console.log("bound", isWord("word"), isWord("no"));

const first = member(/a/, "test");
const second = member(/b/, "test");
console.log("stable", first === second);
console.log("shape", typeof first, first.name, first.length);

const exec = member(/(\d+)/, "exec");
const match = exec.call(/(\d+)/, "n 42");
console.log("exec", match[0], match[1], match.index);

const toString = member(/x/gi, "toString");
console.log("toString", toString.call(/x/gi), toString.name, toString.length);

const global = /o/g;
const advance = member(global, "exec");
const one = advance.call(global, "foo b");
console.log("g1", one[0], one.index, global.lastIndex);
const two = advance.call(global, "foo b");
console.log("g2", two[0], two.index, global.lastIndex);
const three = advance.call(global, "foo b");
console.log("g3", three === null, global.lastIndex);

console.log("reflect", member(global, "test") === Reflect.get(global, "test"));

// A validator table keeps its patterns as untyped members, the shape the
// bundle in the issue uses: the pattern read and the method read both go
// through the dynamic tier.
const validators = { word: /^word$/, digits: /^\d+$/ };
function validate(kind, value) {
  return validators[kind].test(value);
}
console.log("table", validate("word", "word"), validate("word", "no"), validate("digits", "42"));

// A non-RegExp untyped value keeps its own member.
const custom = { test: (subject) => subject === "hit" };
console.log("custom", member(custom, "test")("hit"), member(custom, "test")("miss"));
