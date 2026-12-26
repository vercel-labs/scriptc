// Unchecked JavaScript builds Promise.all over a Set at run time: Node
// iterates any iterable, so the deferred form never runs. This pins the shape
// that used to throw where Node prints.
const pending = new Set();
pending.add(Promise.resolve("one"));
pending.add(Promise.resolve("two"));
console.log(JSON.stringify(await Promise.all(pending)));

const drained = new Set();
function track(promise) {
  const wrapped = promise.finally(() => {
    drained.delete(wrapped);
  });
  drained.add(wrapped);
  return wrapped;
}
track(Promise.resolve());
while (drained.size) await Promise.all(drained);
console.log("drained", drained.size);

const rejected = new Set();
rejected.add(Promise.reject(new Error("boom")));
try {
  await Promise.all(rejected);
} catch (error) {
  console.log("rejected:", error.message);
}
