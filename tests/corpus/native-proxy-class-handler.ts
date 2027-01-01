// A class instance as the Proxy handler: its methods receive the instance as
// `this`, so handler state is visible to the program. GetMethod reads the
// handler on every operation, so a trap replaced or deleted after
// construction takes effect immediately.
class Handler {
  seen: string[] = [];
  calls = 0;
  get(target: any, key: any): any {
    this.calls += 1;
    this.seen.push(String(key));
    return Reflect.get(target, key);
  }
  set(target: any, key: any, value: any): any {
    return Reflect.set(target, key, value);
  }
}

const target: any = { a: 1, b: 2 };
const handler = new Handler();
const proxy = new Proxy(target, handler);
console.log(proxy.a, handler.calls, handler.seen.join(","));
proxy.a = 7;
console.log(proxy.a, target.a);
console.log(handler.calls, handler.seen.join(","));

// A trap replaced after construction answers the next operation.
(handler as any).get = function (target: any, key: any): any {
  return "late:" + String(key);
};
console.log(proxy.a);
// A trap cleared after construction forwards to the target again.
(handler as any).get = undefined;
console.log(proxy.b);

// A Proxy used as another Proxy's handler: its get trap answers the trap.
const trapTable: any = new Proxy(
  { get() { return 7; } },
  {},
);
const throughProxy = new Proxy({ a: 1 }, trapTable);
console.log(throughProxy.a);
