// A record with declared fields and an index signature keeps its source's
// null prototype, so a name that is not a declared field or a stored key is
// absent: it must not find Object.prototype.toString (or another inherited
// member) through a prototype the record never had. An allowlist that tests
// truthiness of record[name] must refuse "toString".
interface Mixed {
  declared: number;
  [key: string]: number;
}

const source = Object.create(null) as Record<string, number>;
const record = source as Mixed;
record.declared = 1;
record.count = 2;

const key = "toString";
console.log(Object.getPrototypeOf(record));
console.log((record as Record<string, number>)[key]);
console.log(Boolean((record as Record<string, number>)[key]));
console.log(record.declared, record.count);
console.log("constructor" in (record as object), "missing" in (record as object));
