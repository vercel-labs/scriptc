// Private fields are lexical slots: a subclass redeclaring the same
// spelling gets a distinct slot rather than overwriting the base slot.
class A {
  #x = 1;
  getA() { return this.#x; }
  setA(v: number) { this.#x = v; }
}
class B extends A {
  #x = 2;
  getB() { return this.#x; }
  setB(v: number) { this.#x = v; }
}
const a = new A();
const b = new B();
console.log(b.getA(), b.getB());
b.setA(10);
b.setB(20);
console.log(b.getA(), b.getB());
