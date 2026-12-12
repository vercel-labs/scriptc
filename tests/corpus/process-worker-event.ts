// process.on('worker') — Node emits the event on the nextTick the Worker
// constructor queues, so a listener runs once per created Worker after
// `new Worker(...)` returns and before that worker's 'online', with the
// instance the program holds. once auto-removes, off removes by identity,
// and the introspection members read the same registry.
import { AsyncLocalStorage } from "node:async_hooks";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const trace = new AsyncLocalStorage<string>();

if (isMainThread) {
  const order: string[] = [];
  const seen: Worker[] = [];
  const first = (worker: Worker): void => {
    seen.push(worker);
    order.push("first:" + worker.threadId);
  };
  process.on("worker", first);
  process.once("worker", (worker) => order.push("once:" + worker.threadId));
  process.on("worker", (worker) => order.push("third:" + worker.threadId));
  console.log("count", process.listenerCount("worker"), process.listeners("worker").length);
  const worker = new Worker(self);
  console.log("sync", seen.length, order.length);
  process.nextTick(() => order.push("tick"));
  worker.on("online", () => order.push("online"));
  worker.on("message", () => {
    console.log(order.join(","));
    console.log("identity", seen.length === 1 && seen[0] === worker);
    console.log("after first", process.listenerCount("worker"));
    process.off("worker", first);
    console.log("off by identity", process.listenerCount("worker"));
    const second = new Worker(self);
    second.on("online", () => {
      console.log("order", order.join(","));
      console.log("count after second", process.listenerCount("worker"));
      process.removeAllListeners("worker");
      console.log("cleared", process.listenerCount("worker"), process.listeners("worker").length);
      let context = "none";
      process.on("worker", () => {
        context = trace.getStore() ?? "none";
      });
      trace.run("creation", () => {
        const scoped = new Worker(self);
        scoped.on("online", () => {
          console.log("context", context);
          scoped.terminate();
          second.terminate();
          worker.terminate();
        });
      });
    });
  });
  worker.postMessage("done");
} else {
  parentPort!.once("message", () => parentPort!.postMessage("done"));
}
