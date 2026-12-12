// readable.iterator(options): return(value) answers { value: value, done: true }
// with the value the call carried (a promise included, unawaited, and Node's
// queued return() too), return() with no value answers undefined, and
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

  // return(value) carries the value as it is: Node does not await it, so a
  // rejected promise still fulfils the return result. (iterator()'s own
  // options validation and its lazy destroyOnReturn read need a checked-
  // dynamic options object, which the frontend refuses in a typed call; the
  // runtime fixture scr_stream_iterator.test.c covers them.)
  const carried = Readable.from(["j"]);
  const carriedIterator: any = carried.iterator();
  log.push(`carried next ${step(await carriedIterator.next())}`);
  const rejectedValue = Promise.reject(new Error("carried"));
  rejectedValue.catch(() => {});
  const carriedResult = await carriedIterator.return(rejectedValue);
  log.push(
    `carried return ${String(carriedResult.done)} ${String(carriedResult.value === rejectedValue)}`,
  );
}

main().then(() => {
  for (const line of log) console.log(line);
});
