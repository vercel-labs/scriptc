// A JavaScript source watching a directory: the binding is a typed handle
// whose 'change' and 'close' listeners lower like the typed spelling's. Only
// the written entry is reported, for the same macOS root-change replay the
// typed fixture names.
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const dir = fs.mkdtempSync(join(tmpdir(), "scr-watch-js-"));
const w = fs.watch(dir, (eventType, filename) => {
  if (filename !== "a.txt") return;
  console.log("change", eventType, typeof filename, filename);
  w.close();
});
w.on("close", () => {
  console.log("closed");
  fs.rmSync(dir, { recursive: true });
});
setTimeout(() => fs.writeFileSync(join(dir, "a.txt"), "x"), 50);
