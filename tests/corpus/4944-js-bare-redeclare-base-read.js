// A bare field redeclaration in a subclass defines `undefined` at that
// class's field position over the shared slot. An inherited method that
// reads the base field must keep the stored undefined instead of converting
// it to the method's inferred type.
class Base {
  constructor() {
    this.value = 1;
  }
  read() {
    return this.value;
  }
  plusOne() {
    return this.value + 1;
  }
}
class Sub extends Base {
  value;
}
const s = new Sub();
console.log(s.read(), s.value, Object.hasOwn(s, "value"));
console.log(s.plusOne(), Number.isNaN(s.plusOne()));
