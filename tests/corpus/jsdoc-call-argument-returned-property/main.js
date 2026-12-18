// A callee whose parameter follows the caller's value can answer a property
// the value lacks, so its result follows that value too: the inferred or
// documented return slot must not convert undefined back to its annotated
// type. A function that forwards such a call answers the same value.
import { pick, pickTyped, wrap } from "./library.js";

const partial = { a: 1 };
console.log(pick(partial));
console.log(pickTyped(partial));

const typedPartial = /** @type {{ a: number, b: number, c: number }} */ ({ a: 1 });
console.log(wrap(typedPartial));

console.log(pick({ a: 1, b: 2, c: 3 }));
