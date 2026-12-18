// Two promising calls park on their own fibers after each has imported an
// externref, and the older call resolves first. Each fiber's call chain (the
// records that retain the externrefs its calls imported) follows the fiber, so
// resuming the older call releases only its own keeps and the younger call
// still returns the value it imported. The module text is
// tests/wasm-spec/corpus/jspi-concurrent-keeps.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBQFgAAFvAhcCAmpzBWdhdGUxAAACanMFZ2F0ZTIAAAMCAQAHBwEDcnVuAAIKDwENAQFvEAAhABABGiAACw==",
  "base64",
);

type Resolve = (value: { call: number }) => void;
const parked: Resolve[] = [];
let imports = 0;
const first = new WebAssembly.Suspending((): Promise<{ call: number }> =>
  Promise.resolve({ call: ++imports }),
);
const second = new WebAssembly.Suspending(
  (): Promise<{ call: number }> =>
    new Promise<{ call: number }>((resolve) => parked.push(resolve)),
);

const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
  js: { gate1: first, gate2: second },
} as unknown as WebAssembly.Imports);
const run = WebAssembly.promising(instance.exports.run as () => unknown) as () => Promise<
  { call: number }
>;

const older = run();
const younger = run();
// Both calls finish their first import and park on the second.
for (let i = 0; i < 5; i++) await Promise.resolve();
console.log("parked", parked.length);

// Resolve the older call first: the younger call's kept externref must survive.
parked[0]!({ call: 1 });
console.log("older", (await older).call);
parked[1]!({ call: 2 });
console.log("younger", (await younger).call);
