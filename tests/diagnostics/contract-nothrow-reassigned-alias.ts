// A local alias reassigned before the call: the NoThrow diagnostic names the
// value that reaches the call, not the alias's declaration initializer.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function measure(value: string): number {
  let alias = "fallback";
  alias = value;
  return widthOf(alias);
}

const words = ["alpha", undefined] as unknown as string[];
console.log(measure(words[1]!));

function firstChar(text: string): NoThrow<string> {
  return text[0]!;
}

words.forEach((name) => {
  let local = "fallback";
  local = name;
  console.log(firstChar(local));
});
