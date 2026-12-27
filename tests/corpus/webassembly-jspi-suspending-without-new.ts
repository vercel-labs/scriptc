// The only stack-switching use in this program is WebAssembly.Suspending
// called without new: it must still select the runtime build that carries the
// class, so the call throws Node's TypeError instead of reading past the
// constructor-name table of the default build.
try {
  (WebAssembly.Suspending as unknown as (fn: Function) => unknown)(() => 1);
} catch (e) {
  const error = e as Error;
  console.log(error.name, error.message);
}
