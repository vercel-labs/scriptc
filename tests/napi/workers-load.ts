/* A worker entry: every worker dlopens the same constructor-registered addon
 * for the first time concurrently. The host must make dlopen and the
 * registration it leaves one atomic step, so no worker looks the handle up
 * before another has recorded the init. */
import { parentPort, workerData } from "node:worker_threads";

const module: any = { exports: {} };
process.dlopen(module, workerData as string);
parentPort!.postMessage("ok");
