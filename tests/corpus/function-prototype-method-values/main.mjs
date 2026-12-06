// Function.prototype's call, apply, bind and toString as first-class values.
// The read used to fall through the checked-dynamic member dispatch and
// answer undefined, so a library that keeps `Function.prototype.toString`
// and calls it through `.call` crashed. The methods are interned runtime
// functions that accept any callable receiver; toString prints Node's exact
// text, the declaration's source for a program function.
const call = Function.prototype.call;
const apply = Function.prototype.apply;
const bind = Function.prototype.bind;
const functionToString = Function.prototype.toString;

console.log(typeof call, call.name, call.length, call === Function.prototype.call);
console.log(typeof apply, apply.name, apply.length, apply === Function.prototype.apply);
console.log(typeof bind, bind.name, bind.length);
console.log(typeof functionToString, functionToString.name, functionToString.length);

function add(a, b) { return a + b; }
console.log(call.call(add, undefined, 2, 3));
console.log(apply.call(add, null, [4, 5]));
console.log(bind.call(add, undefined, 6)(4));

function documented(a) { return a + 1; }
const arrow = (x) => x * 2;
const expression = function inner(y) { return y; };
console.log(functionToString.call(documented));
console.log(functionToString.call(arrow));
console.log(functionToString.call(expression));
console.log(functionToString.call(Array.prototype.map));
console.log(functionToString.call(Math.max));
console.log(functionToString.call(Object.prototype.hasOwnProperty));
console.log(functionToString.call(String.prototype.trim));
console.log(functionToString.call(JSON.parse));
console.log(functionToString.call(Array.isArray));
console.log(functionToString.call(Function.prototype));

try { functionToString.call({}); } catch (e) { console.log(e.name + ": " + e.message); }

const hasOwn = Object.prototype.hasOwnProperty;
const trim = String.prototype.trim;
const toHex = Number.prototype.toString;
const doubled = Array.prototype.map;
const stamp = Date.prototype.toISOString;
console.log(hasOwn.call({ a: 1 }, "a"));
console.log(trim.call("  x  "));
console.log(toHex.call(255, 16));
console.log(doubled.call([1, 2], (x) => x + 1).join(","));
console.log(stamp.call(new Date(0)));
