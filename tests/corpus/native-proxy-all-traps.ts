// Every internal trap runs through the handler, read on each operation.
const log: string[] = [];
const target: any = { a: 1, b: 2 };
const handler: any = {
  getPrototypeOf(t: any) {
    log.push("getPrototypeOf");
    return Reflect.getPrototypeOf(t);
  },
  setPrototypeOf(t: any, p: any) {
    log.push("setPrototypeOf");
    return Reflect.setPrototypeOf(t, p);
  },
  isExtensible(t: any) {
    log.push("isExtensible");
    return Reflect.isExtensible(t);
  },
  preventExtensions(t: any) {
    log.push("preventExtensions");
    Reflect.preventExtensions(t);
    return true;
  },
  getOwnPropertyDescriptor(t: any, p: any) {
    log.push("gopd:" + String(p));
    return Reflect.getOwnPropertyDescriptor(t, p);
  },
  defineProperty(t: any, p: any, d: any) {
    log.push("define:" + String(p));
    return Reflect.defineProperty(t, p, d);
  },
  has(t: any, p: any) {
    log.push("has:" + String(p));
    return Reflect.has(t, p);
  },
  get(t: any, p: any, r: any) {
    log.push("get:" + String(p));
    return Reflect.get(t, p, r);
  },
  set(t: any, p: any, v: any, r: any) {
    log.push("set:" + String(p));
    return Reflect.set(t, p, v, r);
  },
  deleteProperty(t: any, p: any) {
    log.push("delete:" + String(p));
    return Reflect.deleteProperty(t, p);
  },
  ownKeys(t: any) {
    log.push("ownKeys");
    return Reflect.ownKeys(t);
  },
};
const proxy: any = new Proxy(target, handler);
console.log(proxy.a);
proxy.b = 3;
console.log("b" in proxy, Object.getOwnPropertyDescriptor(proxy, "a")!.value);
console.log(Object.keys(proxy).join(","));
Object.defineProperty(proxy, "c", { value: 4, writable: true, enumerable: true, configurable: true });
console.log(proxy.c, Reflect.deleteProperty(proxy, "c"));
const replacementPrototype = {};
console.log(Reflect.setPrototypeOf(proxy, replacementPrototype));
console.log(Object.getPrototypeOf(proxy) === replacementPrototype);
console.log(Object.isExtensible(proxy));
Object.preventExtensions(proxy);
console.log(Object.isExtensible(proxy));
console.log(log.join("|"));

// apply and construct.
const applyLog: string[] = [];
function sum(this: any, a: number, b: number): number {
  return a + b;
}
const callable: any = new Proxy(sum as any, {
  apply(t: any, thisArg: any, args: any) {
    applyLog.push("apply");
    return Reflect.apply(t, thisArg, args);
  },
});
console.log(callable(1, 2), applyLog.join(","));

function Box(this: any, v: number): void {
  this.v = v;
}
const constructible: any = new Proxy(Box as any, {
  construct(t: any, args: any, newTarget: any) {
    return { wrapped: args[0], same: newTarget === constructible };
  },
});
const made = new constructible(9);
console.log(made.wrapped, made.same);

// Symbol keys: ownKeys returns symbols, and get and has accept them.
const symbol = Symbol("tag");
const symbolTarget: any = {};
symbolTarget[symbol] = 5;
const symbolProxy: any = new Proxy(symbolTarget, {
  ownKeys(t: any) {
    return Reflect.ownKeys(t);
  },
  getOwnPropertyDescriptor(t: any, p: any) {
    return Reflect.getOwnPropertyDescriptor(t, p);
  },
  get(t: any, p: any, r: any) {
    return Reflect.get(t, p, r);
  },
  has(t: any, p: any) {
    return Reflect.has(t, p);
  },
});
console.log(symbolProxy[symbol], Reflect.ownKeys(symbolProxy).includes(symbol));

// A falsish deleteProperty answers false through Reflect.
const refusingDelete: any = new Proxy({ a: 1 }, { deleteProperty() { return false; } });
console.log(Reflect.deleteProperty(refusingDelete, "a"));
