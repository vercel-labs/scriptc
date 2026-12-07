// process.listeners/listenerCount/removeAllListeners see the IPC channel's
// 'message'/'disconnect' listeners; removing them all unrefs the channel so
// the child exits, as in Node.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const child = fork(
  fileURLToPath(new URL("./child.js", import.meta.url)),
  [],
  { stdio: ["ignore", "inherit", "inherit", "ipc"] },
);
const timer = setTimeout(() => {
  console.log("timeout");
  child.kill();
}, 3000);
child.on("exit", (code) => {
  clearTimeout(timer);
  console.log("exited", code);
});
