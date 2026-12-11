// The same typed-slot identity as 10005, with a class instance in the field:
// a ref written through the typed name is the object the function stored, the
// class instance survives a second read, and a write through the second read
// reaches the first.
import { make, read, Engine } from "./lib.js";
const box = make();
const engine = new Engine();
engine.speed = 42;
box.current = engine;
console.log("box", box.current === engine);
const again = read();
console.log("same", box === again);
console.log("again", again.current === engine, (again.current as Engine).speed);
again.current = new Engine();
console.log("box again", box.current === again.current, box.current === engine);
