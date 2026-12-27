class OrderDef {
  a;
  b = 1;
  constructor() {
    this.a = 2;
  }
}
console.log(Object.keys(new OrderDef()).join(","));

class Base {
  constructor() {
    this.x = 10;
  }
}
class Sub extends Base {
  x;
  y = 20;
}
const s = new Sub();
console.log(s.x, Object.hasOwn(s, "x"), Object.keys(s).join(","));
