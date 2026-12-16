// ToPropertyDescriptor then CompletePropertyDescriptor: a trap result missing
// fields gets its defaults (value undefined, writable/enumerable/configurable
// false) before the target invariants are checked, and a trap may not report
// non-configurability for a target property that is missing or configurable.
function probe(label, target, answer, key = "a") {
  const proxy = new Proxy(target, {
    getOwnPropertyDescriptor() {
      return answer();
    },
  });
  try {
    const descriptor = Object.getOwnPropertyDescriptor(proxy, key);
    console.log(label, "allowed", descriptor !== undefined);
  } catch (error) {
    console.log(label, error instanceof TypeError);
  }
}
const configurable = {};
Object.defineProperty(configurable, "a", {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: true,
});
probe("reported-non-configurable", configurable, () => ({ configurable: false }));
const accessorTarget = {};
Object.defineProperty(accessorTarget, "a", { get: () => 1, configurable: false });
probe("empty-for-accessor", accessorTarget, () => ({}));
const fixedValueTarget = {};
Object.defineProperty(fixedValueTarget, "a", {
  value: 1,
  writable: false,
  enumerable: false,
  configurable: false,
});
probe("empty-for-fixed-value", fixedValueTarget, () => ({}));
probe("same-value-only", fixedValueTarget, () => ({ value: 1 }));
const enumerableTarget = {};
Object.defineProperty(enumerableTarget, "a", {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: false,
});
probe("empty-for-enumerable", enumerableTarget, () => ({}));
probe("value-only-for-enumerable", enumerableTarget, () => ({ value: 1 }));
probe("writable-only-for-enumerable", enumerableTarget, () => ({ writable: true }));
const writableTarget = {};
Object.defineProperty(writableTarget, "a", {
  value: 1,
  writable: true,
  enumerable: false,
  configurable: false,
});
probe("writable-kept", writableTarget, () => ({ writable: true }));
probe("value-only-downgrades", writableTarget, () => ({ value: 1 }));
const extensible = {};
Object.defineProperty(extensible, "a", {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: true,
});
Object.preventExtensions(extensible);
probe("non-extensible-configurable", extensible, () => ({
  value: 1,
  writable: true,
  enumerable: true,
  configurable: true,
}));
const sym = Symbol("s");
const symbolTarget = {};
Object.defineProperty(symbolTarget, sym, {
  value: 1,
  writable: true,
  enumerable: true,
  configurable: true,
});
probe("symbol-reported-non-configurable", symbolTarget, () => ({ configurable: false }), sym);
const symbolAccessor = {};
Object.defineProperty(symbolAccessor, sym, { get: () => 1, configurable: false });
probe("symbol-empty-for-accessor", symbolAccessor, () => ({}), sym);
const symbolEnumerable = {};
Object.defineProperty(symbolEnumerable, sym, {
  value: 1,
  writable: false,
  enumerable: true,
  configurable: false,
});
probe("symbol-empty-for-enumerable", symbolEnumerable, () => ({}), sym);
probe("symbol-complete", symbolEnumerable, () => ({
  value: 1,
  writable: false,
  enumerable: true,
  configurable: false,
}), sym);
