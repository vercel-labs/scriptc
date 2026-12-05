// A checked conversion into Record<string, string> keeps every own string
// key, so a keyed read answers a non-enumerable own property exactly as
// Node's object does. The surfaces Node filters by enumerability (the key
// list, the URLSearchParams record init) still skip it: the source's
// property attributes stay beside the record. A key added after the
// conversion has no attribute entry and is enumerated as usual.
import { makeFrozenHidden, makeHidden, makeHiddenGetter } from "./hidden.mjs";

function read(rec: Record<string, string>): string {
  return rec.secret;
}

function keys(rec: Record<string, string>): string {
  return Object.keys(rec).join(",");
}

function params(rec: Record<string, string>): string {
  return new URLSearchParams(rec).toString();
}

const hidden = makeHidden() as Record<string, string>;
console.log("data", read(hidden), keys(hidden), params(hidden));
const frozen = makeFrozenHidden() as Record<string, string>;
console.log("frozen", read(frozen), keys(frozen), params(frozen));
const getter = makeHiddenGetter() as Record<string, string>;
console.log("getter", read(getter), keys(getter), params(getter));
const extended = makeHidden() as Record<string, string>;
extended.added = "y";
console.log("added", read(extended), keys(extended), params(extended));
