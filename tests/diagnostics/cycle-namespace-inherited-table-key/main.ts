// The entry starts the cycle from b, so a's body runs while b is still
// evaluating: a's class statement reads the static symbol table Sub inherits
// through a namespace import, and Sub itself is still in its temporal dead
// zone. Node throws for `ns.Sub`; folding the inherited key would drop that
// read, so the build refuses.
// @exit: 1
import { start } from "./b.ts";

console.log(start());
