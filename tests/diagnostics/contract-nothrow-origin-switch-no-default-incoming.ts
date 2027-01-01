// With no default case and no case matching, the call sees the value the
// switch received; that incoming write is the origin.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function fromSwitch(value: string, kind: number): number {
  let alias = value;
  switch (kind) {
    case 1:
      alias = "fallback";
      break;
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(fromSwitch(words[1]!, 2));
