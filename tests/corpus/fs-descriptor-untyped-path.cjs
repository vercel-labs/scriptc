// readFileSync, writeFileSync and appendFileSync with a file descriptor passed
// through an untyped value: Node asks isFd first, so the value decides between
// the descriptor form and the path form at run time. The descriptor stays
// open, the write lands at its current offset, and the options ladder runs
// before the descriptor is touched.
const fs = require("fs");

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
const id = (v) => v;

const file = "t17-fd-" + process.pid + ".bin";
fs.writeFileSync(file, "abcdef");

console.log("-- read");
let fd = fs.openSync(file, "r");
shape("read bytes", () => fs.readFileSync(id(fd)).length);
shape("read utf8", () => fs.readFileSync(id(fd), "utf8"));
shape("read at end", () => fs.readFileSync(id(fd), "utf8"));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read base64", () => fs.readFileSync(id(fd), "base64"));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read UTF8", () => fs.readFileSync(id(fd), "UTF8"));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read empty encoding", () => fs.readFileSync(id(fd), "").length);
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read buffer encoding", () => fs.readFileSync(id(fd), "buffer"));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read bogus encoding", () => fs.readFileSync(id(fd), "nope"));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read record", () => fs.readFileSync(id(fd), { encoding: "utf8", flag: "w" }));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read flag only", () => fs.readFileSync(id(fd), { flag: 123 }).length);
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read other key", () => fs.readFileSync(id(fd), { other: 1 }).length);
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read null options", () => fs.readFileSync(id(fd), null).length);
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read signal null", () => fs.readFileSync(id(fd), { signal: null }));
fs.closeSync(fd);
fd = fs.openSync(file, "r");
shape("read number options", () => fs.readFileSync(id(fd), 5));
fs.closeSync(fd);
shape("read 3.5 with bogus encoding", () => fs.readFileSync(id(3.5), "nope"));
shape("read 3.5 with number options", () => fs.readFileSync(id(3.5), 5));
shape("read 3.5 with null signal", () => fs.readFileSync(id(3.5), { signal: null }));
shape("read -1 utf8", () => fs.readFileSync(id(-1), "utf8"));
shape("read -1 empty encoding", () => fs.readFileSync(id(-1), ""));
shape("read -1", () => fs.readFileSync(id(-1)));
shape("read 999999 utf8", () => fs.readFileSync(id(999999), "utf8"));
shape("read 999999 record utf8", () => fs.readFileSync(id(999999), { encoding: "utf8" }));
shape("read 999999", () => fs.readFileSync(id(999999)));
shape("read 999999 base64", () => fs.readFileSync(id(999999), "base64"));
shape("read 999999 bogus encoding", () => fs.readFileSync(id(999999), "nope"));
shape("read -1 UTF8", () => fs.readFileSync(id(-1), "UTF8"));
shape("read -1 UTF-8", () => fs.readFileSync(id(-1), "UTF-8"));
shape("read 999999 UTF8", () => fs.readFileSync(id(999999), "UTF8"));
shape("read 999999 Utf8", () => fs.readFileSync(id(999999), "Utf8"));
shape("read 999999 utf-8", () => fs.readFileSync(id(999999), "utf-8"));
shape("read -2147483648", () => fs.readFileSync(id(-2147483648)));
shape("read 2147483648", () => fs.readFileSync(id(2147483648)));
shape("read 3.5", () => fs.readFileSync(id(3.5)));
shape("read NaN", () => fs.readFileSync(id(NaN)));
shape("read Infinity", () => fs.readFileSync(id(Infinity)));
shape("read bigint", () => fs.readFileSync(id(1n)));
shape("read dataview path", () => fs.readFileSync(id(new DataView(new ArrayBuffer(4)))));
const closed = fs.openSync(file, "r");
fs.closeSync(closed);
shape("read closed", () => fs.readFileSync(id(closed)));
shape("read closed bogus encoding", () => fs.readFileSync(id(closed), "nope"));

console.log("-- write");
const writeFile = "t17-fdw-" + process.pid + ".bin";
const wfd = fs.openSync(writeFile, "w+");
shape("write string", () => fs.writeFileSync(id(wfd), "ab"));
shape("write bytes", () => fs.writeFileSync(id(wfd), Buffer.from([0x43, 0x00, 0x44])));
shape("write view", () => fs.writeFileSync(id(wfd), new Uint8Array([65, 66, 67]).subarray(1)));
shape("write dataview", () => fs.writeFileSync(id(wfd), new DataView(new Uint8Array([68]).buffer)));
shape("write number data", () => fs.writeFileSync(id(wfd), 42));
shape("write null data", () => fs.writeFileSync(id(wfd), null));
shape("write undefined data", () => fs.writeFileSync(id(wfd), undefined));
shape("write utf8 option", () => fs.writeFileSync(id(wfd), "e", "utf8"));
fs.closeSync(wfd);
console.log("written", fs.readFileSync(writeFile).toString("hex"));
shape("write -1", () => fs.writeFileSync(id(-1), "x"));
shape("write 3.5", () => fs.writeFileSync(id(3.5), "x"));
shape("write 3.5 number data", () => fs.writeFileSync(id(3.5), 42));
shape("write closed empty", () => fs.writeFileSync(id(closed), ""));
shape("write closed bytes", () => fs.writeFileSync(id(closed), new Uint8Array(0)));
shape("write closed", () => fs.writeFileSync(id(closed), "x"));

console.log("-- append");
const appendFile = "t17-fda-" + process.pid + ".bin";
fs.writeFileSync(appendFile, "1");
const afd = fs.openSync(appendFile, "r+");
shape("append string", () => fs.appendFileSync(id(afd), "2"));
shape("append bytes", () => fs.appendFileSync(id(afd), Buffer.from("3")));
shape("append bogus data", () => fs.appendFileSync(id(afd), false));
fs.closeSync(afd);
console.log("appended", fs.readFileSync(appendFile, "utf8"));
shape("append -1", () => fs.appendFileSync(id(-1), "x"));
shape("append closed empty", () => fs.appendFileSync(id(closed), ""));

console.log("-- conversions");
let conversions = 0;
const counting = {
  valueOf() {
    conversions++;
    return 3;
  },
};
shape("read converting object", () => fs.readFileSync(id(counting), "utf8"));
console.log("conversions", conversions);
shape("write converting object", () => fs.writeFileSync(id(counting), "x"));
console.log("conversions", conversions);

for (const name of [file, writeFile, appendFile]) fs.unlinkSync(name);
console.log("done");
