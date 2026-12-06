// An indirect callback can shrink the array mid-loop. The entry-time prefix
// proof is void, so the ordinary copy keeps its bounds and length updates.
type Shrink = (x: number[]) => void;
let armed = true;
function shrink(x: number[]): void {
  if (armed) {
    armed = false;
    x.length = 1;
  }
}
function fill(a: number[], cb: Shrink, n: number): void {
  for (let i = 0; i < n; i++) {
    a[i] = (a[i] ?? 0) + 1;
    cb(a);
  }
}

const a: number[] = [10, 11, 12, 13];
fill(a, shrink, 4);
console.log(a.length, a.join(","));
