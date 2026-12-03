// A declaration sibling can export the implementation under another name, or
// as its default. The call names the exported declaration, and the runtime
// module's export list or default export is what holds the implementation.
// Only its parameter follows the value the caller passes.
import { total } from "./renamed.js";
import read from "./defaulted.js";
import join from "./anon.js";

const partial = { a: 1 };
console.log(total(partial));
console.log(read(partial));
console.log(join(partial));
console.log(total({ a: 1, b: 2, c: 3 }));
console.log(read({ a: 1, b: 2, c: 3 }));
console.log(join({ a: 1, b: 2, c: 3 }));
