// The module still prints, but its only global is read by a function nothing
// calls: the global goes with the stripped assignment.
import "./m.ts";

console.log("main");
