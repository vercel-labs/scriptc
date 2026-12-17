// A shipped JavaScript module's declarations describe the parameter types
// its callers see, while the runtime module implements the functions. A
// JavaScript caller that passes a record lacking some documented properties
// is legal: the implementation holds the record as written and reads a
// missing property as undefined. Node loads the runtime module, not the
// declarations.
import { describe, total } from "./library.js";

const partial = { name: "card" };
console.log(JSON.stringify(describe(partial)));
console.log(describe(partial)[1] === undefined);

const single = { a: 1 };
console.log(total(single));
console.log(Number.isNaN(total(single)));
console.log(total({ a: 2, b: 3, c: 4 }));
