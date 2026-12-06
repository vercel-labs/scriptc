// A Set with a checked-dynamic element type stores an object in a typed
// slot; the set holds and releases it.
const set = new Set<any>();
set.add({ n: 5 });
console.log(set.size);
