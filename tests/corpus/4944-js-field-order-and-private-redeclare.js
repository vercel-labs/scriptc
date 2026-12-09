// JavaScript class field order and private-member identity:
//  - a field initializer reading a later field observes the slot's current
//    value (undefined until an initializer or assignment defines it);
//  - each class gets its own private slot under a shared spelling, so a
//    subclass redeclaring a private field does not touch the base's slot.
class Order {
  a = this.b;
  b = 2;
}
const order = new Order();
console.log(order.a, order.b);

class Assigned {
  a = (this.b = 5, this.b);
  b = 2;
}
const assigned = new Assigned();
console.log(assigned.a, assigned.b);

class Base {
  #x = 1;
  readBase() {
    return this.#x;
  }
}
class Child extends Base {
  #x = 2;
  readChild() {
    return this.#x;
  }
}
const child = new Child();
console.log(child.readBase(), child.readChild());

class TypedBase {
  #value = 1;
  read() {
    return this.#value;
  }
}
class TypedChild extends TypedBase {
  #value = "text";
  readOwn() {
    return this.#value;
  }
}
const typed = new TypedChild();
console.log(typed.read(), typed.readOwn());
