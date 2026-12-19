// @exit: 1
// A closed-channel send's asynchronous 'error' resolves the child's 'error'
// listeners at emit time. Removing the last one after the send means no
// listener hears it: Node throws the ERR_IPC_CHANNEL_CLOSED as uncaught.
import { spawn } from "node:child_process";

const child = spawn("node", ["-e", "setTimeout(() => {}, 3000)"], {
  stdio: ["ignore", "pipe", "pipe", "ipc"],
});

child.on("spawn", () => {
  child.disconnect();
  const removed = () => console.log("removed heard it");
  child.on("error", removed);
  console.log("send", child.send({ stop: 1 }));
  child.off("error", removed);
  child.on("exit", () => console.log("child exit"));
  child.kill();
});
