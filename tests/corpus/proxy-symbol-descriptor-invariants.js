// Symbol-keyed getOwnPropertyDescriptor obeys the same target invariants as
// string keys: no invented non-configurable properties, no additions on a
// non-extensible target, no hiding an existing property of a non-extensible
// target, and no shape change of a non-configurable property.
const sym = Symbol("s");
function probe(label, target, answer) {
  const proxy = new Proxy(target, {
    getOwnPropertyDescriptor() {
      return answer();
    },
  });
  try {
    const descriptor = Object.getOwnPropertyDescriptor(proxy, sym);
    console.log(label, descriptor !== undefined ? "allowed" : "undefined");
  } catch (error) {
    console.log(label, error instanceof TypeError);
  }
}
probe("invented", {}, () => ({
  value: 1,
  writable: true,
  enumerable: true,
  configurable: false,
}));
const nonExtensible = Object.preventExtensions({});
probe("addition", nonExtensible, () => ({
  value: 1,
  writable: true,
  enumerable: true,
  configurable: true,
}));
const hiddenTarget = {};
hiddenTarget[sym] = 1;
Object.preventExtensions(hiddenTarget);
probe("hidden", hiddenTarget, () => undefined);
const configurableTarget = {};
Object.defineProperty(configurableTarget, sym, {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: true,
});
probe("existing", configurableTarget, () => ({
  value: 2,
  writable: true,
  enumerable: true,
  configurable: true,
}));
