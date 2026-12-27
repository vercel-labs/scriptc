// Several waitAsync waiters on one cell resolve their promises in WaiterList
// order, the order Atomics.notify woke them.
const cells = new Int32Array(new SharedArrayBuffer(16));
const first = Atomics.waitAsync(cells, 0, 0, 100000);
const second = Atomics.waitAsync(cells, 0, 0, 100000);
const third = Atomics.waitAsync(cells, 0, 0, 100000);
const order: string[] = [];
if (first.async) first.value.then(() => order.push("first"));
if (second.async) second.value.then(() => order.push("second"));
if (third.async) third.value.then(() => order.push("third"));
console.log("notify", Atomics.notify(cells, 0, 3));
setTimeout(() => console.log("order", order.join(",")), 10);
