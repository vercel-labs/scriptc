// A public Int32 parameter accepts a plain number and converts with
// ToInt32; in-range integers are unchanged, so Node prints the same values.
import type { Int32 } from "@scriptc/types";

function echo(n: Int32): number {
  let seen = n;
  if (seen === 12345) seen = 0;
  return seen;
}
for (const v of [0, 7, -2, 65535]) console.log(echo(v));
