// Promise.all over a Set whose element type names no promise: `new Set()`
// infers Set<unknown>, and Node still iterates the set. Insertion order, a
// duplicate promise collapsing, a rejection reaching the caller and an empty
// set all match the typed Set<Promise<T>> form (corpus promise-all-set).
// Node is the oracle.
const values = new Set();
values.add(Promise.resolve("a"));
values.add(Promise.resolve("b"));
console.log(JSON.stringify(await Promise.all(values)));

const repeated = new Set();
const shared = Promise.resolve(7);
repeated.add(shared);
repeated.add(shared);
console.log(JSON.stringify(await Promise.all(repeated)));

const rejected = new Set();
rejected.add(Promise.resolve("ok"));
rejected.add(Promise.reject(new Error("boom")));
try {
  await Promise.all(rejected);
} catch (error) {
  console.log("rejected:", (error as Error).message);
}

const empty = new Set();
console.log(JSON.stringify(await Promise.all(empty)));

// The drain shape: a set that changes while it is awaited is read again on
// the next turn, so the loop ends when the last finally removes its entry.
const running = new Set();
async function release(): Promise<void> {}
function track(): Promise<void> {
  const tracked = release().finally(() => {
    running.delete(tracked);
  });
  running.add(tracked);
  return tracked;
}
track();
track();
while (running.size > 0) await Promise.all(running);
console.log("drained", running.size);
