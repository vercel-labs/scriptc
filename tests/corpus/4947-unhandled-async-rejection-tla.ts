// @exit: 1
// A worker executable keeps fibers for its async bodies, so this async
// function's rejection reaches the ordinary spawn wrapper. While the module is
// suspended on top-level await, Node reports the unhandled rejection and
// exits 1 before the timer resumes the module.
import { Worker } from "node:worker_threads";

function spawn(): Worker {
  return new Worker(new URL("./4947-unhandled-async-rejection-tla-worker.js", import.meta.url));
}
void spawn;

console.log("before");
async function fail(): Promise<void> {
  throw new Error("unhandled async rejection");
}
void fail();
await new Promise<void>((resolve) => setTimeout(resolve, 25));
console.log("after");

export {};
