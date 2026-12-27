// A promising call whose suspending import never settles: the fiber parks for
// the life of the process, the promise stays pending, and the program exits
// normally with its queued work drained, as Node does. Run sanitized
// (SCRIPTC_SAN=1), the abandoned fiber and the value its keep list holds must
// stay reachable.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwIMAQJqcwVmZXRjaAAAAwIBAAcHAQNydW4AAQoLAQkAIAAQAEEBags=",
  "base64",
);

const never = new Promise<number>(() => {});
const fetchImport = new WebAssembly.Suspending((): Promise<number> => never);
const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
  js: { fetch: fetchImport },
} as unknown as WebAssembly.Imports);
const run = WebAssembly.promising(instance.exports.run as (value: number) => number) as (
  value: number,
) => Promise<number>;

console.log("before");
const pending = run(1);
console.log(pending instanceof Promise);
