/* Spawns one worker that loads the addon and lets it exit: the addon's
 * cleanup hook runs in the worker's teardown, and a host that freed the
 * function at loop stop there takes the process down with it. */
import { Worker } from "node:worker_threads";

const addon = process.env["NAPI_ADDON"]!;
const worker = new Worker(new URL("./hook-release-worker.ts", import.meta.url), {
  workerData: addon,
});
worker.once("exit", (code) => {
  console.log("worker exited", code);
});
