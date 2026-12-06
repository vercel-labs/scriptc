export function aValue() {
  return 1;
}

export const aConst = 2;

import * as b from "./b.mjs";

export function viaB() {
  return b.bValue() + b.bConst;
}
