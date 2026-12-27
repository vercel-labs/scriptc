// TextEncoder.encodeInto bound to its encoder: a function value that keeps
// the receiver and runs the typed encodeInto entry, with any bound string
// evaluated once at bind time.
const encoder = new TextEncoder();
const encode = encoder.encodeInto.bind(encoder);
const first = encode("hi", new Uint8Array(8));
console.log(first.written, first.read, encode("héllo", new Uint8Array(8)).written);

const partial = encoder.encodeInto.bind(encoder, "abc");
const second = partial(new Uint8Array(8));
console.log(second.written, second.read);
