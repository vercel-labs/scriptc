// Cyclic never-reassigned aliases annotated as a class (Security Review on
// #4730): resolving the receiver must not overflow the compiler's stack. The
// cycle sits in a function the program never calls, so Node simply prints ok.
class Base {
  static make() {
    return "base";
  }
}

function neverCalled() {
  /** @type {typeof Base} */
  var A = B;
  /** @type {typeof Base} */
  var B = A;
  return A.make();
}

void neverCalled;
console.log("ok");
