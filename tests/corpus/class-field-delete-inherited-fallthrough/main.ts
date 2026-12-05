// After an untyped delete removes a tracked own field, a dynamic read falls
// through to the class prototype, as Node's [[Get]] does.
import { define, drop, report } from "./hidden.mjs";

class Item {
  name: any = "x";
  removable: any = "r";
  other: any = 1;
}
(Item.prototype as any).name = "inherited";
const item = new Item();
report(item);
define(item);
drop(item);
report(item);
