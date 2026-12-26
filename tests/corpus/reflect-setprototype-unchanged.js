// Reflect.setPrototypeOf answers true for an unchanged prototype even when
// the target is non-extensible, and false for a different prototype. A Proxy
// target still runs its setPrototypeOf trap even for the same prototype.
const frozen = Object.preventExtensions({});
console.log(Reflect.setPrototypeOf(frozen, Object.getPrototypeOf(frozen)));
console.log(Reflect.setPrototypeOf(frozen, { p: 2 }));
console.log(Object.getPrototypeOf(frozen) === Object.prototype);

const target = {};
const proxy = new Proxy(target, {
  setPrototypeOf(t, proto) {
    console.log("trap", proto === Object.prototype);
    return Reflect.setPrototypeOf(t, proto);
  },
});
console.log(Reflect.setPrototypeOf(proxy, Object.getPrototypeOf(proxy)));
