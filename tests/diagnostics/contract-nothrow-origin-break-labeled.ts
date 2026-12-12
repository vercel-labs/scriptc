// A labeled break carries its writes out of both loops to the call after
// them, so the origin names the value written on that path.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function fromLabeledBreak(value: string, flag: boolean): number {
  let alias = "fallback";
  outer: while (flag) {
    while (flag) {
      alias = value;
      break outer;
    }
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(fromLabeledBreak(words[1]!, true));
