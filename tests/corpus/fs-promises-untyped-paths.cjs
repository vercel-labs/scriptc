// fs/promises validates the paths inside the async function, so an invalid
// path rejects the returned promise with Node's ERR_INVALID_ARG_TYPE; it is
// not thrown from the call. Strings, file URLs and Uint8Array paths are
// accepted.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fsp-untyped-"));
const file = path.join(dir, "a.txt");
fs.writeFileSync(file, "hello");
const clean = (text) => String(text).split(dir).join("<dir>");
const settle = (label, promise) =>
  promise.then(
    (value) => console.log(label, "fulfilled", clean(value)),
    (error) => console.log(label, "rejected", error.name, error.code, clean(error.message)),
  );
// Implicitly typed helper parameters: the untyped value reaches the call
// through the parameter, and its validation still rejects the promise.
function readThroughHelper(value) {
  return fsp.readFile(value);
}
function copyThroughHelper(src, dest) {
  return fsp.copyFile(src, dest);
}
function renameThroughHelper(oldPath, newPath) {
  return fsp.rename(oldPath, newPath);
}

async function main() {
  console.log("before");
  await settle("string", fsp.readFile(file, "utf8"));
  await settle("file URL", fsp.readFile(pathToFileURL(file), "utf8"));
  await settle("bytes", fsp.readFile(new TextEncoder().encode(file), "utf8"));
  await settle("http URL", fsp.readFile(new URL("http://example.com/a.txt"), "utf8"));
  for (const value of [42, null, true, {}, []]) {
    await settle(`invalid ${typeof value}`, fsp.readFile(value));
  }
  await settle("copy src", fsp.copyFile(42, path.join(dir, "b.txt")));
  await settle("copy dest", fsp.copyFile(file, 42));
  await settle("rename old", fsp.rename(42, path.join(dir, "c.txt")));
  await settle("rename new", fsp.rename(file, 42));
  // Node validates the paths in argument order, and each check covers both
  // the type and the null byte, so the source's null-byte error comes
  // before a later destination's type error.
  await settle("copy null src dest bad", fsp.copyFile("a\0b", 42));
  await settle("copy null src", fsp.copyFile("a\0b", path.join(dir, "d.txt")));
  await settle("rename null old", fsp.rename("a\0b", 42));
  await settle("copy null dest", fsp.copyFile(file, "a\0b"));
  // Null and undefined literals are untyped path values in either position.
  await settle("copy null dest value", fsp.copyFile(file, null));
  await settle("copy null both", fsp.copyFile(null, null));
  await settle("copy undefined dest", fsp.copyFile(file, undefined));
  await settle("copy undefined src", fsp.copyFile(undefined, file));
  await settle("rename null dest value", fsp.rename(file, null));
  await settle("rename null both", fsp.rename(null, null));
  await settle("rename undefined dest", fsp.rename(file, undefined));
  await settle("rename undefined src", fsp.rename(undefined, file));
  await settle("helper read number", readThroughHelper(42));
  await settle("helper read null", readThroughHelper(null));
  await settle("helper copy src number", copyThroughHelper(42, file));
  await settle("helper copy dest number", copyThroughHelper(file, 42));
  await settle("helper rename old number", renameThroughHelper(42, file));
  await settle("helper rename new number", renameThroughHelper(file, 42));
  await settle("mkdir", fsp.mkdir(42));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("done");
}

main();
