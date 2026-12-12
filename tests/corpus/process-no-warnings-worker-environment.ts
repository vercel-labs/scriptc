// @normalize-pid
// @env: NODE_NO_WARNINGS=0
// A worker thread reads NODE_NO_WARNINGS when it starts, from the environment
// it was created with: the worker's default report stays out while the main
// thread's still prints.
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url), { env: { NODE_NO_WARNINGS: "1" } });
  worker.on("message", (message: unknown) => console.log(message));
  worker.on("exit", (code: number) => {
    console.log("main count", process.listenerCount("warning"), "worker exit", code);
    process.emitWarning("main warning", "CustomWarning");
    setTimeout(() => console.log("done"), 5);
  });
} else {
  console.log("worker text", process.env.NODE_NO_WARNINGS, process.listenerCount("warning"));
  process.emitWarning("worker warning", "CustomWarning");
  setTimeout(() => {}, 5);
}
