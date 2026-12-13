// A program that never names Readable.prototype still reflects the prototype
// of a plain readable, which owns the stream/iter protocol method.
import { Readable } from "node:stream";

const toAsyncStreamable = Symbol.for("Stream.toAsyncStreamable");
const readable = Readable.from(["only"]);
const prototype = Object.getPrototypeOf(readable) as any;

console.log("own", Object.hasOwn(prototype, toAsyncStreamable));
console.log("read", typeof prototype[toAsyncStreamable]);
console.log("in", toAsyncStreamable in (readable as any));
console.log(
  "instance own",
  Object.hasOwn(readable as any, "pipe"),
  (Object.getOwnPropertyNames(readable) as string[]).includes("pipe"),
);
console.log(
  "dispose",
  typeof prototype[Symbol.asyncDispose],
  Object.hasOwn(prototype, Symbol.asyncDispose),
);
console.log("inherited", typeof prototype.isPaused, prototype.isPaused.call(readable));
prototype.pause.call(readable);
console.log("paused", prototype.isPaused.call(readable));
prototype.resume.call(readable);
console.log("resumed", prototype.isPaused.call(readable));

const chunks: string[] = [];
for await (const chunk of readable) chunks.push(String(chunk));
console.log("chunks", chunks.join(","));
