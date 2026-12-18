// A once wrapper saved from rawListeners("message") stays callable after the
// Worker exits without sending a message: calling it unregisters the last
// "message" listener and runs the original, as Node does.
import { Worker } from "node:worker_threads";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function take() {
  const worker = new Worker(new URL("./worker.mjs", import.meta.url));
  worker.once("message", (value) => console.log("message", value));
  const saved = worker.rawListeners("message")[0];
  await new Promise((resolve) => worker.once("exit", resolve));
  return saved;
}
const saved = await take();
await sleep(50);
saved();
console.log("done");
