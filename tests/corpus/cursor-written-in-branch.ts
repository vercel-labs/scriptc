// A cursor written outside the increment is not bounded by the counter; the
// ordinary copy keeps its index checks.
function fill(a: number[], lo: number, hi: number): void {
  let i = 0;
  for (let k = lo; k < hi; k++) {
    if (k === 2) i = 50;
    a[k] = a[k]! + 1;
    a[i] = k;
    i++;
  }
}

const a: number[] = [10, 11, 12, 13, 14];
fill(a, 0, 5);
console.log(a.length, a[50]);
