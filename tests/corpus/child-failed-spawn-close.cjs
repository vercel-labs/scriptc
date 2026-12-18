// A failed spawn's 'close' follows its 'error' even when another child's
// captured stdout has already closed: the husk pipes end on a later tick,
// and the loop must still deliver the close before it exits.
const cp = require("node:child_process");

const first = cp.spawn("sh", ["-c", "printf x"], { stdio: ["ignore", "pipe", "pipe"] });
let text = "";
first.stdout.setEncoding("utf8");
first.stdout.on("data", (chunk) => {
  text += chunk;
});
first.once("close", (code) => {
  const events = [];
  const failed = cp.spawn("definitely-not-a-binary-failed-close", [], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  failed.once("error", (error) => {
    events.push(`error:${error.code}`);
  });
  failed.once("close", (code2, signal) => {
    events.push(`close:${code2}:${signal}`);
    console.log("first", JSON.stringify(text), code);
    console.log("failed", events.join(","));
  });
});
