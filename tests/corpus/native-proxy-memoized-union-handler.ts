// Handlers stored behind `this.handler ??= new Handler()` or narrowed out of
// a union are boxed as the live instance, so their state mutations reach the
// object the program holds.
class Handler {
  calls = 0;
  get(target: any, key: any): any {
    this.calls += 1;
    return Reflect.get(target, key);
  }
}

class Factory {
  handler: Handler | null = null;
  wrap(target: any): any {
    this.handler ??= new Handler();
    return new Proxy(target, this.handler);
  }
}

const target: any = { a: 4, b: 5 };
const factory = new Factory();
const proxy = factory.wrap(target);
void proxy.a;
void proxy.b;
console.log(factory.handler!.calls, proxy.a);

// A class handler narrowed out of a union.
let maybe: Handler | null = new Handler();
if (maybe) {
  const unionProxy = new Proxy(target, maybe);
  void unionProxy.a;
  console.log(maybe.calls);
}

// A record handler narrowed out of a union keeps its identity too.
type RecordHandler = {
  calls: number;
  get(target: any, key: any): any;
};
let recordHandler: RecordHandler | null = {
  calls: 0,
  get(target: any, key: any): any {
    this.calls += 1;
    return target[key];
  },
};
if (recordHandler) {
  const recordProxy = new Proxy(target, recordHandler);
  void recordProxy.b;
  console.log(recordHandler.calls);
}
