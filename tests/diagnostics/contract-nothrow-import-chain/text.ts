import type { NoThrow } from "@scriptc/types";

export function widthOf(text: string): NoThrow<number> {
  return text.length;
}

export function truncate(text: string, columns: number): string {
  return widthOf(text) <= columns ? text : "";
}
