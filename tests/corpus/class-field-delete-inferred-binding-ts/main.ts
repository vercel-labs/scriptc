// The same inferred bindings in a TypeScript entry: the module binding and a
// function's binding take the read's undefined arm.
import { Item, drop } from "./hidden.mjs";
const item = new Item();
drop(item);
const atModule = item.text;
console.log("module const", atModule);
const countAtModule = item.count;
console.log("module number", countAtModule);
function read() {
  const local = item.text;
  const count = item.count;
  console.log("local const", local, count);
}
read();
