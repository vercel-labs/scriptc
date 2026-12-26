// A constructor that answers another class's instance keeps that object's
// class. The sibling it answers may be a class declared inside a factory,
// whose shape collects only when the factory body lowers — possibly after a
// call through the wrapper's type lowers. That call still reaches the local
// subclass's override, so a check there runs.
class Base {
  tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  check(): string {
    return `base:${this.tag}`;
  }
}
class Wrapper extends Base {
  constructor(inner: Base) {
    super(inner.tag);
    return inner;
  }
}
// Lowered before makeAdmin below: the local class is not collected yet.
function describe(value: Wrapper): string {
  return value.check();
}
function makeAdmin(tag: string): Base {
  class Admin extends Base {
    check(): string {
      return `admin:${this.tag}`;
    }
  }
  return new Admin(tag);
}
const plain = new Wrapper(new Base("b"));
console.log(describe(plain), plain instanceof Base, plain instanceof Wrapper);
const wrapped = new Wrapper(makeAdmin("a"));
console.log(describe(wrapped), wrapped.check(), wrapped.tag);
console.log(wrapped instanceof Base, wrapped instanceof Wrapper);
// The same construction through the base's type answers the same override.
function describeBase(value: Base): string {
  return value.check();
}
console.log(describeBase(wrapped), describeBase(plain));
