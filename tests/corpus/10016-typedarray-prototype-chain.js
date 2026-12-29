// %TypedArray%.prototype materialization: the constructor prototypes, the
// shared prototype's accessors and the chain Object.getPrototypeOf walks.
const u8 = new Uint8Array([1, 2, 3]);
const i32 = new Int32Array(2);
console.log("proto-read", typeof Uint8Array.prototype);
console.log("chain-inst", Object.getPrototypeOf(u8) === Uint8Array.prototype);
console.log("chain-kind", Object.getPrototypeOf(Uint8Array.prototype) === Object.getPrototypeOf(Int32Array.prototype));
console.log("chain-shared", Object.getPrototypeOf(Object.getPrototypeOf(Uint8Array.prototype)) === Object.prototype);
const shared = Object.getPrototypeOf(Uint8Array.prototype);
const desc = Object.getOwnPropertyDescriptor(shared, "buffer");
console.log("desc-accessor", typeof desc.get, desc.set === undefined, desc.enumerable, desc.configurable);
console.log("getter-call", desc.get.call(u8) instanceof ArrayBuffer);
const lenDesc = Object.getOwnPropertyDescriptor(shared, "length");
console.log("getter-length", lenDesc.get.call(u8), lenDesc.get.call(i32));
const offDesc = Object.getOwnPropertyDescriptor(shared, "byteOffset");
console.log("getter-offset", offDesc.get.call(u8));
const blDesc = Object.getOwnPropertyDescriptor(shared, "byteLength");
console.log("getter-bytelen", blDesc.get.call(u8), blDesc.get.call(i32));
try {
  desc.get.call({});
  console.log("getter-incompat", "no-throw");
} catch (e) {
  console.log("getter-incompat", e instanceof TypeError);
}
console.log("method-identity", shared.set === u8.set, u8.set === i32.set);
const u8p = Object.getPrototypeOf(u8);
console.log("bpe", u8p.BYTES_PER_ELEMENT, Object.getPrototypeOf(i32).BYTES_PER_ELEMENT);
console.log("proto-method", u8p.set === u8.set, typeof u8p.subarray);
console.log("proto-identity", u8p === Uint8Array.prototype);
