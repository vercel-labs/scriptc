// Function.prototype.bind takes a callable Proxy as its target: name and
// length come from the proxy's property reads (its get trap included), and
// the bound call runs the proxy's apply trap.
const target = function target(a, b) {
  return this.base + a + b;
};
let applies = 0;
const proxy = new Proxy(target, {
  apply(t, thisArg, args) {
    applies++;
    return Reflect.apply(t, thisArg, args);
  },
});
const bound = Function.prototype.bind.call(proxy, { base: 10 }, 1);
console.log(bound.name, bound.length, bound(2), applies);

const forged = new Proxy(function nope() {}, {
  get(t, key) {
    if (key === "name") return "renamed";
    if (key === "length") return 7;
    return t[key];
  },
});
const b2 = Function.prototype.bind.call(forged, null, 1, 2, 3);
console.log(b2.name, b2.length);
