// A break inside a switch nested in a loop leaves the switch; the loop's
// own break then carries the written value to the call after the loop.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function fromSwitch(value: string, kind: number): number {
  let alias = "fallback";
  while (true) {
    switch (kind) {
      case 1:
        alias = value;
        break;
      default:
        alias = "other";
    }
    break;
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(fromSwitch(words[1]!, 1));
