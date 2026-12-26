// The entry starts the cycle from b: b is in progress when a's body runs, and
// a's class statement reads b's registry-symbol binding before b declares it.
// Node throws the TDZ ReferenceError, so the program exits 1 with nothing on
// stdout; a folded key would print a value instead.
// @exit: 1
import { start } from "./b.ts";

console.log(start());
