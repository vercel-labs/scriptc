/* Spawns several workers at once, each loading the same addon for the first
 * time inside its own thread. */
import { Worker } from "node:worker_threads";

const addon = process.env["NAPI_ADDON"]!;
const count = 4;
let loaded = 0;

for (let i = 0; i < count; i++) {
  const worker = new Worker(new URL("./workers-load.ts", import.meta.url), { workerData: addon });
  worker.once("message", () => {
    loaded += 1;
    if (loaded === count) console.log("workers loaded", loaded);
  });
}
