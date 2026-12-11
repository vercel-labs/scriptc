// An array whose element type is checked-dynamic stores an object in a
// typed slot; the array holds and releases it.
const list: any[] = [];
list.push({ n: 5 });
console.log(list.length);
