// A slice of a composed Blob that covers only copied bytes does not depend
// on a file part outside it: a nested chain is validated for the window the
// slice reads, not for the part its start happens to fall in.
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "scriptc-blob-slice-"));
const path = join(dir, "payload.bin");
writeFileSync(path, "hello");
const chain = new Blob([await openAsBlob(path), "TAIL"]);
const inner = chain.slice(2, 9);
const outer = new Blob([inner, "x"]);
const copyOnly = outer.slice(3, 7);
console.log("size", copyOnly.size);
writeFileSync(path, "HELLO");
try {
  console.log("read", JSON.stringify(await copyOnly.text()));
} catch (error) {
  console.log("read", (error as Error).name);
}
rmSync(dir, { recursive: true, force: true });
