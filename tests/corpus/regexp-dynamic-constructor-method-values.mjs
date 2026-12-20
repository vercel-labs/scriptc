// A RegExp born in the dynamic tier: built by calling the RegExp value, or by
// constructing a stored constructor. No regex literal, no static
// RegExp.prototype read and no typed lastIndex read appears here, so the unit
// holding the RegExp method values is selected by the constructor value
// alone; a method read through the untyped value answers the interned
// function either way.

function read(value, name) {
  return value[name];
}

function bindTest(e) {
  return e.test.bind(e);
}

const RegExpValue = RegExp;
const called = bindTest(RegExpValue("^word$"));
console.log("call", called("word"), called("no"));

function make(C, pattern) {
  return new C(pattern);
}

const constructed = bindTest(make(RegExp, "^word$"));
console.log("new", constructed("word"), constructed("no"));

const exec = read(RegExpValue("(\\d+)"), "exec");
const match = exec.call(RegExpValue("(\\d+)"), "n 42");
console.log("exec", match[0], match.index);

const toString = read(RegExpValue("x", "gi"), "toString");
console.log("toString", toString.call(RegExpValue("x", "gi")));

console.log("stable", read(RegExpValue("a"), "test") === read(make(RegExp, "a"), "test"));
