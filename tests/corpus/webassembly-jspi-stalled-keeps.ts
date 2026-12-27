// One promising call stays parked on an import that never settles while many
// later calls complete and return a fresh externref each. Each call's kept
// references are released when that call returns, so the parked call does not
// retain the values of every call that finished after it. The module text is
// tests/wasm-spec/corpus/jspi-stalled-keeps.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBQFgAAFvAgsBAmpzBGdhdGUAAAMCAQAHCAEEdGFrZQABCgYBBAAQAAs=",
  "base64",
);

let calls = 0;
const never = new Promise<never>(() => {});
const gate = new WebAssembly.Suspending((): Promise<unknown> => {
  calls++;
  if (calls === 1) return never;
  return Promise.resolve({ call: calls });
});

const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
  js: { gate },
} as unknown as WebAssembly.Imports);
const take = WebAssembly.promising(instance.exports.take as () => unknown) as () => Promise<
  { call: number }
>;

const stalled = take();
const seen: number[] = [];
for (let i = 0; i < 200; i++) {
  const value = await take();
  seen.push(value.call);
}
console.log(stalled instanceof Promise, seen.length, seen[0], seen[seen.length - 1]);
