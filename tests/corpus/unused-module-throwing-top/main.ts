// @exit: 1
// A top-level throw is observable: the unused module's initializer stays,
// so the program exits 1 as Node does instead of reaching main's print.
import { used } from "./barrel.ts";

console.log(used());
