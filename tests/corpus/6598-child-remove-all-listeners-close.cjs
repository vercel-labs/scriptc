// ChildProcess EventEmitter semantics under the checked-dynamic dispatch:
// removing listeners never affects an event already being dispatched (Node
// emits to a snapshot, so a listener that removes the rest, or all, does not
// stop the ones already running), while removing them BEFORE the event means
// the event runs nothing. Covers removeAllListeners('close') inside a 'close'
// handler, inside an 'exit' handler while 'close' is still to come, with no
// argument (all events), once() wrappers, and listenerCount afterwards.
const cp = require("node:child_process");

// A child that exits at once: the program spawns itself in a mode that ends
// the process immediately, so process.execPath works under Node and under the
// compiled binary on every platform.
if (process.argv.includes("--child-mode")) process.exit(0);
const spawnChild = () => cp.spawn(process.execPath, ["--child-mode"]);
const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function removalDuringClose() {
  const child = spawnChild();
  const seen = [];
  child.on("close", () => {
    seen.push("first");
    child.removeAllListeners("close");
  });
  child.on("close", () => seen.push("second"));
  child.on("close", () => seen.push("count:" + child.listenerCount("close")));
  await new Promise((resolve) => child.on("close", resolve));
  console.log("during", seen.join(","));
}

async function removalInExit() {
  const child = spawnChild();
  const seen = [];
  child.on("exit", () => {
    seen.push("exit");
    child.removeAllListeners("close");
  });
  child.on("close", () => seen.push("close"));
  await new Promise((resolve) => child.on("exit", resolve));
  await after(200);
  console.log("before", seen.join(","), "count:" + child.listenerCount("close"));
}

async function noArgumentRemoval() {
  const child = spawnChild();
  const seen = [];
  await new Promise((resolve) => {
    child.on("exit", () => {
      seen.push("exit");
      child.removeAllListeners();
      seen.push("counts:" + child.listenerCount("exit") + "," + child.listenerCount("close"));
      resolve();
    });
  });
  await after(200);
  console.log("all", seen.join(","));
}

async function onceDuringClose() {
  const child = spawnChild();
  const seen = [];
  child.once("close", () => {
    seen.push("once");
    child.removeAllListeners("close");
  });
  child.on("close", () => seen.push("plain"));
  await new Promise((resolve) => child.on("close", resolve));
  console.log("once", seen.join(","), "count:" + child.listenerCount("close"));
}

(async () => {
  await removalDuringClose();
  await removalInExit();
  await noArgumentRemoval();
  await onceDuringClose();
  console.log("done");
})();
