// A typed Uint8Array gets a checked-dynamic own property through an untyped
// alias. The property bag lives on the bytes value and is released with it.
const bytes = new Uint8Array([1, 2]);
const untyped: any = bytes;
untyped.tag = { value: 7 };
console.log(bytes.length);
