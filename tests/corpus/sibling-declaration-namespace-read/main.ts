// A namespace read of a name the copy's JavaScript does not export: Node's
// module namespace object has no such property, so the read is undefined.
// Only a static named import of the missing name is a link-time SyntaxError.
import * as statically from "./deps/d1-slider.js";

const dynamically = await import("./deps/d1-slider.js");

console.log(typeof statically.make, statically.make === undefined);
console.log(typeof dynamically.make, dynamically.make === undefined);
console.log(statically.part(), dynamically.part());
