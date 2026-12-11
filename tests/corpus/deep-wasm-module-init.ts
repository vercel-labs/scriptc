// Deep recursion inside WebAssembly's start function ends in a catchable
// RangeError, as in Node: the translated function checks the running stack
// before the recursion consumes it, so exhausting it during instantiation
// traps like any other WebAssembly trap instead of faulting on the guard
// page. The module calls itself from its start section (no base case).
const bytes = Buffer.from("AGFzbQEAAAABBAFgAAADAgEACAEACgYBBAAQAAs=", "base64");

try {
  const module = new WebAssembly.Module(bytes);
  new WebAssembly.Instance(module, {});
  console.log("started");
} catch (error) {
  console.log("init", String(error));
}
console.log("still running");
