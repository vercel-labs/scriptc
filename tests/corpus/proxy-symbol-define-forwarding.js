// A forwarding defineProperty trap may keep configurable:false on a
// symbol-keyed target property that is already non-configurable; only
// making it configurable violates the invariant.
const target = {};
const sym = Symbol("x");
Object.defineProperty(target, sym, {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: false,
});
const proxy = new Proxy(target, {
  defineProperty(t, k, d) {
    return Reflect.defineProperty(t, k, d);
  },
});
console.log(Reflect.defineProperty(proxy, sym, { value: 1, configurable: false }));
try {
  Object.defineProperty(proxy, sym, { configurable: true });
  console.log("made configurable");
} catch (error) {
  console.log("configurable", error instanceof TypeError);
}
