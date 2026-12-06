const record = {};
for (record.k in { a: 1, b: 2 }) {}
console.log(record.k);
const array = [];
for (array[0] in { x: 1, y: 2 }) {}
console.log(array[0], array.length, Object.keys(array).join(","));
const holder = {};
let reads = 0;
function receiver() {
  reads++;
  return holder;
}
for (receiver().m in { p: 1, q: 2 }) {}
console.log(holder.m, reads);
