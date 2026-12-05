// The property bag tracks a class field's presence: after an untyped delete
// removes it, a dynamic read answers undefined instead of the value the
// native slot still holds.
import { define, drop, report } from "./hidden.mjs";
class Item {
  name = "x";
  removable = "r";
  other = 1;
}
const item = new Item();
define(item);
drop(item);
report(item);
