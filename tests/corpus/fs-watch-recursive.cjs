// recursive: true watches the directory subtree; the entry name a listener
// sees is the path relative to the watched root, as Node reports it (only the
// written file is reported: a macOS FSEvents stream can replay the directory
// and the new subdirectory as earlier events just after the watch starts).
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const dir = fs.mkdtempSync(join(tmpdir(), "scr-watch-rec-"));
fs.mkdirSync(join(dir, "sub"));
const w = fs.watch(dir, { recursive: true }, (eventType, filename) => {
  if (filename === null || !filename.endsWith("a.txt")) return;
  console.log("change", eventType, typeof filename, filename);
  w.close();
});
w.on("close", () => {
  console.log("closed");
  fs.rmSync(dir, { recursive: true });
});
setTimeout(() => fs.writeFileSync(join(dir, "sub", "a.txt"), "x"), 50);
