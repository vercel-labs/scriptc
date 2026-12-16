import { leafTable } from "./leaf.ts";

let count: number = leafTable.size;
export const middleTable = { count };

export function middle(): number {
  return count + middleTable.count;
}
