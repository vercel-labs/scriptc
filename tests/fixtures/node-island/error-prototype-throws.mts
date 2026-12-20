import { requireModule } from "@scriptc/node";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

const island = requireModule("./error-properties.cjs");
const value = island.throwingPrototype();
try {
  console.log(value instanceof Error);
} catch (thrown) {
  console.log("direct", island.sentinel(thrown));
}
const Constructor = Error;
try {
  console.log(value instanceof Constructor);
} catch (thrown) {
  console.log("alias", island.sentinel(thrown));
}
try {
  new EventEmitter().emit("error", value);
} catch (thrown) {
  console.log("emit", island.sentinel(thrown));
}
const emitter: any = new EventEmitter();
try {
  emitter.emit("error", value);
} catch (thrown) {
  console.log("dynamic", island.sentinel(thrown));
}
const stream: any = new PassThrough();
try {
  stream.emit("error", value);
} catch (thrown) {
  console.log("stream", island.sentinel(thrown));
}
try {
  process.emit("error", value);
} catch (thrown) {
  console.log("process", island.sentinel(thrown));
}
