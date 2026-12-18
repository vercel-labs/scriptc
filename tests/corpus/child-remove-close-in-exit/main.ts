// A close listener removed from the child's own exit callback never runs:
// Node's exit callback is delivered before 'close', so the removal takes
// effect for the close the child is about to emit.
import { spawn } from "node:child_process";

const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 10);"], {
  stdio: ["ignore", "ignore", "ignore"],
});

const removed = (): void => {
  console.log("removed listener ran");
};
child.on("close", removed);
child.on("exit", () => {
  child.removeListener("close", removed);
});
child.on("close", () => {
  console.log("close", child.listenerCount("close"));
});
