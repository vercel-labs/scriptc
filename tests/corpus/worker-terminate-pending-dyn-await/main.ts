// A Worker suspended on a checked-dynamic (unknown) promise when the main
// thread terminates it: the shutdown resumes the body without settling the
// promise, and the dynamic await's extraction must take the termination
// sentinel and unwind like every other await, not trap.
import { Worker, isMainThread, parentPort } from "node:worker_threads";

async function hold(): Promise<void> {
  const pending: unknown = new Promise<void>(() => {});
  await pending;
}

if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url));
  worker.on("message", (message: string) => {
    console.log("message", message);
    // Node resolves terminate() with 0 or 1 from run to run; the worker's
    // termination is the assertion here, not that value.
    worker.terminate().then(() => console.log("terminated"));
  });
} else {
  void hold();
  parentPort!.postMessage("ready");
}
