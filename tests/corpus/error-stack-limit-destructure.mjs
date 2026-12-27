// `const { stackTraceLimit } = Error`: the limit is a data property of the
// Error constructor, not a receiver-keyed method, so an object pattern over
// the builtin global binds the current limit once, exactly as
// `const limit = Error.stackTraceLimit` reads it. Parsers and test runners
// save it, disable stack capture, and restore it in `finally`.
function disableStackCapture() {
  try {
    const { stackTraceLimit } = Error;
    console.log(typeof stackTraceLimit, stackTraceLimit);
    try {
      Error.stackTraceLimit = 0;
      console.log(Error.stackTraceLimit);
    } finally {
      Error.stackTraceLimit = stackTraceLimit;
    }
  } catch (error) {
    console.log("threw", error.message);
  }
}
const before = Error.stackTraceLimit;
disableStackCapture();
console.log(Error.stackTraceLimit === before);
// The binding is a snapshot: a later write reaches the constructor's state
// and leaves the destructured value alone.
Error.stackTraceLimit = 7;
const { stackTraceLimit: seven } = Error;
Error.stackTraceLimit = 11;
console.log(seven, Error.stackTraceLimit);
// A pattern inside a function sees the limit as it is when the declaration
// runs, not the limit the module started with.
function currentLimit() {
  const { stackTraceLimit } = Error;
  return stackTraceLimit;
}
console.log(currentLimit());
Error.stackTraceLimit = before;
console.log(currentLimit());
