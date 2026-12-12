// A loop may assign a non-missing literal before the call, but it may also
// not run: the origin names the value that reaches the call either way.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function measure(value: string, flag: boolean): number {
  let alias = value;
  while (flag) {
    alias = "fallback";
    flag = false;
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(measure(words[1]!, true));
