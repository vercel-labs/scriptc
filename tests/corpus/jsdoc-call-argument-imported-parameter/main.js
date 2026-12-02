// A JavaScript function in another module keeps the JSDoc types its callers
// see, but its parameter holds the value a caller passes: an imported callee
// called with a record that lacks some of its documented properties reads
// those properties as undefined, exactly as Node does.
import { describe, total } from "./library.js";

const partial = { name: "card" };
console.log(JSON.stringify(describe(partial)));
console.log(describe(partial)[2] === undefined);

const single = { a: 1 };
console.log(total(single));
console.log(Number.isNaN(total(single)));
console.log(total({ a: 2, b: 3, c: 4 }));
