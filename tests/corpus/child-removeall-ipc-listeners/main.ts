// ChildProcess extends EventEmitter: removeAllListeners() — with no
// argument and with "message" — must drop the channel-backed IPC listeners
// too, not only the four lifecycle lists. A message that arrives after the
// removal must not run a removed callback.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const worker = fileURLToPath(new URL(`./worker.${extension}`, import.meta.url));

function child(): import("node:child_process").ChildProcess {
  return fork(worker, [], { stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [] });
}

function run(label: string, remove: (c: import("node:child_process").ChildProcess) => void): void {
  const c = child();
  let fired = false;
  c.on("message", () => {
    fired = true;
    console.log(label, "message fired");
  });
  remove(c);
  console.log(label, "count", c.listenerCount("message"));
  c.on("exit", (code) => console.log(label, "exit", code, "fired", fired));
}

run("all", (c) => c.removeAllListeners());
run("named", (c) => c.removeAllListeners("message"));
