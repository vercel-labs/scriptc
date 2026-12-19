const controller = new AbortController();
const other = new AbortController();
const a = AbortSignal.any([controller.signal, other.signal]);
const b = AbortSignal.any([controller.signal]);
const nested = AbortSignal.any([a, b, a]);
const late = AbortSignal.any([controller.signal]);
const otherOnly = AbortSignal.any([other.signal]);

controller.signal.addEventListener("abort", () => {
  console.log("source", a.aborted, b.aborted, nested.aborted, late.aborted);
  console.log("reasons", a.reason, b.reason, nested.reason, late.reason);
  // The other source can abort during dispatch but cannot claim dependents
  // already marked by this source or dispatch their events a second time.
  other.abort("second");
});
other.signal.addEventListener("abort", () => {
  console.log("other", a.reason, nested.reason, otherOnly.aborted, otherOnly.reason);
});
otherOnly.addEventListener("abort", () => console.log("other only"));
a.addEventListener("abort", () => console.log("a", controller.signal.aborted, nested.aborted));
b.addEventListener("abort", () => console.log("b", controller.signal.aborted, nested.aborted));
nested.addEventListener("abort", () => console.log("nested"));
late.addEventListener("abort", () => console.log("late"));
controller.abort("first");
