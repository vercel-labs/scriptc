// A static member called through a binding that holds the class itself
// (`var Base = class Base {…}`) is exact even when a subclass redeclares the
// member: the binding's value is the class object, so Node reads the member
// from that class and the call answers as it would spelled through the
// class's own name.
var Base = class Base {
  static isInstance(value: unknown): boolean {
    return value instanceof Base;
  }

  static label(): string {
    return "base";
  }
};

class Sub extends Base {
  static isInstance(value: unknown): boolean {
    return value instanceof Sub;
  }

  static label(): string {
    return "sub";
  }
}

const error = new Error("boom");
console.log(Base.isInstance(error), Sub.isInstance(error), Base.isInstance(new Sub()));
console.log(Base.label(), Sub.label());

// The same proof covers a static write and read through a binding that holds
// the class itself: Node writes the declaring class's own property.
var Writable = class Writable {
  static tag = "base";
};

class WritableSub extends Writable {
  static tag = "sub";
}

let reference: typeof Writable = Writable;
reference.tag = "written";
console.log(reference.tag, Writable.tag, WritableSub.tag);
