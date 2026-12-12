// process.on('worker') from untyped JavaScript: the listener crosses as a
// checked-dynamic callback, a non-function is Node's catchable
// ERR_INVALID_ARG_TYPE at registration, and process.emit('worker', ...)
// dispatches the same registry.
import { Worker, isMainThread } from "node:worker_threads";

if (isMainThread) {
  const seen = [];
  const record = (worker) => seen.push(worker.threadId);
  process.on("worker", record);
  function register(listener) {
    process.on("worker", listener);
    return process.listenerCount("worker");
  }
  function remove(listener) {
    process.off("worker", listener);
    return process.listenerCount("worker");
  }
  try {
    console.log("on", register(1));
  } catch (error) {
    console.log("non-function on", error.code, error.name);
  }
  try {
    console.log("off", remove("nope"));
  } catch (error) {
    console.log("non-function off", error.code, error.name);
  }
  const worker = new Worker(new URL(import.meta.url));
  worker.on("online", () => {
    console.log("seen", seen.join(","), process.listenerCount("worker"));
    console.log("emit", process.emit("worker", { threadId: 7 }), seen.join(","));
    worker.terminate();
  });
}
