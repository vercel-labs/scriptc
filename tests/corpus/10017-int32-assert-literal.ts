// `as Int32` is accepted on an integer literal; the value is unchanged.
import type { Int32 } from "@scriptc/types";

const a = 5 as Int32;
const b = -3 as Int32;
const c = (0x20) as Int32;
console.log(a, b, c);
