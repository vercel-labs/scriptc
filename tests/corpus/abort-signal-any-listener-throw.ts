// @exit: 1
// AbortSignal.any over an array literal creates a signal whose listener
// exceptions Node reports as an uncaught exception from a nextTick. A
// synchronous program must keep its loop alive to report that throw.
const signal = AbortSignal.any([]);
signal.addEventListener("x", () => {
  throw new Error("listener boom");
});
signal.dispatchEvent(new Event("x"));
console.log("after dispatch");
