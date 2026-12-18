// A Blob built by doubling a file-backed Blob forty times has a logical
// length in the terabytes. Reading it asks the source first, so a file that
// changed since creation answers NotReadableError instead of attempting the
// allocation, as Node's reader does when the part it pulls is stale.
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "scriptc-blob-doubled-"));
const path = join(dir, "payload.bin");
writeFileSync(path, "hello");
let blob = await openAsBlob(path);
for (let i = 0; i < 40; i++) blob = new Blob([blob, blob]);
console.log("size", blob.size);
writeFileSync(path, "HELLO");
try {
  const text = await blob.text();
  console.log("read", text.length);
} catch (error) {
  console.log("read", (error as Error).name);
}
rmSync(dir, { recursive: true, force: true });
