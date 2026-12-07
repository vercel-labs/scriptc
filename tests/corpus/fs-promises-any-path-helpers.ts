// fs/promises validates its path arguments inside the async function, so an
// `any` path, including one passed through a helper parameter, rejects the
// returned promise instead of being thrown from the call.
import { copyFile, readFile, rename } from "node:fs/promises";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "fsp-any-"));
const file = join(dir, "a.txt");
writeFileSync(file, "hello");

function readThrough(value: any) {
  return readFile(value);
}
function copyThrough(src: any, dest: any) {
  return copyFile(src, dest);
}
function renameThrough(oldPath: any, newPath: any) {
  return rename(oldPath, newPath);
}

const settle = (label: string, promise: Promise<unknown>) =>
  promise.then(
    () => console.log(label, "fulfilled"),
    (error: NodeJS.ErrnoException) => console.log(label, "rejected", error.name, error.code),
  );

async function main(): Promise<void> {
  console.log("before");
  await settle("read number", readThrough(42));
  await settle("read null", readThrough(null));
  await settle("read string", readThrough(file));
  await settle("copy src number", copyThrough(42, file));
  await settle("copy dest number", copyThrough(file, 42));
  await settle("rename old number", renameThrough(42, file));
  await settle("rename new number", renameThrough(file, 42));
  rmSync(dir, { recursive: true, force: true });
  console.log("done");
}

void main();
