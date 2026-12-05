// A stored writeFileSync reads its options before opening the target: a getter
// that throws on options.flag or options.mode fails the call with the target's
// contents intact, as it does when the member is called directly.
"use strict";
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const writeFileSync = fs.writeFileSync;
const dir = fs.mkdtempSync(join(tmpdir(), "scr-writefile-options-"));
const file = join(dir, "a.txt");

const attempt = (label, options) => {
  try {
    writeFileSync(file, "new", options);
    console.log(label, "ok");
  } catch (err) {
    console.log(label, "threw", err.message);
  }
};

fs.writeFileSync(file, "keep me");
attempt("flag", {
  get flag() {
    throw new Error("flag boom");
  },
});
console.log("after flag", JSON.stringify(fs.readFileSync(file, "utf8")));

fs.writeFileSync(file, "keep me");
attempt("mode", {
  get mode() {
    throw new Error("mode boom");
  },
});
console.log("after mode", JSON.stringify(fs.readFileSync(file, "utf8")));

fs.rmSync(dir, { recursive: true });
