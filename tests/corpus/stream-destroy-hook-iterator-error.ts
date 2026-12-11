// A readable with a destroy hook, destroyed while a for-await iterator is
// parked. Node's iterator reports the hook's error (destroy() with no
// argument included): the eos 'error' listener runs before the premature
// close a silent destroy would give it. A hook that calls back with no error
// keeps the premature close, an asynchronous hook keeps the iterator pending
// until it answers, and destroy(err) whose hook swallows the error still
// rejects with the stored error at 'close'.
import { Readable } from "node:stream";

function report(label: string, error: unknown): void {
  const err = error as Error & { code?: string };
  console.log(label, JSON.stringify(err.message), err.code === undefined ? "none" : err.code);
}

async function main(): Promise<void> {
  const sync = new Readable({
    read() {},
    destroy(_error: Error | null, callback: (error?: Error | null) => void) {
      callback(new Error("sync hook"));
    },
  });
  const syncNext = sync[Symbol.asyncIterator]().next();
  sync.destroy();
  try {
    await syncNext;
    console.log("sync served");
  } catch (error) {
    report("sync", error);
  }
  const syncErrored = sync.errored;
  console.log("sync stored", syncErrored === null ? "none" : syncErrored.message);

  const clean = new Readable({
    read() {},
    destroy(_error: Error | null, callback: (error?: Error | null) => void) {
      callback();
    },
  });
  const cleanNext = clean[Symbol.asyncIterator]().next();
  clean.destroy();
  try {
    await cleanNext;
    console.log("clean served");
  } catch (error) {
    report("clean", error);
  }

  const swallow = new Readable({
    read() {},
    destroy(_error: Error | null, callback: (error?: Error | null) => void) {
      callback();
    },
  });
  const swallowNext = swallow[Symbol.asyncIterator]().next();
  swallow.destroy(new Error("swallowed"));
  try {
    await swallowNext;
    console.log("swallow served");
  } catch (error) {
    report("swallow", error);
  }

  const late = new Readable({
    read() {},
    destroy(_error: Error | null, callback: (error?: Error | null) => void) {
      setTimeout(() => callback(new Error("late hook")), 10);
    },
  });
  const lateNext = late[Symbol.asyncIterator]().next();
  late.destroy();
  try {
    await lateNext;
    console.log("late served");
  } catch (error) {
    report("late", error);
  }
}

await main();
