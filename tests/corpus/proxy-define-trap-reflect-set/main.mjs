// A defineProperty trap that runs a failing Reflect.set must not change the
// outer assignment's refusal wording: Reflect.set answers false, the falsish
// defineProperty trap is the reason the outer strict assignment throws.
const innerTarget = { open: 1 };
const innerProxy = new Proxy(innerTarget, {
  getOwnPropertyDescriptor(target, key) {
    if (key === "open") {
      return { value: 1, writable: false, enumerable: true, configurable: true };
    }
    return Reflect.getOwnPropertyDescriptor(target, key);
  },
});
const seen = [];
const outer = new Proxy(
  {},
  {
    defineProperty(target, key) {
      seen.push(`define ${String(key)}`);
      seen.push(`reflect ${String(Reflect.set(innerTarget, key, 2, innerProxy))}`);
      return false;
    },
  },
);
try {
  outer.open = 5;
  console.log("wrote");
} catch (error) {
  console.log("threw", error.name, JSON.stringify(error.message));
}
console.log(seen.join(","));
