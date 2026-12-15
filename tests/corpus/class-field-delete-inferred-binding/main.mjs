// An inferred binding that stores a read of a field an untyped delete can
// remove holds what Node stores: undefined, not a checked conversion of the
// checker's field type.
import { Item, dropCount, dropText } from "./hidden.mjs";
const item = new Item();
dropText(item);
const atModule = item.text;
console.log("module const", atModule);
function read() {
  const local = item.text;
  console.log("local const", local);
}
read();
function assign() {
  let held = "start";
  held = item.text;
  console.log("local assignment", held);
}
assign();
let moduleHeld = "start";
moduleHeld = item.text;
console.log("module assignment", moduleHeld);
dropCount(item);
const count = item.count;
console.log("number const", count);
console.log("number default", count ?? "absent");
