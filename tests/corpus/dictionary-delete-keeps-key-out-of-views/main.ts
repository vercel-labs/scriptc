// A typed delete removes the key from the record's overflow map; a later
// dynamic view must not merge the kept source and restore it.
import { make } from "./hidden.mjs";
const rec: Record<string, string> = make();
delete rec["secret"];
const view: any = rec;
console.log(view["secret"], JSON.stringify(view), Object.keys(view).join(","));
console.log(new URLSearchParams(rec).toString());
