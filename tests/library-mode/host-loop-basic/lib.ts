// Host-loop P1 fixture: timers, immediates, nextTicks, microtasks, and an
// async export, all driven by the embedder's pump. The host prints the log
// between steps; Node prints the same lines when the harness runs this file
// directly (triple parity).
const log: string[] = [];

export function start(): void {
  log.push("start");
  setTimeout(() => {
    log.push("timer");
  }, 0);
  queueMicrotask(() => {
    log.push("microtask");
  });
  process.nextTick(() => {
    log.push("tick");
  });
  void (async () => {
    log.push("async:start");
    await null;
    log.push("async:end");
  })();
}

// Scheduled in a later JS turn than the timer above, so the relative order
// of setImmediate and setTimeout is never the question under test.
export function later(): void {
  setImmediate(() => {
    log.push("immediate");
  });
}

export async function refresh(): Promise<void> {
  log.push("refresh:start");
  await Promise.resolve();
  log.push("refresh:end");
}

export async function stuck(): Promise<void> {
  log.push("stuck:start");
  await new Promise<void>(() => {});
  log.push("stuck:end");
}

export function micThrow(): void {
  setTimeout(() => {
    queueMicrotask(() => {
      throw new Error("micro boom");
    });
  }, 0);
}

export function drain(): void {
  for (const line of log) console.log(line);
  log.length = 0;
}
