import { PassThrough, Readable, Writable } from "node:stream";

const toAsyncStreamable = Symbol.for("Stream.toAsyncStreamable");

function report(label, action) {
  try {
    action();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
}

const readable = Readable.from(["alpha", "beta"]);
console.log("readable", typeof readable[toAsyncStreamable]);
console.log(
  "prototype",
  typeof Readable.prototype[toAsyncStreamable],
  toAsyncStreamable in Readable.prototype,
  Object.hasOwn(Readable.prototype, toAsyncStreamable),
  Readable.prototype[toAsyncStreamable] === readable[toAsyncStreamable],
);
console.log(
  "membership",
  toAsyncStreamable in readable,
  Object.hasOwn(readable, toAsyncStreamable),
  typeof Object.getPrototypeOf(readable)[toAsyncStreamable],
  Object.hasOwn(Object.getPrototypeOf(readable), toAsyncStreamable),
  Object.getPrototypeOf(readable) === Readable.prototype,
);
console.log(
  "dispose prototype",
  typeof Readable.prototype[Symbol.asyncDispose],
  Object.hasOwn(Readable.prototype, Symbol.asyncDispose),
);
const passThrough = new PassThrough();
console.log(
  "passthrough prototype",
  typeof PassThrough.prototype[toAsyncStreamable],
  Object.hasOwn(PassThrough.prototype, toAsyncStreamable),
  Object.hasOwn(Object.getPrototypeOf(passThrough), toAsyncStreamable),
  toAsyncStreamable in passThrough,
);
console.log("passthrough", typeof new PassThrough()[toAsyncStreamable]);
console.log("writable", typeof new Writable({ write(chunk, encoding, done) { done(); } })[toAsyncStreamable]);
console.log("second read", typeof readable[toAsyncStreamable]);
console.log("same function", readable[toAsyncStreamable] === readable[toAsyncStreamable]);

report("live", () => readable[toAsyncStreamable]());

const collected = [];
for await (const chunk of readable) collected.push(String(chunk));
console.log("collected", collected.join(","));

report("after end", () => readable[toAsyncStreamable]());
console.log("end state", readable.readable, readable.destroyed);

const afterDelete = Readable.from(["after"]);
console.log(
  "delete",
  Reflect.deleteProperty(Readable.prototype, toAsyncStreamable),
  typeof afterDelete[toAsyncStreamable],
  toAsyncStreamable in afterDelete,
);
