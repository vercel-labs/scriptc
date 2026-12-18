// An exit callback may register an 'error' handler for the closed-channel
// error its own send queues: Node resolves the listeners when the queued send
// is emitted, so the handler added in the callback still hears it, and nothing
// is left uncaught.
import { spawn } from "node:child_process";

const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 10);"], {
  stdio: ["ignore", "inherit", "inherit", "ipc"],
});

let sawError = false;
child.on("exit", () => {
  // The channel is closing with the child: this send's completion is a queued
  // closed-channel error, which must reach the handler registered right here.
  child.on("error", (error: Error) => {
    sawError = true;
    console.log("error heard", typeof error.message === "string");
  });
  child.send({ ping: true });
});
child.on("close", () => {
  console.log("close", sawError);
});
