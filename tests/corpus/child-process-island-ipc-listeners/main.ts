// @requires-libnode
// A forked child that loads a Node island owns two 'message'/'disconnect'
// registries after the hand-off: the compiled program's listeners stay in
// the runtime's channel registry, island code registers on Node's process.
// listenerCount/listeners must answer both, and removeAllListeners must
// clear both (removing the native listeners lets the channel unref, so the
// child can exit).
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const child = fork(
  fileURLToPath(new URL(`./child.${extension}`, import.meta.url)),
  [],
  { stdio: ["ignore", "inherit", "inherit", "ipc"] },
);
const timer = setTimeout(() => {
  console.log("timeout");
  child.kill();
}, 5000);
child.on("exit", (code) => {
  clearTimeout(timer);
  console.log("exited", code);
});
