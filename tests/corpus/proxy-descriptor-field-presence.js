// ToPropertyDescriptor tracks field presence, not only its value:
// `get: undefined` is an accessor field, so mixing it with `value` is
// invalid, while an accessor descriptor with an undefined getter is valid.
const target = {};
const mixed = new Proxy(target, {
  getOwnPropertyDescriptor() {
    return { get: undefined, value: 1 };
  },
});
try {
  Object.getOwnPropertyDescriptor(mixed, "x");
  console.log("mixed allowed");
} catch (error) {
  console.log("mixed", error instanceof TypeError);
}
const accessor = new Proxy(target, {
  getOwnPropertyDescriptor() {
    return { get: undefined, enumerable: true, configurable: true };
  },
});
const descriptor = Object.getOwnPropertyDescriptor(accessor, "x");
console.log(
  "accessor",
  descriptor !== undefined && "get" in descriptor,
  descriptor !== undefined && descriptor.get === undefined,
  descriptor !== undefined && descriptor.enumerable,
  descriptor !== undefined && descriptor.configurable,
);
