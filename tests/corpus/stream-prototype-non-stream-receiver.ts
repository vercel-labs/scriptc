// A method of Readable.prototype runs on the stream its receiver holds.
// Borrowed onto a value that is no stream, Node's method reads stream state
// the value does not have and throws a TypeError, and a compiled program
// throws the same class of error rather than answering a value with nothing
// pending. Node's message names the state it could not read, so this program
// prints what the two answers share: the error's class and its name.
import { Readable } from "node:stream";

function report(label: string, run: () => unknown): void {
  try {
    run();
    console.log(label, "no throw");
  } catch (error) {
    const typed = error as TypeError;
    console.log(label, error instanceof TypeError, typed.name);
  }
}

async function reportAsync(label: string, run: () => unknown): Promise<void> {
  try {
    await run();
    console.log(label, "no throw");
  } catch (error) {
    const typed = error as TypeError;
    console.log(label, error instanceof TypeError, typed.name);
  }
}

const prototype = Readable.prototype as any;

report("read", () => prototype.read.call({}));
report("push", () => prototype.push.call({}));
report("unshift", () => prototype.unshift.call({}));
report("setEncoding", () => prototype.setEncoding.call({}));
report("pause", () => prototype.pause.call({}));
report("resume", () => prototype.resume.call({}));
report("isPaused", () => prototype.isPaused.call({}));
report("pipe", () => prototype.pipe.call({}));
report("unpipe", () => prototype.unpipe.call({}));
report("destroy", () => prototype.destroy.call({}));
report("wrap", () => prototype.wrap.call({}));
report("eventNames", () => prototype.eventNames.call({}));

// A stream receiver still runs the borrowed method.
const stream = Readable.from(["one"]);
console.log("stream", prototype.isPaused.call(stream), stream.destroyed);

// Node's async disposal reads the receiver's state inside an async function,
// so the call answers a promise and the TypeError is that promise's rejection.
// The program observes the answer before it awaits it.
const disposal = prototype[Symbol.asyncDispose].call({});
console.log("asyncDispose returns", typeof disposal?.then);
await reportAsync("asyncDispose", () => disposal);
