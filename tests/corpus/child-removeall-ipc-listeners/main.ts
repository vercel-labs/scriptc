// ChildProcess extends EventEmitter: removeAllListeners() — with no
// argument and with "message" — must drop the channel-backed IPC listeners
// too, not only the four lifecycle lists. A message that arrives after the
// removal must not run a removed callback. The scenarios run one after the
// other so their exit logs cannot interleave.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const worker = fileURLToPath(new URL(`./worker.${extension}`, import.meta.url));

function child(): import("node:child_process").ChildProcess {
  return fork(worker, [], { stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [] });
}

function run(
  label: string,
  remove: (c: import("node:child_process").ChildProcess) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const c = child();
    let fired = false;
    c.on("message", () => {
      fired = true;
      console.log(label, "message fired");
    });
    remove(c);
    console.log(label, "count", c.listenerCount("message"));
    c.on("exit", (code) => {
      console.log(label, "exit", code, "fired", fired);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  await run("all", (c) => c.removeAllListeners());
  await run("named", (c) => c.removeAllListeners("message"));
}

void main();
