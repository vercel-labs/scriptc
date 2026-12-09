// A stored fs.writeFileSync given a multi-byte view writes the bytes the view
// covers (byteOffset/byteLength), as Node does: a Uint16Array is its raw
// little-endian bytes, not its elements converted to Uint8. A string data
// argument still encodes through the options' encoding.
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const writeFileSync = fs.writeFileSync;
const dir = fs.mkdtempSync(join(tmpdir(), "scr-fnval-typed-"));
const file = join(dir, "out.bin");
const show = (label) => console.log(label, JSON.stringify([...fs.readFileSync(file)]));

writeFileSync(file, new Uint16Array([0x0102, 0x0304]));
show("u16");
writeFileSync(file, new Uint16Array([1, 2, 3, 4]).subarray(1, 3));
show("sub");
writeFileSync(file, new DataView(new Uint8Array([9, 8, 7, 6]).buffer, 1, 2));
show("dv");
writeFileSync(file, new Uint32Array([0x01020304]));
show("u32");
writeFileSync(file, "hi");
show("str");
fs.rmSync(dir, { recursive: true });
