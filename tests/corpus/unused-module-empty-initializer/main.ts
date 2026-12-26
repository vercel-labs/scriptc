// The imported module's top level is a folded constant: after the strip its
// initializer has no work left, so the initializer, its guard and its globals
// must go without changing the output.
import "./empty.ts";
import { used } from "./used.ts";

console.log(used());
