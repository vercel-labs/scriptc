// A Proxy over a checked record target: the traps observe the typed target
// and their mutations commit back to it, so the target and the proxy agree
// after a write.
function makeTarget(): { a: number; b: number } {
  return { a: 1, b: 2 };
}
const target = makeTarget();
const proxy = new Proxy(target, {
  get(t, p, r) {
    return Reflect.get(t, p, r);
  },
  set(t, p, v, r) {
    return Reflect.set(t, p, v, r);
  },
  has(t, p) {
    return Reflect.has(t, p);
  },
});
proxy.a = 2;
console.log(proxy.a, target.a);
console.log("a" in proxy, "z" in proxy);

// A trap that answers a value itself still consults the typed target.
const doubled = new Proxy(target, {
  get(t, p, r) {
    const value = Reflect.get(t, p, r);
    return typeof value === "number" ? value * 2 : value;
  },
});
target.b = 21;
console.log(doubled.b, doubled.a);
