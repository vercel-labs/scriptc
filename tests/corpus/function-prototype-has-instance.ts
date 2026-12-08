// Function.prototype[Symbol.hasInstance].call uses OrdinaryHasInstance:
// it walks the constructor's ordinary prototype chain and bypasses the
// constructor's own Symbol.hasInstance hook.
class C {}
class Hook {
  static [Symbol.hasInstance](value: unknown) {
    return true;
  }
}
console.log(Function.prototype[Symbol.hasInstance].call(C, new C()), Function.prototype[Symbol.hasInstance].call(C, {}));
console.log(new Hook() instanceof Hook, Function.prototype[Symbol.hasInstance].call(Hook, {}));
console.log(
  Function.prototype[Symbol.hasInstance].call({}, new C()),
  Function.prototype[Symbol.hasInstance].call(null, new C()),
  Function.prototype[Symbol.hasInstance].call(undefined, new C()),
);
