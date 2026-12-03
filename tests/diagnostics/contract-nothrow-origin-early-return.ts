// A write on a path that returns before the call cannot be its origin: the
// origin names the value that reaches the call after the return.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function measure(value: string, flag: boolean): number {
  let alias = value;
  if (flag) {
    alias = "fallback";
    return 0;
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(measure(words[1]!, false));
