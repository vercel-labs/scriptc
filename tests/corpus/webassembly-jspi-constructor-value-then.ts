// A WebAssembly.Suspending constructor read as a value and built with `new`:
// the wrapper has no call site to carry the program's class-thenable reader,
// so the program registers one at startup. The imported function answers a
// class instance whose `then` lives on the prototype and rejects; the reader
// finds that inherited `then`, so the promise adopts it and the call rejects
// instead of resolving with the instance.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwIMAQJqcwVmZXRjaAAAAwIBAAcHAQNydW4AAQoLAQkAIAAQAEEBags=",
  "base64",
);

class Rejecting {
  then(_resolve: (value: number) => void, reject: (reason: Error) => void): void {
    reject(new Error("rejected then"));
  }
}

const Suspending = WebAssembly.Suspending;
const fetchImport = new Suspending((): Rejecting => new Rejecting());
const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
  js: { fetch: fetchImport },
} as unknown as WebAssembly.Imports);
const run = WebAssembly.promising(instance.exports.run as (value: number) => number) as (
  value: number,
) => Promise<number>;

try {
  const value = await run(1);
  console.log("fulfilled", value);
} catch (error) {
  console.log("rejected", (error as Error).message);
}
