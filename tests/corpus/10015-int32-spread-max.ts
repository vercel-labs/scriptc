// `Math.max(...xs)` over an array of integer literals is the largest of
// those literals: an int32 source.
import type { Int32 } from "@scriptc/types";

const sizes = [1024, 4096, 256];
const floors = [3, 1, 2];
let largest: Int32 = 0;
largest = Math.max(...sizes);
let smallest: Int32 = 0;
smallest = Math.min(...floors);
let empty: Int32 = Math.max(...[]) | 0;
console.log(largest, smallest, empty, Math.max(...sizes) + Math.min(...floors));
