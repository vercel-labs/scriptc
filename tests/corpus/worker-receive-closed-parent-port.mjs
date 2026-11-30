import { Worker, isMainThread, parentPort, receiveMessageOnPort, workerData } from "node:worker_threads";

// A worker that closes its parentPort still reads the messages the parent
// sent before the close, in order, with receiveMessageOnPort.
const show = (result) =>
  result === undefined
    ? "none"
    : "message=" + JSON.stringify(result.message) + " own=" + Object.prototype.hasOwnProperty.call(result, "message");

if (isMainThread) {
  const flag = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(new URL(import.meta.url), { workerData: flag });
  worker.postMessage("a");
  worker.postMessage("b");
  worker.postMessage(undefined);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
  worker.on("exit", (code) => console.log("exit", code));
} else {
  Atomics.wait(workerData, 0, 0);
  parentPort.close();
  console.log(
    "closed parentPort",
    show(receiveMessageOnPort(parentPort)),
    show(receiveMessageOnPort(parentPort)),
    show(receiveMessageOnPort(parentPort)),
    show(receiveMessageOnPort(parentPort)),
  );
}
