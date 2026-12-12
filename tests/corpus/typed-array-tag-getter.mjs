const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
const tag = descriptor.get;
const lengthOf = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get;
const other = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Float64Array.prototype), Symbol.toStringTag);
console.log(descriptor !== other, tag === other.get, tag.name, tag.length);
console.log(descriptor.set, descriptor.enumerable, descriptor.configurable);
function probe(value) {
  console.log(tag.call(value), ArrayBuffer.isView(value) && tag.call(value) === "Uint8Array");
  try { console.log(lengthOf.call(value)); } catch (error) { console.log(error.name); }
}
probe(new Uint8Array(0));
probe(Buffer.from("data"));
probe(new Uint8ClampedArray(1));
probe(new Int16Array(1));
probe(new Float64Array(1));
probe(new BigInt64Array(1));
probe(new DataView(new ArrayBuffer(2)));
probe(new ArrayBuffer(12));
probe(new SharedArrayBuffer(2));
probe({ byteLength: 12, [Symbol.toStringTag]: "Uint8Array" });
probe({ get [Symbol.toStringTag]() { throw new Error("read a user property"); } });
probe(null);
probe("bytes");

function shadow() {
  const Uint8Array = { prototype: Object.create({ get [Symbol.toStringTag]() { return "local"; } }) };
  const local = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
  console.log(local.get.call({}));
}
shadow();
