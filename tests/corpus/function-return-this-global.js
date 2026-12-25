// A bundler's global-object probe. `Function("return this")()` is the one
// Function use that names a value instead of code, so the receiver-free
// immediate call answers the global object, as Node does; a probe whose
// result escapes keeps Node's EvalError under
// --disallow-code-generation-from-strings (code-generation-disallowed pins
// that side). The body's surrounding whitespace and trailing semicolon do
// not change the answer, and the probe ignores the arguments it is called
// with while still evaluating them.
const globalObject = Function("return this")();
console.log(typeof globalObject, globalObject === globalThis);

const spaced = Function("  return this;  ")();
console.log(spaced === globalThis);

const constructed = new Function("return this")();
console.log(constructed === globalThis);

const parenthesized = (Function("return this"))();
console.log(parenthesized === globalThis);

const log = [];
const ignored = Function("return this")(log.push("first"), log.push("second"));
console.log(ignored === globalThis, log.join(","));
