// readable.iterator(options): return(value) answers { value: value, done: true }
// with the value the call carried (Node's queued return() included), return()
// with no value answers undefined, and destroyOnReturn: false leaves the
// readable alive. The iterator's members are checked-dynamic values, so these
// calls reach the runtime iterator object from a typed readable.
import { Readable } from "node:stream";

type Step = { done?: boolean; value?: unknown };

const log: string[] = [];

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
}

main().then(() => {
  for (const line of log) console.log(line);
});
