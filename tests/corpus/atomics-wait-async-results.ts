// Atomics.waitAsync: the immediate not-equal and zero-timeout arms, the
// promise arm resolved by a timeout, and waits resolved "ok" in both
// directions between the main thread and a worker. A non-shared view and an
// out-of-range index keep Node's synchronous TypeErrors and RangeError.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

if (!isMainThread) {
  const cells = new Int32Array((workerData as { buffer: SharedArrayBuffer }).buffer);
  // Release the main thread's wait, then wait for the main thread's notify.
  Atomics.store(cells, 2, 1);
  Atomics.notify(cells, 2, 1);
  const waited = Atomics.waitAsync(cells, 4, 0, 1000);
  const keepAlive = setTimeout(() => {}, 1000);
  parentPort!.postMessage("waiting");
  if (waited.async) parentPort!.postMessage(await waited.value);
  clearTimeout(keepAlive);
} else {
  const buffer = new SharedArrayBuffer(20);
  const cells = new Int32Array(buffer);

  try {
    Atomics.waitAsync(new Int32Array(4), 0, 0, 1);
  } catch (error) {
    console.log((error as Error).name, (error as Error).message);
  }

  try {
    Atomics.waitAsync(cells, 9, 0, 1);
  } catch (error) {
    console.log((error as Error).name, (error as Error).message);
  }

  // A differing value answers before the timeout is looked at.
  const different = Atomics.waitAsync(cells, 0, 1, 1);
  console.log("different", different.async, different.async ? "" : different.value);

  // A zero timeout answers immediately.
  const zero = Atomics.waitAsync(cells, 0, 0, 0);
  console.log("zero", zero.async, zero.async ? "" : zero.value);

  // A notify resolves the promise "ok"; the absent timeout is an unbounded
  // wait, as NaN is.
  const notified = Atomics.waitAsync(cells, 1, 0);
  const infinite = Atomics.waitAsync(cells, 1, 0, NaN);
  console.log("pending", notified.async, infinite.async);
  Atomics.store(cells, 1, 1);
  console.log("notify", Atomics.notify(cells, 1, 2));
  if (notified.async) console.log("notified", await notified.value);
  if (infinite.async) console.log("infinite", await infinite.value);

  // A timeout resolves the promise "timed-out"; a timer holds the loop so
  // the wait can expire.
  const timed = Atomics.waitAsync(cells, 3, 0, 5);
  const keepAlive = setTimeout(() => {}, 50);
  if (timed.async) console.log("timed", timed.async, await timed.value);
  clearTimeout(keepAlive);

  // A discarded result keeps its waiting promise alive until it settles.
  Atomics.waitAsync(cells, 0, 0, 5);
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  console.log("discarded");

  // Each direction of a cross-thread wait: the worker releases this thread's
  // wait on index 2, and this thread releases the worker's wait on index 4.
  const shared = Atomics.waitAsync(cells, 2, 0);
  console.log("worker wait", shared.async);
  const worker = new Worker(new URL(import.meta.url), { workerData: { buffer } });
  const messages: unknown[] = [];
  let notifiedWorker = -1;
  worker.on("message", (message: unknown) => {
    if (message === "waiting") {
      Atomics.store(cells, 4, 1);
      notifiedWorker = Atomics.notify(cells, 4, 1);
    } else {
      messages.push(message);
    }
  });
  const exited = new Promise<number>((resolve) => worker.on("exit", resolve));
  if (shared.async) console.log("worker", await shared.value);
  console.log("worker exit", await exited, "notified", notifiedWorker, JSON.stringify(messages));
}
