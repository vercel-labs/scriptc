// A local conditionally reassigned to a non-missing literal before the call:
// the NoThrow origin names the value that can actually be missing, not the
// literal written on the guarded path.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function measure(value: string, flag: boolean): number {
  let alias = value;
  if (flag) alias = "fallback";
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(measure(words[1]!, true));
