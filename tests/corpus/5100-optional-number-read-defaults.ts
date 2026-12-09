// An optional number read answers its default only for a missing element
// (out of range, a hole, a negative or fractional index), and keeps every
// stored number, NaN included. A dynamic array view elsewhere in the program
// makes number arrays ones that could hold a foreign element, so the reads
// take the checked path; their values must still match Node's exactly.

// The dynamic view: an `any[]` parameter may be a caller's native array, so
// every number array in the program could hold a foreign element and the
// reads take the checked path.
function remember(path: any[] = []): void {
  path.push("seen");
}
remember();

const nums: number[] = [3.5, 0, -2];
const holes: number[] = [];
holes[2] = 9;

function at(arr: readonly number[], i: number): number {
  return arr[i] ?? 0;
}
function pair(arr: readonly number[], i: number): number {
  return (arr[i] ?? 1) + (arr[i + 1] ?? 1);
}
console.log(at(nums, 0), at(nums, 2), at(nums, 3), at(nums, -1), at(nums, 1.5));
console.log(at(holes, 0), at(holes, 1), at(holes, 2), at(holes, 3));
console.log(pair(nums, 0), pair(nums, 2), pair(nums, 3));
const nan: number[] = [NaN, 1];
console.log(at(nan, 0) !== at(nan, 0), at(nan, 1));

// A nested read whose receiver is a read: absent either way takes the default.
const frames: number[][] = [[10, 20]];
console.log(frames[0]?.[1] ?? 0, frames[1]?.[0] ?? 0, frames[0]?.[5] ?? -1);

// The same read behind a class field, the ternary form.
class Track {
  frames: number[][] = [[1, 2]];
  second(i: number): number {
    return this.frames[i] !== undefined ? this.frames[i][1] : 0;
  }
}
console.log(new Track().second(0), new Track().second(1));

// Reads consumed as comparisons, and as stores into another number array.
const into: number[] = [100, 100, 0, 0, 0, 0];
function unionInto(into: number[], r: number[]): void {
  if (r[2] < into[0]) into[0] = r[2];
  if (r[3] < into[1]) into[1] = r[3];
  if (r[4] > into[2]) into[2] = r[4];
  if (r[5] > into[3]) into[3] = r[5];
}
unionInto(into, [0, 0, 5, 7, 20, 20]);
console.log(into.join(","));

// A read through a call that takes the union value itself.
function keep(v: number | undefined): string {
  return v === undefined ? "none" : String(v);
}
console.log(keep(nums[1]), keep(nums[7]));
