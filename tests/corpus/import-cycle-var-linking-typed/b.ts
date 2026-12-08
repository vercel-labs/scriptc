import { readX, assignX } from "./a.ts";
console.log("b:" + readX());
assignX("bset");
export function probe() { return String(readX()); }
