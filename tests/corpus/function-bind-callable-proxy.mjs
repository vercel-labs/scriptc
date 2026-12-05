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

// BoundFunctionCreate reads length before name, so a get trap whose name
// read changes what length answers sees Node's order and Node's bound
// length.
const reads = [];
let touched = false;
const ordered = new Proxy(function ordered(a, b) {
  return a + b;
}, {
  get(t, key, receiver) {
    reads.push(String(key));
    if (key === "name") {
      touched = true;
      return "renamed";
    }
    if (key === "length") return touched ? 9 : 2;
    return Reflect.get(t, key, receiver);
  },
});
const b3 = Function.prototype.bind.call(ordered, null);
console.log(reads.join(","), b3.name, b3.length);
