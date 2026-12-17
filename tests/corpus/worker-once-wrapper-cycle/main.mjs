// A once wrapper saved from rawListeners("message") keeps the Worker's
// emitter alive; once the saved wrapper is released too, the exited Worker's
// view and emitter become garbage together, and the collector may free
// either first. Nothing may read the other from a free path.
import { Worker } from "node:worker_threads";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let saved;
{
  const worker = new Worker(new URL("./worker.mjs", import.meta.url));
  worker.once("message", () => worker.threadId);
  saved = worker.rawListeners("message")[0];
  await new Promise((resolve) => worker.once("exit", resolve));
}
saved = null;
for (let i = 0; i < 50000; i++) {
  globalThis.cycle = { self: null };
  globalThis.cycle.self = globalThis.cycle;
}
await sleep(10);
console.log("done");
