// A computed delete can remove any name, so every JavaScript class family
// may lose a field. A statically typed read answers undefined for the
// removed field and keeps the others, including for a class that never
// reaches untyped code.
import { Plain, Tracked, get, remove } from "./hidden.mjs";
const tracked = new Tracked();
remove(tracked, "count");
console.log("tracked", tracked.text, tracked.count, tracked.flag);
console.log("dynamic", get(tracked, "text"), get(tracked, "count"));
const plain = new Plain();
console.log("plain", plain.text, plain.count, plain.flag);
const again = new Plain();
again.text = "changed";
console.log("plain again", again.text, plain.text);
