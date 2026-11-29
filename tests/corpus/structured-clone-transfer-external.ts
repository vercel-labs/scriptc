// Only a heap store the runtime allocated may move: externally backed
// buffers (WebAssembly memory, Buffer pool slabs) are refused exactly as
// Node refuses them and stay intact, while an unpooled Buffer's backing
// buffer transfers.
const fixed = new WebAssembly.Memory({ initial: 1 });
try {
  structuredClone(fixed.buffer, { transfer: [fixed.buffer] });
  console.log("fixed ok");
} catch (e: any) {
  console.log("fixed", e.constructor.name, JSON.stringify(e.message), fixed.buffer.byteLength);
}
const growable = new WebAssembly.Memory({ initial: 1, maximum: 2 });
try {
  structuredClone(growable.buffer, { transfer: [growable.buffer] });
  console.log("growable ok");
} catch (e: any) {
  console.log("growable", e.constructor.name, JSON.stringify(e.message));
}
const pooled = Buffer.from("hello");
try {
  structuredClone(pooled.buffer, { transfer: [pooled.buffer] });
  console.log("pooled ok");
} catch (e: any) {
  console.log("pooled", e.constructor.name, JSON.stringify(e.message), pooled.buffer.byteLength);
}
const plain = Buffer.allocUnsafeSlow(8);
const moved: any = structuredClone(plain.buffer, { transfer: [plain.buffer] });
console.log("unpooled", moved.byteLength, plain.buffer.byteLength);
