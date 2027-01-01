// Two writes that can both be missing reach the call: the diagnostic names
// the argument at the call instead of picking one.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function measure(first: string, second: string, flag: boolean): number {
  let alias = first;
  if (flag) alias = second;
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(measure(words[1]!, words[0]!, true));
