import { Worker, isMainThread, parentPort, workerData, MessageChannel, receiveMessageOnPort } from "node:worker_threads";

// A port whose receiver has finished closing drops what another thread posts
// afterwards, even while that thread has not processed its own close notice:
// the closed port's queue does not grow past what was queued before the close.
const show = (result) => (result === undefined ? "none" : "message=" + JSON.stringify(result.message).slice(0, 24));

if (isMainThread) {
  const flag = new Int32Array(new SharedArrayBuffer(8));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL(import.meta.url), { workerData: flag });
  worker.postMessage(port2, [port2]);
  port1.close();
  const before = process.memoryUsage().rss;
  setTimeout(() => {
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
  }, 10);
  worker.once("message", (done) => {
    const growth = process.memoryUsage().rss - before;
    console.log("done", done, "readable", show(receiveMessageOnPort(port1)));
    console.log("bounded", growth < 512 * 1024 * 1024, "growth under 512 MiB:", growth < 512 * 1024 * 1024);
    worker.terminate();
  });
} else {
  parentPort.once("message", (port) => {
    /* The worker keeps its loop blocked, so the close notice waits while it
     * posts: the receiver has already finished closing. */
    Atomics.wait(workerData, 0, 0);
    const payload = "x".repeat(8192);
    for (let i = 0; i < 100000; i++) port.postMessage({ i, payload });
    parentPort.postMessage("done");
  });
}
