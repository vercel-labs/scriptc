// Each standard error subclass extends Error: its constructor value inherits
// from the Error constructor, the instance's [[Prototype]] is that
// constructor's own `prototype` with the constructor back, and instanceof
// holds against both the class and Error. Error itself is the root, so its
// constructor inherits from Function.prototype.
function line(name, error, ctor, extendsError) {
  console.log(
    name,
    error.name,
    error instanceof ctor,
    error instanceof Error,
    Object.getPrototypeOf(error) === ctor.prototype,
    ctor.prototype.constructor === ctor,
    Object.getPrototypeOf(ctor) === (extendsError ? Error : Function.prototype),
  );
}
line("Error", new Error("x"), Error, false);
line("TypeError", new TypeError("x"), TypeError, true);
line("RangeError", new RangeError("x"), RangeError, true);
line("SyntaxError", new SyntaxError("x"), SyntaxError, true);
line("ReferenceError", new ReferenceError("x"), ReferenceError, true);
line("EvalError", new EvalError("x"), EvalError, true);
line("URIError", new URIError("x"), URIError, true);
