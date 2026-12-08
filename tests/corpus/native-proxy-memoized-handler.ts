// A proxy handler memoized behind the `??=` idiom: the construction sits in
// the handler expression itself, so the value's class is known even though
// the field it is stored in is dynamically typed.
class Rewriting {
  prefix = "trap:";
  get(target: any, key: string): any {
    return this.prefix + String(target[key]);
  }
}

class Factory {
  memo: any = null;
  proxify(target: any): any {
    return new Proxy(target, (this.memo ??= new Rewriting()));
  }
}

const factory = new Factory();
const first: any = factory.proxify({ v: "one" });
console.log(first.v);
// The memoized handler is shared with the second proxy.
const second: any = factory.proxify({ v: "two" });
console.log(second.v);

// A union-typed handler variable narrows to one class.
let unioned: Rewriting | null = null;
unioned ??= new Rewriting();
const third: any = new Proxy({ v: "three" }, unioned);
console.log(third.v);
