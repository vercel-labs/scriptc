import { Duplex, PassThrough, Readable, Transform, Writable } from "node:stream";

const toAsyncStreamable = Symbol.for("Stream.toAsyncStreamable");

function report(label: string, action: () => unknown): void {
  try {
    action();
    console.log(label, "no throw");
  } catch (error) {
    const typed = error as NodeJS.ErrnoException;
    console.log(label, typed.name, typed.code, typed.message);
    console.log(label, "toString", String(error));
  }
}

const readable = Readable.from(["one", "two"]);
const readablePrototype = Readable.prototype as any;
console.log("readable", typeof (readable as any)[toAsyncStreamable]);
console.log(
  "prototype",
  typeof readablePrototype[toAsyncStreamable],
  toAsyncStreamable in readablePrototype,
  Object.hasOwn(readablePrototype, toAsyncStreamable),
  readablePrototype[toAsyncStreamable] === (readable as any)[toAsyncStreamable],
);
console.log(
  "membership",
  toAsyncStreamable in (readable as any),
  Object.hasOwn(readable as any, toAsyncStreamable),
  typeof (Object.getPrototypeOf(readable) as any)[toAsyncStreamable],
  Object.hasOwn(Object.getPrototypeOf(readable) as any, toAsyncStreamable),
  Object.getPrototypeOf(readable) === (Readable.prototype as any),
);
console.log(
  "dispose prototype",
  typeof (Readable.prototype as any)[Symbol.asyncDispose],
  Object.hasOwn(Readable.prototype as any, Symbol.asyncDispose),
);
console.log("passthrough", typeof (new PassThrough() as any)[toAsyncStreamable]);
console.log(
  "duplex",
  typeof (new Duplex({
    read() {},
    write(_chunk, _encoding, done) {
      done();
    },
  }) as any)[toAsyncStreamable],
);
console.log(
  "transform",
  typeof (new Transform({
    transform(_chunk, _encoding, done) {
      done();
    },
  }) as any)[toAsyncStreamable],
);
console.log(
  "writable",
  typeof (new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  }) as any)[toAsyncStreamable],
);
console.log("unregistered", typeof (readable as any)[Symbol("Stream.toAsyncStreamable")]);

const passThrough = new PassThrough();
console.log(
  "passthrough prototype",
  typeof (PassThrough.prototype as any)[toAsyncStreamable],
  Object.hasOwn(PassThrough.prototype as any, toAsyncStreamable),
  Object.hasOwn(Object.getPrototypeOf(passThrough) as any, toAsyncStreamable),
  toAsyncStreamable in (passThrough as any),
);

report("live", () => (readable as any)[toAsyncStreamable]());
console.log("state", readable.readable, readable.destroyed, readable.readableLength);

const chunks: string[] = [];
for await (const chunk of readable) chunks.push(String(chunk));
console.log("chunks", chunks.join(","));

const destroyed = Readable.from(["gone"]);
destroyed.destroy();
console.log("destroyed", destroyed.destroyed);
report("destroyed", () => (destroyed as any)[toAsyncStreamable]());

const afterDelete = Readable.from(["after"]);
console.log(
  "delete",
  Reflect.deleteProperty(Readable.prototype as any, toAsyncStreamable),
  typeof (afterDelete as any)[toAsyncStreamable],
  toAsyncStreamable in (afterDelete as any),
);

const piped = new PassThrough();
const firstSource = Readable.from(["first"]);
const firstPrototype = Object.getPrototypeOf(firstSource) as any;
const secondSource = Readable.from(["second"]);
Object.getPrototypeOf(secondSource);
firstPrototype.pipe.call(firstSource, piped);
const received: string[] = [];
for await (const chunk of piped) received.push(String(chunk));
console.log("piped", received.join(","), secondSource.readableFlowing);
firstPrototype.unpipe.call(firstSource, piped);
console.log("unpiped", secondSource.readableFlowing, secondSource.destroyed);

const derived = new PassThrough();
const derivedPrototype = Object.getPrototypeOf(derived) as any;
console.log(
  "derived pipe",
  Object.hasOwn(derivedPrototype, "pipe"),
  Object.hasOwn(derivedPrototype, "unpipe"),
);
const sink = new Writable({
  write(chunk: unknown, _encoding: unknown, done: () => void) {
    console.log("sink", String(chunk));
    done();
  },
});
derivedPrototype.pipe.call(derived, sink);
derived.end("sample");

const memberPrototype = Readable.prototype as any;
const objectStream = Readable.from([{ first: 1 }], { objectMode: true });
console.log(
  "unshift object",
  memberPrototype.unshift.call(objectStream, { second: 2 }),
  JSON.stringify(objectStream.read()),
);
const encodedStream = Readable.from(["ab"]);
console.log("unshift encoding", memberPrototype.unshift.call(encodedStream, "ab", "hex"), typeof encodedStream.read());
const plainStream = Readable.from(["cd"]);
console.log("unshift string", memberPrototype.unshift.call(plainStream, "cd"), typeof plainStream.read());

const destroyedStream = Readable.from(["z"]);
destroyedStream.on("close", () => console.log("close", destroyedStream.destroyed));
memberPrototype.destroy.call(destroyedStream, null, (error: any) =>
  console.log("destroy callback", error === null || error === undefined, destroyedStream.destroyed),
);
console.log("sync", destroyedStream.destroyed);

const asyncDestroyed = new PassThrough({
  destroy(error: any, done: any) {
    setTimeout(() => done(new Error("cleanup failed")), 1);
  },
});
asyncDestroyed.on("error", (error: Error) => console.log("error", error.message));
asyncDestroyed.on("close", () => console.log("close"));
memberPrototype.destroy.call(asyncDestroyed, null, (error: any) =>
  console.log(
    "async callback",
    error && error.message,
    asyncDestroyed.errored && asyncDestroyed.errored.message,
    asyncDestroyed.closed,
  ),
);
console.log("async sync");
