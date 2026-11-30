// A spread source's keys beyond its declared type take part in the merged
// record: a later entry overwrites such a key in place, and a retained
// integer index key sorts with the other index keys, because Node builds
// one object from the literal and the constructor enumerates that object.
interface T {
  b?: string;
}
const s = JSON.parse('{"a":"1","b":"2"}') as T;
console.log("overwrite", new URLSearchParams({ ...s, a: "3" }).toString());

interface V {
  c?: string;
}
const v = JSON.parse('{"1":"x","c":"y"}') as V;
console.log("index order", new URLSearchParams({ 5: "z", ...v }).toString());

interface W {
  b?: string;
}
const w = JSON.parse('{"a":"2"}') as W;
console.log("spread after pair", new URLSearchParams({ a: "1", ...w }).toString());

const two = JSON.parse('{"a":"1","b":"2"}') as T;
const override = JSON.parse('{"a":"9"}') as W;
console.log("spread after spread", new URLSearchParams({ ...two, ...override }).toString());
