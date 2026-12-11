// Object.getPrototypeOf answers Function.prototype for every compiled function
// form, and the modeled prototype for plain objects, arrays and program class
// instances; the Next.js bootstrap's `y(y)` (the prototype of the helper
// itself) is one of these cases.
function declared(): void {}
const arrow = (): number => 1;
class C {
  m(): number {
    return 1;
  }
}
class Instance {
  a = 1;
}
const inst = new Instance();
const y = Object.getPrototypeOf
  ? (value: any): any => Object.getPrototypeOf(value)
  : (value: any): any => value.__proto__;

console.log(Object.getPrototypeOf({}) === Object.prototype);
console.log(Object.getPrototypeOf([]) === Array.prototype);
console.log(Object.getPrototypeOf(declared) === Function.prototype);
console.log(Object.getPrototypeOf(arrow) === Function.prototype);
console.log(Object.getPrototypeOf(C) === Function.prototype);
console.log(Object.getPrototypeOf(C.prototype.m) === Function.prototype);
console.log(Object.getPrototypeOf(new C()) === C.prototype);
console.log(Object.getPrototypeOf(inst) === Instance.prototype);
console.log(y(y) === Function.prototype, y({}) === Object.prototype, y([]) === Array.prototype);
