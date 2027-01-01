// The only write is fs.promises.writeFile over a Buffer, with no options:
// nothing else in the program selects the runtime unit of the options
// writes, which the byte-write unit refers to. Keep other fs writes out.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "write-bytes-only-"));
const path = join(dir, "bytes.bin");
await writeFile(path, Buffer.from("first, longer"));
await writeFile(path, Buffer.from([0x68, 0x69, 0x00, 0xff]));
console.log(readFileSync(path).toString("hex"));
rmSync(dir, { recursive: true });
