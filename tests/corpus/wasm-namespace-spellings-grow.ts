// The WebAssembly namespace read through a cast global receiver arms the
// buffer registry: growing the guest memory detaches the view taken before
// the growth. The exports are fetched through computed keys so no
// mutable-buffer member is named anywhere in the program.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCwJgAX8Bf2ACf38AAwQDAAEABQQBAQFABx8EBm1lbW9yeQIABGdyb3cAAARwb2tlAAEEcGVlawACChoDBgAgAEAACwkAIAAgAToAAAsHACAALQAACw==",
  "base64",
);

const instances = [
  new (globalThis as any).WebAssembly.Instance(
    new (globalThis as any).WebAssembly.Module(moduleBytes),
  ),
  new (globalThis as unknown as { WebAssembly: typeof WebAssembly }).WebAssembly.Instance(
    new (globalThis as unknown as { WebAssembly: typeof WebAssembly }).WebAssembly.Module(
      moduleBytes,
    ),
  ),
];

for (const instance of instances) {
  const memory = instance.exports.memory as WebAssembly.Memory;
  const grow = (instance.exports as any)[["gr", "ow"].join("")] as (pages: number) => number;
  const view = new Uint8Array(memory.buffer);
  view[0] = 7;
  for (let i = 0; i < 4; i++) grow(1);
  console.log(view.byteLength, memory.buffer.byteLength);
}
