// A function's object read through its declared type at a typed slot is one
// object: writing through the typed name is visible to the object the
// function stored, and a second read is the same object.
import { make, read } from "./lib.js";
const box = make();
box.current = "element";
console.log("box", box.current);
const again = read();
console.log("same", box === again);
console.log("again", again.current);
again.current = "second";
console.log("box again", box.current);
