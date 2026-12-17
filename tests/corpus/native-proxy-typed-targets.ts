// Class-instance and array targets keep their native identity: reads forward
// through the materialized target and trap mutations commit back to it.
// Array.isArray follows the target chain, while `instanceof Array` walks the
// prototype chain and runs a getPrototypeOf trap.
class Counter {
  count = 1;
  inc(): number {
    return ++this.count;
  }
}

const counter = new Counter();
const proxied = new Proxy(counter, {
  set(t: any, p: any, v: any, r: any) {
    return Reflect.set(t, p, v, r);
  },
});
proxied.count = 10;
console.log(counter.count, proxied.count);
console.log(counter.inc(), counter.count);

const list = [1, 2, 3];
const arrayProxy = new Proxy(list, {
  get(t: any, p: any) {
    return Reflect.get(t, p);
  },
  set(t: any, p: any, v: any) {
    return Reflect.set(t, p, v);
  },
  has(t: any, p: any) {
    return Reflect.has(t, p);
  },
});
arrayProxy[1] = 20;
console.log(arrayProxy[0], arrayProxy.length, arrayProxy[1], list[1]);
console.log(Array.isArray(arrayProxy), Object.prototype.toString.call(arrayProxy));
console.log("length" in arrayProxy, 1 in arrayProxy, 9 in arrayProxy);

// Array.isArray follows the target chain without running a getPrototypeOf
// trap.
const detached: any = new Proxy(list as any, {
  getPrototypeOf() {
    return null;
  },
});
console.log(Array.isArray(detached));

// A frozen record target forwards reads; a Proxy over a Proxy forwards to
// the inner proxy's traps.
const frozen = Object.freeze({ x: 1 });
const frozenProxy = new Proxy(frozen, {
  get(t: any, p: any) {
    return Reflect.get(t, p);
  },
});
console.log(frozenProxy.x);
const inner = new Proxy({ v: 1 } as any, {
  get(t: any, p: any) {
    return t[p];
  },
});
const outer = new Proxy(inner, {
  get(t: any, p: any) {
    return Reflect.get(t, p);
  },
});
console.log(outer.v);
