import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scriptc-too-large-"));
const file = path.join(dir, "big.bin");
const fd = fs.openSync(file, "w");
fs.ftruncateSync(fd, 2 ** 31);
fs.closeSync(fd);

function show(label, e) {
  console.log(label, e.name, e.code, e instanceof RangeError, e.message);
}

function probe(label, read) {
  try {
    console.log(label, "read", read().length);
  } catch (e) {
    show(label, e);
  }
}

probe("sync", () => fs.readFileSync(file));
probe("sync latin1", () => fs.readFileSync(file, { encoding: "latin1" }));
probe("sync UTF8", () => fs.readFileSync(file, "UTF8"));
probe("sync buffer option", () => fs.readFileSync(file, { buffer: Buffer.alloc(1) }));
probe("sync fd UTF8", () => {
  const open = fs.openSync(file, "r");
  try {
    return fs.readFileSync(open, "UTF8");
  } finally {
    fs.closeSync(open);
  }
});
const open = fs.openSync(file, "r");
probe("sync fd", () => fs.readFileSync(open));
fs.closeSync(open);
await new Promise((resolve) => {
  fs.readFile(file, "utf8", (e, s) => {
    if (e) show("readFile utf8", e);
    else console.log("readFile utf8 read", s.length);
    resolve();
  });
});
await fs.promises.readFile(file, "utf8").then(
  (s) => console.log("promises utf8 read", s.length),
  (e) => show("promises utf8", e),
);
await fs.promises.open(file, "r").then(async (handle) => {
  await handle
    .readFile()
    .then(
      (b) => console.log("handle read", b.length),
      (e) => show("handle", e),
    );
  await handle.close();
});
probe("sync fd eof utf8", () => {
  const open = fs.openSync(file, "a+");
  fs.writeSync(open, Buffer.from("x"), 0, 1, null);
  try {
    return fs.readFileSync(open, "utf8");
  } finally {
    fs.closeSync(open);
  }
});
probe("sync fd eof UTF8", () => {
  const open = fs.openSync(file, "a+");
  fs.writeSync(open, Buffer.from("x"), 0, 1, null);
  try {
    return fs.readFileSync(open, "UTF8");
  } finally {
    fs.closeSync(open);
  }
});
fs.unlinkSync(file);
fs.rmdirSync(dir);
