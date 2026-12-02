// A data listener on a checked-dynamic stream: the stream crosses into an
// untyped slot, and its 'data' listener goes through the runtime's fixed3
// thunk, which calls the fire function through a generic pointer type.
const { createReadStream, mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

function readAll(stream) {
  return new Promise((resolve, reject) => {
    let total = 0;
    stream.on("error", reject);
    stream.on("data", (chunk) => {
      total += chunk.length;
    });
    stream.on("end", () => resolve(total));
  });
}

(async () => {
  const dir = mkdtempSync(join(tmpdir(), "scr-dyn-read-"));
  writeFileSync(join(dir, "f.txt"), "hello");
  console.log("dyn", await readAll(createReadStream(join(dir, "f.txt"))));
  rmSync(dir, { recursive: true });
})();
