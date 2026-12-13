type Holder = { promise?: Promise<void> };

const holder: Holder = {};
const pending = new Promise<void>(() => {});
holder.promise = pending;
pending.then(() => {
  console.log("then ran", holder.promise !== undefined);
});
console.log("pending made");

setTimeout(() => {
  console.log("done");
}, 10);
