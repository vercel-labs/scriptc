// A switch with no default leaves the incoming value in place when no case
// matches. The origin must not name a write from a case that did not run.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function fromSwitch(value: string, other: string, kind: number): number {
  let alias = value;
  switch (kind) {
    case 1:
      alias = other;
      break;
  }
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(fromSwitch(words[1]!, words[0]!, 2));
