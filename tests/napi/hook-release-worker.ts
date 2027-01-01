/* A worker entry that loads the addon and exits at once. The addon's
 * environment cleanup hook releases its unref'd threadsafe function during
 * the worker's own teardown, after that thread's loop stopped. */
import { parentPort, workerData } from "node:worker_threads";

const module: any = { exports: {} };
process.dlopen(module, workerData as string);
parentPort!.postMessage("ok");
