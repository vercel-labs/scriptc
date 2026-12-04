import { readX, assignX } from "./a.mjs";
export var y;
console.log("b:" + readX());
assignX("bset");
export function probe() { return String(readX()); }
y = "b-done";
