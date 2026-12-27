// WebAssembly.Suspending wraps a JavaScript function only: a WebAssembly
// export, whatever its signature, is refused the way Node refuses it. An
// import bound from a Suspending value then runs its wrapped function under
// the import's own signature, and a plain JavaScript function is still
// accepted. The module texts are
// tests/wasm-spec/corpus/jspi-suspending-wasm-export-callee.wat and
// tests/wasm-spec/corpus/jspi-suspending-wasm-export-consumer.wat.
const calleeBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAAF/YAF/AX8DAwIAAQcRAgV3cm9uZwAABXJpZ2h0AAEKDgIEAEEFCwcAIABBAWoL",
  "base64",
);
const consumerBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwIJAQNlbnYBZgAAAwIBAAcHAQNydW4AAQoIAQYAIAAQAAs=",
  "base64",
);

const callee = new WebAssembly.Instance(new WebAssembly.Module(calleeBytes));

for (const name of ["wrong", "right"]) {
  try {
    new WebAssembly.Suspending(callee.exports[name] as Function);
    console.log(name, "wrapped");
  } catch (e) {
    const error = e as Error;
    console.log(name, error.name + ":", error.message);
  }
}

const consumer = new WebAssembly.Module(consumerBytes);

// A plain function import is accepted under the import's signature.
const plain = new WebAssembly.Instance(consumer, {
  env: { f: (value: number): number => value * 3 },
} as unknown as WebAssembly.Imports);
console.log("plain", (plain.exports.run as (value: number) => number)(4));

// A Suspending import calls its JavaScript function, converted under the
// import's signature.
const suspending = new WebAssembly.Instance(consumer, {
  env: { f: new WebAssembly.Suspending((value: number): Promise<number> => Promise.resolve(value * 2)) },
} as unknown as WebAssembly.Imports);
const run = WebAssembly.promising(suspending.exports.run as (value: number) => number) as (
  value: number,
) => Promise<number>;
console.log("suspending", await run(21));
