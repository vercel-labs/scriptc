// A constructor that answers an object it did not allocate keeps that
// object's class: a call through the constructing class's static type reaches
// the answer's own override, wherever in the hierarchy it is declared.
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
class Admin extends Base {
  check(): string {
    return `admin:${this.tag}`;
  }
}

const wrapped = new Wrapper(new Admin("a"));
console.log(wrapped.check(), wrapped.tag, wrapped instanceof Admin, wrapped instanceof Wrapper);

// The same construction over a plain instance answers the base's own method.
const plain = new Wrapper(new Base("b"));
console.log(plain.check(), plain.tag, plain instanceof Admin, plain instanceof Wrapper);
