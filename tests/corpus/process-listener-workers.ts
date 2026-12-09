// process.listeners/listenerCount/removeAllListeners from a worker thread
// while the main thread holds a signal listener: the APIs read only the
// worker's own registries, never the main thread's process-global signal
// registry (a concurrent registration or dispatch there must not be touched).
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { fileURLToPath } from "node:url";

if (isMainThread) {
  const onSignal = (): void => {};
  process.on("SIGUSR2", onSignal);
  const worker = new Worker(fileURLToPath(import.meta.url));
  worker.on("message", (message: number) => console.log("worker first", message));
  worker.on("exit", () => {
    console.log("main count", process.listenerCount("SIGUSR2"));
    process.removeAllListeners("SIGUSR2");
  });
} else {
  let first = -1;
  for (let i = 0; i < 500; i++) {
    const count = process.listenerCount("SIGUSR2");
    if (i === 0) first = count;
    process.listeners("SIGUSR2");
    process.removeAllListeners("SIGUSR2");
  }
  parentPort!.postMessage(first);
}
