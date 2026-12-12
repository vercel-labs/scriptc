// Duplex.fromWeb options.signal with a signal that is not the runtime's own:
// the 'abort' listener goes on the Duplex once it exists, so a signal that
// invokes it from inside addEventListener still destroys the stream; an abort
// after registration destroys with Node's AbortError, taking the listener off
// the signal, and one nobody listens for is not an uncaught error; a Duplex
// that finishes takes the listener off too.
import { Duplex } from "node:stream";

const log = [];

const source = () => new ReadableStream();
const sink = () => new WritableStream();

function customSignal(onAdd) {
  const listeners = [];
  return {
    aborted: false,
    reason: undefined,
    addEventListener(name, listener) {
      listeners.push(listener);
      if (onAdd === "sync") listener();
      if (onAdd === "throw") throw new Error("boom-add");
    },
    removeEventListener(name, listener) {
      const at = listeners.indexOf(listener);
      if (at >= 0) listeners.splice(at, 1);
    },
    abort() {
      this.aborted = true;
      for (const listener of [...listeners]) listener();
    },
    listeners,
  };
}

{
  const readable = source();
  const writable = sink();
  const signal = customSignal("sync");
  const duplex = Duplex.fromWeb({ readable, writable }, { signal });
  log.push(`sync abort destroyed ${duplex.destroyed}`);
  log.push(`sync abort locked ${readable.locked} ${writable.locked}`);
}

{
  const readable = source();
  const writable = sink();
  const signal = customSignal();
  const duplex = Duplex.fromWeb({ readable, writable }, { signal });
  const errors = [];
  duplex.on("error", (error) => errors.push(`${error.name} ${error.code}`));
  signal.abort();
  log.push(`late abort destroyed ${duplex.destroyed}`);
  await new Promise((resolve) => setTimeout(resolve, 20));
  log.push(`late abort errors ${errors.join(",")} listeners ${signal.listeners.length}`);
  log.push(`late abort locked ${readable.locked} ${writable.locked}`);
}

{
  const signal = customSignal();
  const duplex = Duplex.fromWeb({ readable: source(), writable: sink() }, { signal });
  duplex.destroy();
  await new Promise((resolve) => setTimeout(resolve, 20));
  log.push(`finished listeners ${signal.listeners.length}`);
}

{
  const signal = customSignal();
  const duplex = Duplex.fromWeb({ readable: source(), writable: sink() }, { signal });
  signal.abort();
  await new Promise((resolve) => setTimeout(resolve, 20));
  log.push(`unlistened destroyed ${duplex.destroyed}`);
}

{
  const readable = source();
  const writable = sink();
  const signal = customSignal("throw");
  try {
    Duplex.fromWeb({ readable, writable }, { signal });
    log.push("throwing addEventListener ok");
  } catch (error) {
    log.push(`throwing addEventListener ${error.message}`);
  }
  log.push(`throwing addEventListener locked ${readable.locked} ${writable.locked}`);
  // The signal stored the listener before it threw, and a signal that holds
  // it holds the Duplex Node's listener would destroy; dropping the signal's
  // copy leaves nothing for the program to keep alive at exit.
  signal.listeners.length = 0;
}

for (const line of log) console.log(line);
