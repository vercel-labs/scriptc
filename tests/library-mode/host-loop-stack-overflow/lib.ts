// Host-loop stack exhaustion fixture: an async export recurses until the
// fiber's own stack runs out. The fiber's stack is a fixed mapping, so the
// compiled entry checks throw Node's RangeError ("Maximum call stack size
// exceeded") and the export catches it, logs, and keeps running. Without
// the check the recursion would write past the fiber's stack into whatever
// the pool handed out next.
function descend(n: number): number {
  return n === 0 ? 0 : 1 + descend(n - 1);
}

export async function overflow(): Promise<void> {
  // The recursion below runs on the fiber, after the export's first await.
  await null;
  try {
    descend(1_000_000);
    console.log("depth:no-throw");
  } catch (err) {
    const range = err instanceof RangeError;
    console.log("caught:" + (range ? "range" : "other"));
    console.log("message:" + (err instanceof Error ? err.message : ""));
  }
  // The fiber unwound through the throw and still runs and allocates.
  console.log("after:" + descend(100));
}
