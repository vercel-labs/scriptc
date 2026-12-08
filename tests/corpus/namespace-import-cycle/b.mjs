import { aValue } from "./a.mjs";

export function bValue() {
  return aValue() + 1;
}

export const bConst = 3;
