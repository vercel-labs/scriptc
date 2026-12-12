// readFileSync, writeFileSync and appendFileSync with a file descriptor passed
// through an untyped value: Node asks isFd first, so the value decides at run time.
const fs = require("fs");
const id = (v) => v;
function shape(label, fn) {
  try {
    const r = fn();
    console.log(
      label,
      "ok",
      r instanceof Uint8Array ? "bytes:" + Buffer.from(r).toString("hex") : JSON.stringify(r),
    );
  } catch (e) {
    console.log(label, "throw", e.name, e.code, JSON.stringify(e.message));
  }
}

const file = "t17-fd-" + process.pid + ".bin";
fs.writeFileSync(file, "abcdef");
let fd = fs.openSync(file, "r");
shape("read bytes", () => fs.readFileSync(id(fd)).length);
shape("read utf8", () => fs.readFileSync(id(fd), "utf8"));
shape("read at end", () => fs.readFileSync(id(fd), "utf8"));
fs.closeSync(fd);
for (const encoding of ["base64", "UTF8", "", "buffer", "nope"]) {
  fd = fs.openSync(file, "r");
  shape(`read ${encoding}`, () => fs.readFileSync(id(fd), encoding));
  fs.closeSync(fd);
}
function withFd(fn) {
  const f = fs.openSync(file, "r");
  try {
    return fn(f);
  } finally {
    fs.closeSync(f);
  }
}
shape("read record", () => withFd((f) => fs.readFileSync(id(f), { encoding: "utf8", flag: "w" })));
shape("read flag only", () => withFd((f) => fs.readFileSync(id(f), { flag: 123 }).length));
shape("read other key", () => withFd((f) => fs.readFileSync(id(f), { other: 1 }).length));
shape("read null options", () => withFd((f) => fs.readFileSync(id(f), null).length));
shape("read signal null", () => withFd((f) => fs.readFileSync(id(f), { signal: null })));
shape("read number options", () => withFd((f) => fs.readFileSync(id(f), 5)));
for (const n of [-1, 999999, 3.5, -2147483648, 2147483648, NaN, Infinity])
  shape(`read ${String(n)}`, () => fs.readFileSync(id(n), "utf8"));
shape("read -1 UTF8", () => fs.readFileSync(id(-1), "UTF8"));
shape("read -1 empty encoding", () => fs.readFileSync(id(-1), ""));
shape("read 999999 UTF8", () => fs.readFileSync(id(999999), "UTF8"));
shape("read 999999 base64", () => fs.readFileSync(id(999999), "base64"));
shape("read bigint", () => fs.readFileSync(id(1n)));
shape("read 3.5 number options", () => fs.readFileSync(id(3.5), 5));
shape("read 3.5 bogus encoding", () => fs.readFileSync(id(3.5), "nope"));
shape("read dataview path", () => fs.readFileSync(id(new DataView(new ArrayBuffer(4)))));
const closed = fs.openSync(file, "r");
fs.closeSync(closed);
shape("read closed", () => fs.readFileSync(id(closed)));
shape("read closed bogus encoding", () => fs.readFileSync(id(closed), "nope"));

const writtenFile = "t17-fdw-" + process.pid + ".bin";
const wfd = fs.openSync(writtenFile, "w+");
shape("write string", () => fs.writeFileSync(id(wfd), "ab"));
shape("write bytes", () => fs.writeFileSync(id(wfd), Buffer.from([0x43, 0x00, 0x44])));
shape("write view", () => fs.writeFileSync(id(wfd), new Uint8Array([65, 66, 67]).subarray(1)));
shape("write number data", () => fs.writeFileSync(id(wfd), 42));
shape("write utf8 option", () => fs.writeFileSync(id(wfd), "e", "utf8"));
fs.closeSync(wfd);
console.log("written", fs.readFileSync(writtenFile).toString("hex"));
shape("write -1", () => fs.writeFileSync(id(-1), "x"));
shape("write 3.5", () => fs.writeFileSync(id(3.5), "x"));
shape("write closed empty", () => fs.writeFileSync(id(closed), ""));
shape("write closed", () => fs.writeFileSync(id(closed), "x"));

const appendedFile = "t17-fda-" + process.pid + ".bin";
fs.writeFileSync(appendedFile, "1");
const afd = fs.openSync(appendedFile, "r+");
shape("append string", () => fs.appendFileSync(id(afd), "2"));
shape("append bytes", () => fs.appendFileSync(id(afd), Buffer.from("3")));
shape("append bogus data", () => fs.appendFileSync(id(afd), false));
fs.closeSync(afd);
console.log("appended", fs.readFileSync(appendedFile, "utf8"));
shape("append -1", () => fs.appendFileSync(id(-1), "x"));

let conversions = 0;
const counting = {
  valueOf() {
    conversions++;
    return 3;
  },
};
shape("read converting object", () => fs.readFileSync(id(counting), "utf8"));
console.log("conversions", conversions);

for (const name of [file, writtenFile, appendedFile]) fs.unlinkSync(name);
console.log("done");
