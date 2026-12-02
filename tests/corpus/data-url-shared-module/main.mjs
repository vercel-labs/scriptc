// The same data: URL imported from two directories is one module, keyed by
// the URL as Node keys it: its side effect runs once and its state is shared.
import { a } from "./a/one.mjs";
import { b } from "./b/two.mjs";

console.log("share", a, b);
