// A defaulted destructuring reads the property once, as JS's GetValue does:
// after an untyped delete the read reaches the prototype getter, which must
// not run a second time for the default's test.
import { Item, dropCount, dropText } from "./hidden.mjs";
let calls = 0;
Object.defineProperty(Item.prototype, "text", {
  configurable: true,
  get() {
    calls += 1;
    return calls === 1 ? "first" : "second";
  },
});
const item = new Item();
dropText(item);
const { text = "default" } = item;
console.log("getter", text, calls);
const other = new Item();
dropCount(other);
const { count = 42 } = other;
console.log("absent", count);
