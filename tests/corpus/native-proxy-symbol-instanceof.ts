// Symbol-key membership on a Proxy and checked-dynamic `instanceof Array`.
const symbol = Symbol("tag");
const target: any = {};
target[symbol] = 1;
const proxy: any = new Proxy(target, {
  has(t: any, p: any) {
    return Reflect.has(t, p);
  },
});
console.log(symbol in proxy, Symbol("other") in proxy);

const list = [1, 2, 3];
const arrayProxy: any = new Proxy(list, {});
console.log(arrayProxy instanceof Array);

const detached: any = new Proxy(list as any, {
  getPrototypeOf() {
    return null;
  },
});
console.log(detached instanceof Array, Array.isArray(detached));

const other: any = { length: 0 };
const fake: any = new Proxy(other, {});
console.log(fake instanceof Array);
