// A NoThrow function's widened parameter is traced to the call site chain
// that supplies the possibly-missing value: an element the forEach callback
// receives reaches `truncate`, whose parameter widens `widthOf`'s.
import type { NoThrow } from "@scriptc/types";

function widthOf(text: string): NoThrow<number> {
  return text.length;
}

function truncate(text: string, columns: number): string {
  return widthOf(text) <= columns ? text : "";
}

const names = ["alpha", undefined] as unknown as string[];
names.forEach((name) => {
  const alias = name;
  console.log(truncate(alias, 4));
});
