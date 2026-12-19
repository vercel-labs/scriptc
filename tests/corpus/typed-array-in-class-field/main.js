// `in` over a typed array that may be undefined: a package's class field
// declared without an initializer holds a Uint8Array, and its method passes
// the field to isBytes, which asks "BYTES_PER_ELEMENT" in it, as
// @noble/hashes' digest() does. A typed array arm answers its members as a
// typed array alone does, and a field holding either of two typed array kinds
// answers from each.
import { Hash, isBytes } from "field-hash";

class Samples {
  values;
  constructor(wide) {
    this.values = wide ? new Float64Array(2) : new Uint8Array(2);
  }
  members() {
    const { values } = this;
    return ["length" in values, "BYTES_PER_ELEMENT" in values, "subarray" in values, "nope" in values].join(" ");
  }
}

console.log(new Hash(4).digest(), isBytes(new Uint8Array(4).subarray(1)), isBytes(undefined));
console.log(new Samples(false).members(), new Samples(true).members());
