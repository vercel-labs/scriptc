// A callback the const's own initializer registers reads the const after it
// is initialized: the binding is in its temporal dead zone while
// Promise.finally only saves the callback, so the closure captures the box
// and the later call reads the settled promise.
async function run(): Promise<void> {
  const promise = Promise.resolve(42).finally(() => console.log(typeof promise.then));
  console.log(await promise);
}
await run();
