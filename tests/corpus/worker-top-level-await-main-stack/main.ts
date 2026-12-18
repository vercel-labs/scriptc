// A Worker's module has a top-level await, so its evaluation is an async
// module initializer: the deep work in its synchronous prefix runs on the
// worker thread's stack, which matches Node's default worker stack.
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { down } from "./deep.ts";

if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url));
  worker.on("message", (text: string) => console.log("worker", text));
  worker.on("exit", (code: number) => console.log("exit", code));
} else {
  const value = down(2000);
  await Promise.resolve();
  parentPort!.postMessage(`ok ${value}`);
}
