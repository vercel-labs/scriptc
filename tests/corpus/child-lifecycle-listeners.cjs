// Node's ChildProcess answers EventEmitter's removal and count over its
// lifecycle listeners: removeAllListeners with no argument clears every
// event, a string names one (an unknown name or a non-string argument is a
// no-op), the call answers the child; listenerCount answers the event's
// listeners and 0 for an unknown name or a non-string argument.
const cp = require("node:child_process");

function child() {
  return cp.spawn("sh", ["-c", "sleep 0.2"], { stdio: "ignore" });
}
function show(label, result, target) {
  console.log(
    label,
    result === target ? "child" : JSON.stringify(result),
    target.listenerCount("exit"),
    target.listenerCount("close"),
  );
}
{
  const c = child();
  c.on("exit", () => {});
  c.on("close", () => {});
  show("all", c.removeAllListeners(), c);
}
{
  const c = child();
  c.on("exit", () => {});
  c.on("close", () => {});
  show("named", c.removeAllListeners("exit"), c);
}
{
  const c = child();
  c.on("exit", () => {});
  c.on("close", () => {});
  show("unknown", c.removeAllListeners("nope"), c);
}
{
  const c = child();
  c.on("exit", () => {});
  c.on("close", () => {});
  show("number", c.removeAllListeners(5), c);
}
{
  const c = child();
  c.on("exit", () => {});
  c.on("close", () => {});
  show("undefined", c.removeAllListeners(undefined), c);
}
{
  const c = child();
  c.on("spawn", () => {});
  c.removeAllListeners("spawn");
  console.log("spawn", c.listenerCount("spawn"));
}
{
  const c = child();
  const exitFn = () => {};
  c.on("exit", exitFn);
  c.on("close", exitFn);
  console.log(
    "counts",
    c.listenerCount("exit"),
    c.listenerCount("close"),
    c.listenerCount("nope"),
    c.listenerCount(),
    c.listenerCount(5),
    c.listenerCount(null),
    c.listenerCount(undefined),
    c.listenerCount("exit", exitFn),
  );
}
