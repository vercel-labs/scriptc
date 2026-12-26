// A static Symbol.hasInstance hook inherited by a subclass runs with the
// tested constructor as `this`, so a receiver-dependent hook answers the
// subclass's own statics.
class Base {
  static tag = "base";
  static [Symbol.hasInstance](v: any) {
    return v?.tag === this.tag;
  }
}
class Sub extends Base {
  static tag = "sub";
}
const ctor: any = Sub;
console.log({ tag: "sub" } instanceof ctor, { tag: "base" } instanceof ctor);
