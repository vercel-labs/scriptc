// A throwing Utf8Stream option getter ends the construction with that same
// error: nothing the constructor has not opened is closed (a supplied fd
// stays open), and no later getter runs. The options are read in Node's
// destructuring order. Node is the oracle.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scr-u8ge-"));
const file = path.join(dir, "f.txt");
fs.writeFileSync(file, "x");
const fd = fs.openSync(file, "r");
const error = Object.assign(new Error("getter"), { code: "EGET" });

try {
  new fs.Utf8Stream({ fd, get mode() { throw error; } });
  console.log("fd identity no-throw");
} catch (thrown) {
  console.log("fd identity", thrown === error, thrown.code, thrown.message);
}
try {
  fs.fstatSync(fd);
  console.log("fd open");
} catch (thrown) {
  console.log("fd closed", thrown.code);
}

let laterRan = false;
try {
  new fs.Utf8Stream({ get append() { throw error; }, get mode() { laterRan = true; return 0o600; } });
  console.log("append no-throw");
} catch (thrown) {
  console.log("append", thrown === error, thrown.code, "later", laterRan);
}

// Destructuring runs before validation, so a getter that throws after an
// invalid numeric answer still supplies the error, and it runs once.
let modeReads = 0;
try {
  new fs.Utf8Stream({ fd, minLength: 1.5, get mode() { modeReads++; throw error; } });
  console.log("mixed no-throw");
} catch (thrown) {
  console.log("mixed", thrown === error, thrown.code, "modeReads", modeReads);
}

const reads = [];
const recorded = {};
for (const key of ["fd", "dest", "minLength", "maxLength", "periodicFlush", "sync", "append", "mkdir", "fsync", "contentMode", "mode"]) {
  Object.defineProperty(recorded, key, {
    get() {
      reads.push(key);
      return undefined;
    },
    enumerable: true,
  });
}
try {
  new fs.Utf8Stream(recorded);
} catch (thrown) {
  console.log("order throws", thrown.code);
}
console.log("order", reads.join(","));
fs.fstatSync(fd);
fs.closeSync(fd);
fs.rmSync(dir, { recursive: true, force: true });
