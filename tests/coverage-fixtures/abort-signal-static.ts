// A typed AbortSignal's fixed members compile statically under --strict:
// the handle stays checked-dynamic, but aborted, the EventTarget surface it
// inherits, throwIfAborted and AbortController's signal/abort are typed
// native calls rather than dynamic property reads and method invokes.
export function s1(signal: AbortSignal): boolean {
  return signal.aborted;
}
export function s2(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}
export function s3(signal: AbortSignal, f: () => void): void {
  signal.addEventListener("abort", f, { once: true });
}
export function s4(signal: AbortSignal, f: () => void): void {
  signal.removeEventListener("abort", f);
}
export function s5(a: AbortController, b: AbortController): AbortSignal {
  return AbortSignal.any([a.signal, b.signal]);
}
export function s6(signal: AbortSignal): void {
  signal.throwIfAborted();
}
export function s7(signal: AbortSignal, f: () => void): void {
  signal.onabort = f;
}
export function s8(signal: AbortSignal, event: Event): boolean {
  return signal.dispatchEvent(event);
}
export function s9(signal: AbortSignal): unknown {
  return signal.reason;
}
export function s10(signal: AbortSignal): void {
  signal.onabort = null;
}
const c = new AbortController();
console.log(s1(c.signal), s2(), s3, s4, s5, s6, s7, s8, s9, s10);
