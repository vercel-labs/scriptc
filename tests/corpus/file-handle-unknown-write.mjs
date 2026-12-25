// A FileHandle stored in a Map and used from untyped JavaScript: the value is
// a checked-dynamic handle, so writeFile, sync and datasync answer through the
// handle's dynamic member table. The program pins the parts of Node's contract
// a dynamic receiver can get wrong: the call answers a promise even when it
// rejects, the encoding names a codec and a falsy one keeps utf8, an aborted
// signal rejects without touching the file, and a closed handle rejects.
import { open, unlink } from "node:fs/promises";
import { readFileSync } from "node:fs";

const path = `/tmp/scriptc-file-handle-unknown-write-${process.pid}.txt`;
const handles = new Map();
const handle = await open(path, "w+", 0o600);

const bytes = () => readFileSync(path).toString("hex");
const report = async (label, pending) => {
  try {
    await pending;
    console.log(label, "resolved");
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
};

try {
  handles.set("a", handle);
  const stored = handles.get("a");
  const first = stored.writeFile("native");
  console.log("the call answered a promise:", typeof first.then === "function");
  await first;
  console.log("utf8:", bytes());
  await stored.writeFile("6e6174697665", { encoding: "hex" });
  console.log("hex:", bytes());
  await stored.writeFile("é", { encoding: "latin1" });
  console.log("latin1:", bytes());
  await stored.writeFile("c", { encoding: false });
  console.log("false encoding:", bytes());
  const proxyHex = new Proxy({ encoding: "hex" }, {});
  await stored.writeFile("70726f7879", proxyHex);
  console.log("proxy hex:", bytes());
  const proxyAborted = new Proxy({ signal: AbortSignal.abort() }, {});
  await report("proxy aborted:", stored.writeFile("zz", proxyAborted));
  await report("bad encoding:", stored.writeFile("x", { encoding: "bogus" }));
  await report("numeric encoding:", stored.writeFile("x", { encoding: 123 }));
  await report("bad options:", stored.writeFile("x", 5));
  await report("bad data:", stored.writeFile(123));
  const before = bytes();
  await report("aborted:", stored.writeFile("zz", { signal: AbortSignal.abort() }));
  console.log("the aborted write left the file unchanged:", bytes() === before);
  await stored.sync();
  await stored.datasync();
  console.log("shared fd:", stored.fd === handle.fd);
  const closing = await open(path, "a", 0o600);
  await closing.close();
  handles.set("b", closing);
  const pending = handles.get("b").writeFile("x");
  console.log("closed call answered a promise:", typeof pending.then === "function");
  await report("closed:", pending);
} finally {
  await handle.close();
  await unlink(path);
}
