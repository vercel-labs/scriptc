// Worker reads options.env, options.name and options.workerData after it
// converts options.argv with String(). An argv entry's toString that replaces
// those options therefore changes the worker: it starts with the replacement
// values, not the ones the options object held when the call began.
import { Worker, isMainThread, parentPort, threadName, workerData } from "node:worker_threads";

if (isMainThread) {
  const hook = {
    toString(): string {
      options["env"] = { SCRIPTC_ARGV_OPTION: "replaced" };
      options["name"] = "replaced-name";
      options["workerData"] = "replaced-data";
      return "first";
    },
  };
  const options: Record<string, unknown> = {
    argv: [hook, "tail"],
    env: { SCRIPTC_ARGV_OPTION: "original" },
    name: "original-name",
    workerData: "original-data",
  };
  const worker = new Worker(new URL(import.meta.url), options);
  worker.on("message", (message: unknown) => {
    console.log(JSON.stringify(message));
  });
} else {
  parentPort!.postMessage({
    argv: process.argv.slice(2),
    workerData,
    threadName,
    env: process.env["SCRIPTC_ARGV_OPTION"],
  });
}
