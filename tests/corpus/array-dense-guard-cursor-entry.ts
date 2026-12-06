// A cursor index declared before a dense loop is proven non-negative and at
// most the counter at entry. A fractional entry value takes the ordinary
// copy, which writes the fractional property and none of the slots.
function compact(a: number[], lo: number, hi: number, start: number): number {
  let i = start;
  for (let j = lo; j < hi; j++) {
    const v = a[j] ?? 0;
    if (v < 0) {
      a[i] = v;
      i++;
    }
  }
  return i;
}

const a: number[] = [0, -1, 2, -3, 4];
console.log(compact(a, 0, 5, 0.5));
console.log(a.join(","));
