// A worker thread's process emits 'worker' for the workers that thread
// creates, and the main thread's listeners never see them: each thread's
// process carries its own registry.
import {
  Worker,
  isMainThread,
  parentPort,
  threadId,
  workerData,
} from "node:worker_threads";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);

if (isMainThread) {
  const events: number[] = [];
  process.on("worker", (worker) => events.push(worker.threadId));
  const host = new Worker(self);
  host.on("message", (message: string) => {
    console.log("message", message);
  });
  host.on("exit", () => {
    console.log("main saw", events.length, "count", process.listenerCount("worker"));
  });
} else if (workerData === "leaf") {
  void threadId;
} else {
  const inner: number[] = [];
  process.on("worker", (worker) => inner.push(worker.threadId));
  const leaf = new Worker(self, { workerData: "leaf" });
  leaf.on("exit", () => {
    parentPort!.postMessage("thread " + threadId + " saw " + inner.join(","));
    parentPort!.postMessage("count " + process.listenerCount("worker"));
  });
}
