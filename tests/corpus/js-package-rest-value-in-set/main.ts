// A function a JavaScript package returns carries an inferred rest
// parameter. Stored as a value in a Set, it keeps the checked-dynamic
// function it has always been, so the store is accepted and the call
// receives every argument.
import { returnsRest } from "rest-value-kit";

const rest = returnsRest();
const set = new Set([rest]);
for (const fn of set) console.log(fn(1, 2, 3));
console.log(set.has(rest), set.size);
