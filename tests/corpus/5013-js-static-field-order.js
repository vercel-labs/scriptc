// JavaScript static field order: a static field initialized after the field
// it reads keeps the value Node produces, through the class name and through
// `this` in a static initializer. A read of a not-yet-initialized static
// field stays a build-time refusal
// (tests/diagnostics/5013-js-static-field-read-before-init.js).
class Order {
  static first = 2;
  static second = Order.first;
  static third = Order.second + Order.first;
}
console.log(Order.first, Order.second, Order.third);

class ThisOrder {
  static first = 7;
  static second = this.first;
}
console.log(ThisOrder.first, ThisOrder.second);
