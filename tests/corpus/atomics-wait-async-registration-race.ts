// The result promise is created before the waiter is registered, so a
// notifier can store the cell and notify in that window. Node re-reads the
// cell under the waiter lock at registration and answers "not-equal"; a
// registration that skipped the re-read would miss the notify and time out.
import { createHook } from "node:async_hooks";
import { Worker, isMainThread, workerData } from "node:worker_threads";

interface Shared {
  cells: SharedArrayBuffer;
  sync: SharedArrayBuffer;
}

const ITERATIONS = 64;

if (!isMainThread) {
  const target = new Int32Array((workerData as Shared).cells);
  const sync = new Int32Array((workerData as Shared).sync);
  for (;;) {
    Atomics.wait(sync, 0, 0, 2000);
    if (Atomics.load(sync, 0) !== 1) continue;
    Atomics.store(target, 0, 1);
    Atomics.notify(target, 0, 1);
    Atomics.store(sync, 0, 0);
    Atomics.store(sync, 1, 1);
    Atomics.notify(sync, 1, 1);
  }
} else {
  const cells = new Int32Array(new SharedArrayBuffer(4));
  const sync = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { cells: cells.buffer, sync: sync.buffer },
  });
  let outcomes = "";
  for (let i = 0; i < ITERATIONS; i++) {
    Atomics.store(cells, 0, 0);
    Atomics.store(sync, 0, 0);
    Atomics.store(sync, 1, 0);
    let fired = false;
    const hook = createHook({
      init(_id: number, type: string) {
        if (type !== "PROMISE" || fired) return;
        fired = true;
        // Hand the notifier the registration window the promise's creation
        // opens, and wait until it has stored and notified.
        Atomics.store(sync, 0, 1);
        Atomics.notify(sync, 0, 1);
        // The worker may have stored its acknowledgement before this wait
        // begins, which makes Atomics.wait answer "not-equal" — the same
        // completed handshake, not a failure. Only a timeout is anomalous.
        if (Atomics.wait(sync, 1, 0, 5000) === "timed-out") outcomes += "!";
      },
    });
    hook.enable();
    const waited = Atomics.waitAsync(cells, 0, 0, 100);
    hook.disable();
    outcomes += waited.async ? "a" : waited.value === "not-equal" ? "n" : "t";
  }
  console.log("outcomes", outcomes);
  await worker.terminate();
  console.log("done");
}
