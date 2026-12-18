// A record parameter reaching URLSearchParams copies through the checked
// record conversion. Node's record conversion is Object.keys: only own
// enumerable string keys become parameters, so a non-enumerable data
// property (a credential hidden with Object.defineProperty) must not leak
// into the query string.
import { makeFrozenHidden, makeHidden, makeHiddenGetter } from "./hidden.mjs";

function params(rec: Record<string, string>): string {
  return new URLSearchParams(rec).toString();
}

console.log("hidden", params(makeHidden() as Record<string, string>));
console.log("frozen", params(makeFrozenHidden() as Record<string, string>));
console.log("getter", params(makeHiddenGetter() as Record<string, string>));
