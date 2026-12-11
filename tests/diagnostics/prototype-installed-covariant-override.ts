// A covariant override of a prototype-installed interface member: the base
// method returns `unknown` (checked-dynamic ABI) while the derived method
// returns `number` (double ABI). Promoting the install would make a virtual
// call through the base type pass the wrong representation, so the build
// refuses the promotion instead.
class Base {
  tag = 1;
}

interface Base {
  value(): unknown;
}

Object.defineProperty(Base.prototype, "value", {
  value: function (this: Base): unknown {
    return this.tag;
  },
  configurable: true,
});

class Derived extends Base {
  value(): number {
    return 2;
  }
}

const base: Base = new Derived();
console.log(base.value());
