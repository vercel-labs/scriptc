// The untyped-JS path to fs.Utf8Stream[Symbol.dispose]: a plain script
// reaches the method through the runtime handle, so the direct call, `using`
// at scope exit and the post-dispose errors must match Node without type
// information. The disposer runs the receiver's own `destroy`, and an
// asynchronous stream waits for 'ready' before it closes.
import fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = fs.mkdtempSync(join(tmpdir(), "scr-utf8-stream-dispose-js-"));
const file = join(dir, "out.log");
const gone = join(dir, "gone.log");

const s = new fs.Utf8Stream({ dest: file, sync: true });
s.write("kept");
console.log("dispose", typeof s[Symbol.dispose], JSON.stringify(s[Symbol.dispose].name));
console.log("call", s[Symbol.dispose]());
console.log("content", JSON.stringify(fs.readFileSync(file, "utf8")));
for (const [label, run] of [
  ["write", () => s.write("later")],
  ["flushSync", () => s.flushSync()],
]) {
  try {
    run();
    console.log(label, "ok");
  } catch (err) {
    console.log(label, err.name, err.code, err.message);
  }
}
const borrowed = { destroy: () => 42 };
console.log("borrowed", s[Symbol.dispose].call(borrowed));

const array = [];
let arrayCalls = 0;
array.destroy = () => ++arrayCalls;
console.log("array receiver", s[Symbol.dispose].call(array), arrayCalls);
let functionCalls = 0;
const callable = () => {};
callable.destroy = () => {
  functionCalls++;
};
console.log("function receiver", s[Symbol.dispose].call(callable), functionCalls);

let leaked = null;
{
  using buffered = new fs.Utf8Stream({ dest: gone, minLength: 1000, sync: true });
  buffered.write("dropped");
  leaked = buffered;
}
try {
  leaked.write("later");
  console.log("after scope ok");
} catch (err) {
  console.log("after scope", err.name, err.code, err.message);
}
const ordered = new fs.Utf8Stream({ dest: join(dir, "ordered.log") });
const order = [];
const orderedClosed = new Promise((resolve) =>
  ordered.on("close", () => {
    order.push("close");
    resolve();
  }),
);
ordered.on("ready", () => order.push("before:" + ordered.write("a")));
ordered[Symbol.dispose]();
ordered.on("ready", () => {
  try {
    ordered.write("b");
    order.push("after:ok");
  } catch (err) {
    order.push("after:" + err.code);
  }
});
const missing = new fs.Utf8Stream({ dest: join(dir, "no-such-dir", "out.log") });
const missingEvents = [];
const missingClosed = new Promise((resolve) => {
  missing.on("ready", () => missingEvents.push("ready"));
  missing.on("error", (err) => {
    missingEvents.push("error:" + err.code);
    setImmediate(resolve);
  });
  missing.on("close", () => missingEvents.push("close"));
});
missing[Symbol.dispose]();
orderedClosed
  .then(() => {
    console.log("ordered events", order.join(","));
    return missingClosed;
  })
  .then(() => {
    console.log("missing events", missingEvents.length, missingEvents.slice().sort().join(",") || "<none>", missing.fd, missing.writing);
    fs.rmSync(dir, { recursive: true, force: true });
  });
