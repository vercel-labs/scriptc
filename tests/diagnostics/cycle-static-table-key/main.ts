// The entry starts the cycle from b: a's body runs while b is still evaluating,
// and a's class statement reads the static symbol table of the class b declares
// later. Node throws the TDZ ReferenceError for `Table`; folding that key would
// drop the check, so the build refuses rather than compiling a read Node never
// performs.
// @exit: 1
import { start } from "./b.ts";

console.log(start());
