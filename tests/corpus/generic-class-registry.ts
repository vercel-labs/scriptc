const registry = new Map<string, Key<unknown>>();
class Key<T> {
  readonly name: string;
  readonly value: T;
  readonly codec?: { read(): T };
  constructor(name: string, value: T, codec?: { read(): T }) {
    this.name = name;
    this.value = value;
    this.codec = codec;
    registry.set(name, this as Key<unknown>);
  }
}

const count = new Key("items", 42);
const label = new Key<string>("label", "box", { read: () => "item" });
console.log(registry.get("items") === count, registry.get("label") === label);
console.log(count.value + 1, label.value.toUpperCase(), label.codec!.read().toUpperCase());
for (const [name, key] of registry) {
  console.log(name, key instanceof Key, key.name, key.value, key.codec?.read());
}

// The first mismatched argument can hide the second until the next pass.
class Left<T> {
  readonly value: T;
  constructor(value: T) { this.value = value; }
}
class Right<T> {
  readonly value: T;
  constructor(value: T) { this.value = value; }
}
class Base {
  readonly label: string;
  constructor(label: string) { this.label = label; }
}
class Child extends Base {
  constructor() { super("child"); }
}
function read(left: Left<unknown>, right: Right<unknown>, ctor: typeof Base) {
  console.log(left.value, right.value, new ctor("base").label);
}
read(new Left(1), new Right("b"), Child);
