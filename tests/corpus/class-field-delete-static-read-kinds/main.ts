// A JavaScript class field keeps its slot after an untyped delete, but
// Node's [[Get]] answers the prototype value or undefined: a statically
// typed read must answer the same, for every field kind.
import { Item, dropItem, dropLiteral, readItem } from "./hidden.mjs";
const item = new Item();
console.log("before", item.text, item.count, item.flag, item.ref, item.list);
console.log("owner", item.owner.name, item.mix, item.maybe);
dropLiteral(item);
console.log("string", item.text);
console.log("number", item.count);
console.log("boolean", item.flag);
console.log("record", item.ref);
console.log("array", item.list);
console.log("class", item.owner);
console.log("union", item.mix);
console.log("undefined-armed", item.maybe);
console.log("dynamic", readItem(item, "text"), readItem(item, "count"), readItem(item, "mix"));
// A statically typed element read answers the same as the dotted read.
console.log("element", item["text"], item["count"], item["list"]);
// The absent value converts as Node's undefined does.
console.log("concat", item.text + "!");
console.log("arith", item.count + 1);
console.log("truthy", item.text ? "t" : "f");
console.log("nullish", item.text ?? "fallback");
console.log("template", `${item.text}`);
console.log("hasOwn", Object.prototype.hasOwnProperty.call(item, "text"));
console.log("in", "text" in item);
// A write after the delete creates the property again.
item.text = "again";
console.log("recreated", item.text, Object.prototype.hasOwnProperty.call(item, "text"));
// The delete is per instance.
const other = new Item();
console.log("other", other.text, other.count);
// Deleting one field twice answers undefined both times.
dropItem(other, "count");
console.log("once", other.count);
dropItem(other, "count");
console.log("twice", other.count);
