// @exit: 1
// AbortSignal.abort() creates the same native signal engine; a listener
// exception is reported as an uncaught exception from a nextTick, so the
// loop stays alive for it.
const signal = AbortSignal.abort();
signal.addEventListener("x", () => {
  throw new Error("listener boom");
});
signal.dispatchEvent(new Event("x"));
console.log("after dispatch");
