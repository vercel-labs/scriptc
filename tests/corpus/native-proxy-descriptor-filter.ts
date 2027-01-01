// Object.hasOwn, propertyIsEnumerable and object rest honor the descriptor
// trap's answer for string and symbol keys.
const hidden = Symbol("hidden");
const visible = Symbol("visible");
const target: any = { a: 1, b: 2 };
target[hidden] = 3;
target[visible] = 4;
const proxy: any = new Proxy(target, {
  ownKeys(t: any) {
    return Reflect.ownKeys(t);
  },
  getOwnPropertyDescriptor(t: any, k: any) {
    if (k === "b" || k === hidden) return undefined;
    return Reflect.getOwnPropertyDescriptor(t, k);
  },
});
console.log(Object.hasOwn(proxy, "b"), Object.hasOwn(proxy, hidden));
console.log(Object.hasOwn(proxy, "a"), Object.hasOwn(proxy, Symbol("other")));
console.log(
  Object.prototype.propertyIsEnumerable.call(proxy, "b"),
  Object.prototype.propertyIsEnumerable.call(proxy, "a"),
);
const { b: _b, ...rest } = proxy as any;
console.log(Object.keys(rest).join(","), Object.getOwnPropertySymbols(rest).length);
const spread = { ...proxy };
console.log(
  Object.keys(spread).join(","),
  Object.getOwnPropertySymbols(spread).length,
  spread[visible],
);
