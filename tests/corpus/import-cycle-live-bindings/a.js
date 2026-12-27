import { readB } from "./b.js";
export let count = 1;
export function bump() {
  count++;
}
export function combined() {
  return count + readB();
}
