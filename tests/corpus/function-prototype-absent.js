// Arrow functions and methods have no own `prototype`: only a function
// declaration or expression owns one, so reading it answers undefined.

const arrow = () => 1;
console.log(arrow.prototype === undefined);

const object = {
  method() {},
};
console.log(object.method.prototype === undefined);

class C {
  method() {}
}
console.log(C.prototype.method.prototype === undefined);
