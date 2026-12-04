// `in` over a typed array that may be undefined, as @noble/hashes' isBytes
// tests it: the instantiation is Uint8Array | undefined, and the typed array
// arm answers its members as a typed array alone does.
function isBytes(a) {
  return (
    a instanceof Uint8Array ||
    (ArrayBuffer.isView(a) && a.constructor.name === "Uint8Array" && "BYTES_PER_ELEMENT" in a)
  );
}
function probe(a) {
  return a !== undefined && ["length" in a, "subarray" in a, "nope" in a].join(" ");
}
console.log(isBytes(new Uint8Array(2)), isBytes(undefined), isBytes(new Uint8Array(4).subarray(1)));
console.log(probe(new Uint8Array(1)), probe(undefined));
console.log(probe(new Float64Array(1)), probe(undefined));
