// Prototype reflection through an untyped constructor value: an installer
// reaches a host class's prototype as `(instance as any).constructor.prototype`
// and lists what the class declares. The view carries the constructor, every
// declared method and every accessor, in declaration order, with Node's
// descriptor shape.
class Base {
  base(): string {
    return "b";
  }
}
class Same extends Base {
  x = 1;
  get value(): number {
    return this.x;
  }
  set value(v: number) {
    this.x = v;
  }
  method(): string {
    return "m" + this.x;
  }
  static make(): Same {
    return new Same();
  }
}

const s = new Same();
const proto: any = (s as any).constructor.prototype;
console.log(JSON.stringify(Object.getOwnPropertyNames(proto)));
console.log(JSON.stringify(Reflect.ownKeys(proto)));
for (const name of ["constructor", "value", "method"]) {
  const descriptor = Object.getOwnPropertyDescriptor(proto, name)!;
  console.log(
    name,
    typeof descriptor.value,
    typeof descriptor.get,
    typeof descriptor.set,
    descriptor.writable,
    descriptor.enumerable,
    descriptor.configurable,
  );
}
console.log("ctor", proto.constructor === Same, Object.hasOwn(proto, "base"), typeof proto.base);
console.log("call", proto.method.call(s), typeof proto.method);

// Every instance of the class shares the one view, whichever route reached it.
const made = Same.make();
console.log(
  JSON.stringify(Object.getOwnPropertyNames((made as any).constructor.prototype)),
  (made as any).constructor.prototype === proto,
);

// A checked-dynamic call reaches a slot the program replaced, and a deleted
// slot is gone from the prototype.
const loose: any = s;
const original = proto.method;
proto.method = () => "replaced";
console.log("replaced", loose.method(), proto.method === original);
delete proto.method;
console.log("deleted", Object.hasOwn(proto, "method"), typeof proto.method);

// Symbol-keyed members reflect under their symbols, not internal names.
class Tagged {
  [Symbol.iterator](): string {
    return "it";
  }
  get [Symbol.toStringTag](): string {
    return "Tagged";
  }
  plain(): number {
    return 1;
  }
}
const tagged = new Tagged();
const taggedProto: any = (tagged as any).constructor.prototype;
console.log(JSON.stringify(Object.getOwnPropertyNames(taggedProto)));
console.log(
  Reflect.ownKeys(taggedProto)
    .map((key) => (typeof key === "symbol" ? key.toString() : key))
    .join(","),
);
