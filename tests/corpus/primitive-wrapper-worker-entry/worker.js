import { parentPort, workerData } from "node:worker_threads";

const { boxed } = workerData;
const proto = Object.getPrototypeOf(boxed);
parentPort.postMessage([
  "constructor",
  boxed.constructor === BigInt,
  typeof proto.constructor,
  proto.constructor.name,
  Object.prototype.hasOwnProperty.call(proto, "constructor"),
  String(boxed.constructor(8)),
  boxed.valueOf(),
]);
