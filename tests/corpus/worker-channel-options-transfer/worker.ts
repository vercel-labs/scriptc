import { parentPort } from "node:worker_threads";

parentPort!.on("message", (message: unknown) => {
  parentPort!.postMessage({ echo: message, argv: process.argv.slice(2) });
});
parentPort!.postMessage({ ready: true, argv: process.argv.slice(2) });
