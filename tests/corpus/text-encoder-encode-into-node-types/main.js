// With @types/node's global TextEncoder, encodeInto answers its
// TextEncoderEncodeIntoResult record: the same { read, written } record
// the DOM lib's EncodeIntoResult names.
var encoder = new TextEncoder();
var result = encoder.encodeInto("hi", new Uint8Array(8));
console.log(result.read, result.written);
console.log(JSON.stringify(result));
