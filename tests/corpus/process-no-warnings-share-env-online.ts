// @env: NODE_NO_WARNINGS=1
// @normalize-pid
// A SHARE_ENV worker reads NODE_NO_WARNINGS when its thread starts, before its
// parent's 'online' handler runs, so deleting the variable there leaves the
// worker's default report out.
import { SHARE_ENV, Worker, isMainThread, parentPort } from "node:worker_threads";

if (isMainThread) {
  const worker = new Worker(new URL(import.meta.url), { env: SHARE_ENV });
  worker.on("online", () => {
    delete process.env.NODE_NO_WARNINGS;
    console.log("parent deleted", process.env.NODE_NO_WARNINGS);
    worker.postMessage("go");
  });
  worker.on("message", (message: unknown) => console.log(message));
  worker.on("exit", (code: number) => console.log("worker exit", code));
} else {
  parentPort!.once("message", () => {
    parentPort!.postMessage(
      `worker count ${process.listenerCount("warning")} env ${process.env.NODE_NO_WARNINGS}`,
    );
    process.emitWarning("worker warning", "CustomWarning");
    parentPort!.postMessage("done");
    parentPort!.close();
  });
}
