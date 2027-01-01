// A write followed by break inside a loop reaches the call after the loop;
// the origin names that value.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function fromLoop(value: string, flag: boolean): number {
  let alias = "fallback";
  while (flag) {
    alias = value;
    break;
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(fromLoop(words[1]!, true));
