import { probe } from "./b.ts";
export var x: string;
export function readX() { return x; }
export function assignX(v: string) { x = v; }
console.log("a:" + probe());
x = "a-done";
console.log("a-end:" + readX());
