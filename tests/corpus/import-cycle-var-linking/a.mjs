import { probe } from "./b.mjs";
export var x;
export function readX() { return x; }
export function assignX(v) { x = v; }
console.log("a:" + probe());
x = "a-done";
console.log("a-end:" + readX());
