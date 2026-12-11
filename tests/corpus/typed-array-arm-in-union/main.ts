import { isBytes, bothMembers } from "hashmd";

// A package field declared without an initializer: the declarations give
// the helper a `Uint8Array | undefined` parameter.
class HashMD {
  buffer: Uint8Array | undefined;
  constructor() {
    this.buffer = new Uint8Array(64);
  }
  digest(): boolean {
    const { buffer } = this;
    return isBytes(buffer);
  }
}

console.log("digest", new HashMD().digest());
console.log("u8", isBytes(new Uint8Array(4)));
console.log("both", bothMembers(new Uint8Array(2)), bothMembers(new Float64Array(2)));
try {
  isBytes(undefined);
  console.log("no throw");
} catch (err) {
  console.log("threw", (err as Error).name);
}
