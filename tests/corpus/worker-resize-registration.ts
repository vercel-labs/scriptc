// A worker that registers a 'resize' listener on its process.stdout value and
// exits must release that registration with the thread. Five sequential
// workers; the sanitized lane's RC audit is the leak check.
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (isMainThread) {
  let started = 0;
  let done = 0;
  const next = (): void => {
    if (started === 5) return;
    started++;
    const worker = new Worker(new URL(import.meta.url));
    worker.on("message", () => {});
    worker.on("exit", (code: number) => {
      done++;
      console.log("worker", done, code);
      if (done === 5) console.log("done");
      else next();
    });
  };
  next();
} else {
  process.stdout.on("resize", () => {});
  parentPort!.postMessage("registered");
}
