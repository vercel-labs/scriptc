// A Utf8Stream whose open fails: the 'error' event follows the constructor,
// the stream is never closed, and its listeners close over the stream. The
// exit audit must still see every listener released.
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

function dest() {
  /* The parent directories never exist: the open fails with ENOENT. */
  return join(tmpdir(), "scr-utf8-stream-missing", "deeper", "out.log");
}

const s = new fs.Utf8Stream({ dest: dest() });
s.on("ready", () => console.log("ready"));
s.on("error", (error) => {
  console.log("error", error.code, s.fd);
});
// Keep the loop alive until the deferred open's 'error' arrives.
setTimeout(() => {}, 20);
