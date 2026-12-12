// zlib.crc32's optional seed is Node's `crc32(data, value = 0)`: an omitted
// seed, an explicitly undefined one, `void 0`, and the undefined arm of a
// `number | undefined` seed all start from 0, so they answer the same CRC-32
// as the one-argument call. A supplied number seeds the running CRC, so the
// chained value matches the CRC of the joined bytes.
import * as zlib from "node:zlib";

const bytes = Buffer.from("hello");

console.log("omitted", zlib.crc32("hello"));
console.log("undefined literal", zlib.crc32("hello", undefined));
console.log("parenthesized undefined", zlib.crc32("hello", (undefined)));
console.log("void 0", zlib.crc32("hello", void 0));
console.log("zero", zlib.crc32("hello", 0));
console.log("bytes undefined", zlib.crc32(bytes, undefined));

function seeded(value: number | undefined): number {
  return zlib.crc32("hello", value);
}

console.log("union undefined", seeded(undefined));
console.log("union number", seeded(123));

let maybe: number | undefined = undefined;
console.log("variable undefined", zlib.crc32(bytes, maybe));
maybe = 0xffffffff;
console.log("variable seeded", zlib.crc32(bytes, maybe));

const picked: number | undefined = bytes.length > 4 ? undefined : 3;
console.log("ternary undefined", zlib.crc32(bytes, picked));

const head = zlib.crc32(Buffer.from("hello "));
console.log("chained", zlib.crc32(Buffer.from("world"), head), zlib.crc32("hello world"));

console.log("view", zlib.crc32(new Uint8Array([104, 101]), undefined));
