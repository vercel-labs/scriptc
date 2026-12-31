// readable.iterator(options): return(value) answers { value: value, done: true }
// with the value the call carried — a promise among them awaited, as the async
// generator Node iterates with awaits it, and Node's queued return() too — and
// return() with no value answers undefined, and
// destroyOnReturn: false leaves the readable alive. The iterator's members are
// checked-dynamic values, so these calls reach the runtime iterator object
// from a typed readable.
import { Readable } from "node:stream";

type Step = { done?: boolean; value?: unknown };

const log: string[] = [];

/* What a watcher awaiting the queued return() has seen so far. */
const settled = { queued: "no" };

async function noteQueued(pending: any): Promise<void> {
  await pending;
  settled.queued = "yes";
}

function step(result: Step): string {
  return `${String(result.done)} ${String(result.value)}`;
}

async function main(): Promise<void> {
  const readable = Readable.from(["a", "b"]);
  const iterator: any = readable.iterator();
  log.push(`next ${step(await iterator.next())}`);
  log.push(`return ${step(await iterator.return("kept"))} destroyed ${readable.destroyed}`);
  log.push(`next after ${step(await iterator.next())}`);
  log.push(`return again ${step(await iterator.return("again"))}`);
  log.push(`return no value ${step(await iterator.return())}`);

  const kept = Readable.from(["c", "d"]);
  const keptIterator: any = kept.iterator({ destroyOnReturn: false });
  log.push(`kept next ${step(await keptIterator.next())}`);
  log.push(`kept return ${step(await keptIterator.return(42))} destroyed ${kept.destroyed}`);
  log.push(`kept next after ${step(await keptIterator.next())}`);

  const drained = Readable.from(["e"]);
  const drainedIterator: any = drained.iterator();
  log.push(`drained next ${step(await drainedIterator.next())}`);
  log.push(`drained end ${step(await drainedIterator.next())}`);
  log.push(`drained return ${step(await drainedIterator.return("late"))}`);

  const looped = Readable.from(["f", "g"]);
  const loopedIterator = looped.iterator() as AsyncIterable<string>;
  for await (const chunk of loopedIterator) {
    log.push(`looped chunk ${chunk}`);
    break;
  }
  log.push(`looped destroyed ${looped.destroyed}`);

  const pending = new Readable({ read() {} });
  const pendingIterator: any = pending.iterator();
  const read = pendingIterator.next();
  const queued = pendingIterator.return("queued");
  pending.push("now");
  log.push(`queued next ${step(await read)}`);
  log.push(`queued return ${step(await queued)} destroyed ${pending.destroyed}`);

  // A return() queues behind an outstanding next() whatever its cleanup will
  // be: Node handles the iterator's requests in order, so a
  // destroyOnReturn: false return() settles only after that read does. The
  // watcher is still waiting for it while the read is outstanding.
  const queueKept = new Readable({ read() {} });
  const queueKeptIterator: any = queueKept.iterator({ destroyOnReturn: false });
  const keptRead = queueKeptIterator.next();
  const keptQueued = queueKeptIterator.return("kept queued");
  settled.queued = "no";
  const watcher = noteQueued(keptQueued);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  log.push(`kept queued settled early ${settled.queued}`);
  queueKept.push("later");
  log.push(`kept queued next ${step(await keptRead)}`);
  log.push(`kept queued return ${step(await keptQueued)} destroyed ${String(queueKept.destroyed)}`);
  await watcher;

  // Node's iterator is an async generator, so return(value) awaits the value it
  // carries (AsyncGeneratorAwaitReturn): a rejected promise rejects the return
  // and a fulfilled one answers with what it fulfilled with, not the promise.
  // (iterator()'s own options validation needs a checked-dynamic options object,
  // which the frontend refuses in a typed call; the runtime fixture
  // scr_stream_iterator.test.c covers it.)
  const carried = Readable.from(["j"]);
  const carriedIterator: any = carried.iterator();
  log.push(`carried next ${step(await carriedIterator.next())}`);
  const rejectedValue = Promise.reject(new Error("carried"));
  rejectedValue.catch(() => {});
  try {
    const carriedResult = await carriedIterator.return(rejectedValue);
    log.push(`carried rejected promise ${step(carriedResult)}`);
  } catch (error) {
    log.push(`carried rejected promise ${(error as Error).message}`);
  }
  const awaited = Readable.from(["k"]);
  const awaitedIterator: any = awaited.iterator();
  const awaitedResult = await awaitedIterator.return(Promise.resolve("awaited"));
  log.push(`carried fulfilled promise ${step(awaitedResult)}`);

  // A checked-dynamic iterator reads `options.destroyOnReturn` when the
  // iteration completes: Node's finalize runs in the next() that discovers
  // the readable's end, once for the iteration, so a return() after the end
  // answers its value without reading again. The getter runs there and not
  // from iterator().
  const optionReads = { count: 0 };
  const eofOptions: any = {};
  Object.defineProperty(eofOptions, "destroyOnReturn", {
    get: function (): boolean {
      optionReads.count += 1;
      return false;
    },
    enumerable: true,
    configurable: true,
  });
  const eofSource: any = Readable.from(["p"]);
  const eofIterator: any = eofSource.iterator(eofOptions);
  log.push(`eof iterator built reads ${optionReads.count}`);
  log.push(`eof next ${step(await eofIterator.next())} reads ${optionReads.count}`);
  log.push(`eof end ${step(await eofIterator.next())} reads ${optionReads.count}`);
  log.push(`eof return ${step(await eofIterator.return("tail"))} reads ${optionReads.count}`);
  log.push(`eof next after ${step(await eofIterator.next())} reads ${optionReads.count}`);
}

main().then(() => {
  for (const line of log) console.log(line);
});
