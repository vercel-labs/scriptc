// A Map with a checked-dynamic value type stores an object in a typed slot;
// the map's value slot holds and releases it.
const map = new Map<string, any>();
map.set("k", { v: 9 });
console.log(map.size);
