// Inspecting a promise is this library's only checked-dynamic promise work:
// the archive must still carry scr_async_dyn.c, whose scr_promise_reason_dyn
// scr_inspect.c's rejected arm calls.
const fulfilled = Promise.resolve(7);
const rejected = Promise.reject("boom");
rejected.catch(() => {});

export function show(): void {
  console.log(fulfilled);
  console.log(rejected);
}
