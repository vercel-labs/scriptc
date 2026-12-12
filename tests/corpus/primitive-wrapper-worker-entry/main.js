import { Worker } from "node:worker_threads";

const boxed = Object(7n);
const proto = Object.getPrototypeOf(1n);
console.log("main prototype", Object.prototype.hasOwnProperty.call(proto, "constructor"));
const worker = new Worker(new URL("./worker.js", import.meta.url), { workerData: { boxed } });
worker.on("message", (message) => console.log("worker", message.join(" ")));
worker.on("exit", (code) => console.log("worker exit", code));
