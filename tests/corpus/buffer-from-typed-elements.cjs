// A stored Buffer.from over a multi-byte typed array converts each element to
// a byte (Node's fromArrayLike), not the view's raw storage: a Uint16Array
// [256, 1] gives <Buffer 00 01>, while a Uint8Array copies its bytes as they
// are. A BigInt view has no numeric elements and takes Node's content-type
// error. The writeFileSync typed-write row pins the opposite rule for file
// data, which writes the view's raw bytes.
const from = Buffer.from;
const show = (label, value) => console.log(label, JSON.stringify([...value]));

show("u16", from(new Uint16Array([256, 1])));
show("u16b", from(new Uint16Array([0x0102, 0x0304])));
show("sub", from(new Uint16Array([1, 2, 3, 4]).subarray(1, 3)));
show("u32", from(new Uint32Array([0x01020304])));
show("u8", from(new Uint8Array([1, 2, 3])));
try {
  show("big", from(new BigInt64Array([1n])));
} catch (error) {
  console.log("big", error.name, error.code === undefined ? "no-code" : error.code);
}
