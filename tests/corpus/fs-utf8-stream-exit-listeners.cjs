// fs.Utf8Stream keeps its listeners until the process has no JavaScript
// left to run: a synchronous write from a process 'exit' listener still
// reaches the stream's 'write' listeners, as Node's does. The stream and
// its listeners live entirely in the function scope, so nothing else in
// the module keeps a reference that would otherwise reorder the exit
// hooks.
(function () {
  const fs = require("node:fs");
  const { join } = require("node:path");
  const { tmpdir } = require("node:os");
  const dir = fs.mkdtempSync(join(tmpdir(), "scr-utf8-stream-exit-"));
  const file = join(dir, "out.log");
  const events = [];
  const s = new fs.Utf8Stream({ dest: file, sync: true });
  s.on("write", (n) => events.push("write:" + n));
  s.write("hi");
  process.on("exit", () => {
    const accepted = s.write("bye");
    console.log("exit", accepted, events.join(","), JSON.stringify(fs.readFileSync(file, "utf8")));
    fs.rmSync(dir, { recursive: true });
  });
})();
