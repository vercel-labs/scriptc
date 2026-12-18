// The reflection surface of Function.prototype after the runtime interns its
// call/apply/bind/toString values: own names, own keys and a for-in walk are
// Node's, with no internal storage visible.
// Reading the well-known symbol first links the symbol unit; Node's
// Function.prototype always owns it.
console.log(typeof Symbol.hasInstance);
const call = Function.prototype.call;
const apply = Function.prototype.apply;
const bind = Function.prototype.bind;
const toString = Function.prototype.toString;

const ownNames = (value) => Object.getOwnPropertyNames(value).join(",");
const ownKeys = (value) =>
  Reflect.ownKeys(value)
    .map((key) => (typeof key === "symbol" ? String(key) : key))
    .join(",");
const forIn = (value) => {
  const keys = [];
  for (const key in value) keys.push(key);
  return keys.join(",");
};

console.log(typeof call, typeof apply, typeof bind, typeof toString);
console.log(ownNames(Function.prototype));
console.log(ownKeys(Function.prototype));
console.log(JSON.stringify(forIn(Function.prototype)));

function add(a, b) {
  return a + b;
}
console.log(ownNames(add));
console.log(ownKeys(add));
console.log(JSON.stringify(forIn(add)));
