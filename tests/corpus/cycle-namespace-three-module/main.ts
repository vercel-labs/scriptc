// A THREE-module ring (a → b → c → a) whose members read each other through
// namespace imports at their top levels: Node evaluates c, b, a, so every
// read observes an initialized export and the printed sum is 3.
import { a } from "./a.ts";

console.log(a);
