// An argv entry's String() conversion may delete the options object's argv
// property while the constructor is still reading it. The walk must hold the
// array (Node maps it), so all three entries reach the worker.
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (isMainThread) {
  const options: any = {};
  let conversions = 0;
  const first: any = {
    toString() {
      conversions++;
      delete options.argv;
      return "one";
    },
  };
  options.argv = [first, "two", "three"];
  const worker = new Worker(new URL(import.meta.url), options);
  worker.on("message", (message: unknown) => console.log(JSON.stringify(message), conversions));
  worker.on("error", (error: Error) => console.log("worker error", error.message));
} else {
  parentPort!.postMessage(process.argv.slice(2));
}
