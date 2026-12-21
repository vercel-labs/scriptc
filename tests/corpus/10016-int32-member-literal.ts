// An Int32 object-type member converts every store with ToInt32; in-range
// integers are unchanged, so Node prints the same values.
import type { Int32 } from "@scriptc/types";

type Style = { id: Int32; name: string };
const style: Style = { id: 3, name: "a" };
console.log(style.id, style.name);
style.id = 4;
console.log(style.id);
const again: Style = { id: 0x20, name: "b" };
console.log(again.id, again.name);
