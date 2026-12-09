// writeFile reads options.encoding exactly twice for Buffer/view data (in
// getOptions) and once more only for a string's Buffer.from conversion.
// A stateful getter that throws on a later read than Node performs must not
// make the open truncate an existing target.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scriptc-writefile-"));
function target(name) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, "ORIGINAL");
  return file;
}
function options(throwOn) {
  let reads = 0;
  const options = {};
  Object.defineProperty(options, "encoding", {
    enumerable: true,
    get() {
      reads++;
      if (reads >= throwOn) throw new Error("encoding-getter-" + reads);
      return "utf8";
    },
  });
  return { options, reads: () => reads };
}

function view(throwOn) {
  const file = target("view-" + throwOn + ".txt");
  const o = options(throwOn);
  let thrown = null;
  try {
    fs.writeFile(file, Buffer.from("hello"), o.options, () => {});
  } catch (error) {
    thrown = error.message;
  }
  setTimeout(() => {
    console.log("view", throwOn, "thrown", thrown, "reads", o.reads(), "file", fs.readFileSync(file, "utf8"));
  }, 20);
}

function string(throwOn) {
  const file = target("string-" + throwOn + ".txt");
  const o = options(throwOn);
  let thrown = null;
  try {
    fs.writeFile(file, "hello", o.options, () => {});
  } catch (error) {
    thrown = error.message;
  }
  setTimeout(() => {
    console.log("string", throwOn, "thrown", thrown, "reads", o.reads(), "file", fs.readFileSync(file, "utf8"));
  }, 20);
}

// Node reads twice for a view: a third read is a scriptc-only read and must
// not happen. A string's third read is Node's Buffer.from read.
view(3);
string(3);
string(2);
