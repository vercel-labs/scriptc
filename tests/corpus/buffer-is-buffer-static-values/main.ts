import { Buffer } from "node:buffer";

function absent(flag: boolean): null | undefined {
  console.log("evaluated", flag);
  return flag ? null : undefined;
}

// A union of values that cannot be a Buffer: Node answers false on both
// paths without inspecting a Buffer tag.
const maybe: null | undefined = absent(true);
console.log(Buffer.isBuffer(maybe));
console.log(Buffer.isBuffer(absent(false)));

// Other static values that are not Buffers.
console.log(Buffer.isBuffer({}));
console.log(Buffer.isBuffer([1, 2]));
console.log(Buffer.isBuffer("text"));
console.log(Buffer.isBuffer(7));

// A real Buffer and a union that can hold one keep the runtime brand test.
const present: Buffer | null = Buffer.from("ab");
console.log(Buffer.isBuffer(present));
const missing: Buffer | null = null;
console.log(Buffer.isBuffer(missing));
