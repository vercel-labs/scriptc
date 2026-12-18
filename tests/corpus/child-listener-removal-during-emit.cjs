// Node's emissions deliver to the listener list they began with: a listener
// that clears the registry (removeAllListeners included) from its callback
// still reaches every sibling the emission started with. The rows run one
// after another so their output order is fixed.
const cp = require("node:child_process");

function spawnChild() {
  return cp.spawn("sh", ["-c", "sleep 0.05"], { stdio: "ignore" });
}

function closeAll(next) {
  const c = spawnChild();
  const seen = [];
  c.on("close", () => {
    seen.push("a");
    c.removeAllListeners("close");
  });
  c.on("close", () => {
    seen.push("b");
  });
  c.on("close", () => {
    console.log("close-all", seen.join(","), c.listenerCount("close"));
    next();
  });
}

function closeOnce(next) {
  const c = spawnChild();
  const seen = [];
  c.on("close", () => {
    seen.push("a");
    c.removeAllListeners();
  });
  c.once("close", () => {
    seen.push("once");
  });
  c.on("close", () => {
    console.log("close-once", seen.join(","), c.listenerCount("close"));
    next();
  });
}

function exitAll(next) {
  const c = spawnChild();
  const seen = [];
  c.on("exit", () => {
    seen.push("e1");
    c.removeAllListeners();
  });
  c.on("exit", () => {
    seen.push("e2");
  });
  c.on("exit", () => {
    console.log("exit-all", seen.join(","), c.listenerCount("exit"));
    next();
  });
}

function errorAll(next) {
  const c = cp.spawn("definitely-not-a-binary-listener-emit", [], { stdio: "ignore" });
  const seen = [];
  c.on("error", () => {
    seen.push("a");
    c.removeAllListeners("error");
  });
  c.on("error", () => {
    console.log("error-all", seen.join(","), c.listenerCount("error"));
    next();
  });
}

closeAll(() => closeOnce(() => exitAll(() => errorAll(() => {}))));
