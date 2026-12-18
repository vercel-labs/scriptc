// Two WebAssembly.promising calls on one instance park two fibers inside the
// same suspending import, and the imports settle in the opposite order. Each
// fiber keeps its own trap entry, stack limit and keep list while the other
// runs. Node is the oracle; the module text is
// tests/wasm-spec/corpus/jspi-reentrant.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwIMAQJqcwVmZXRjaAAAAwIBAAcHAQNydW4AAQoLAQkAIAAQAEEBags=",
  "base64",
);

const pending = new Map<number, (value: number) => void>();
const fetchImport = new WebAssembly.Suspending(
  (value: number): Promise<number> =>
    new Promise<number>((resolve) => pending.set(value, resolve)),
);

const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
  js: { fetch: fetchImport },
} as unknown as WebAssembly.Imports);
const run = WebAssembly.promising(instance.exports.run as (value: number) => number) as (
  value: number,
) => Promise<number>;

const first = run(1);
const second = run(2);
console.log("started", pending.size, first instanceof Promise, second instanceof Promise);

// The second call settles first; the first fiber resumes after it.
pending.get(2)!(20);
await Promise.resolve();
pending.get(1)!(10);
console.log(await first, await second);
