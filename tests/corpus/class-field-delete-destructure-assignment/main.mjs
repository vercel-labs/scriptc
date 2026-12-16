// Defaulted destructuring ASSIGNMENT reads the property once, as JS's
// GetValue does: after an untyped delete the read reaches the prototype
// getter, which must not run a second time for the default's test.
import { Item, dropList, dropText } from "./hidden.mjs";
const item = new Item();
let calls = 0;
Object.defineProperty(Item.prototype, "text", {
  configurable: true,
  get() {
    calls += 1;
    return calls === 1 ? "first" : "second";
  },
});
dropText(item);
let f;
({ text: f = "default" } = item);
console.log("object", f, calls);
let listCalls = 0;
Object.defineProperty(Item.prototype, "list", {
  configurable: true,
  get() {
    listCalls += 1;
    return listCalls === 1 ? [10, 20] : [30, 40];
  },
});
dropList(item);
let a, b;
[a = 9, b = 8] = item.list;
console.log("array", a, b, listCalls);
