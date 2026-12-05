import { define, drop } from "./hidden.mjs";
class Item {
  native: any = "n";
  demoted: any = "d";
}
const item = new Item();
define(item);
drop(item);
console.log("static", item.native, item.demoted);
console.log("dynamic", (item as any).native, (item as any).demoted);
