// An imported `const` whose only write stores a number literal is an int32
// source, like a local const: the Int32 slot and argument take it.
import type { Int32 } from "@scriptc/types";
import { SPACE, TAB } from "./consts.js";

function width(columns: number): number {
  return columns * 8;
}

function advance(columns: Int32): number {
  return columns + 1;
}

const space: Int32 = SPACE;
let tab: Int32 = 0;
tab = TAB;
console.log(space, tab, width(space), advance(tab), advance(space));
