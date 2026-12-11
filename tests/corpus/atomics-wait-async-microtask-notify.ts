// A notify issued by the last microtask still resolves the waitAsync promise
// when no ref'd work is left: Node runs the reaction as a promise job of the
// same checkpoint, before the loop can end.
const cells = new Int32Array(new SharedArrayBuffer(16));
const waited = Atomics.waitAsync(cells, 0, 0, 100000);
if (waited.async) waited.value.then((value) => console.log("resolved", value));
Promise.resolve().then(() => console.log("notify", Atomics.notify(cells, 0, 1)));
console.log("end");
