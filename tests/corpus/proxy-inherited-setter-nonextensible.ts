// A no-set-trap Proxy assignment to an inherited setter on a non-extensible
// target runs the setter with the Proxy as `this`; no own property is
// created, so the non-extensible state does not refuse it.
const log: number[] = [];
const proto = {
  set s(value: number) {
    log.push(value);
  },
};
const target: any = { a: 1 };
Object.setPrototypeOf(target, proto);
Object.preventExtensions(target);
const proxy = new Proxy(target, {});
proxy.s = 7;
console.log(log.join(","), Object.keys(target).length, "s" in target);
