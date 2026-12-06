// A cursor incremented twice per pass is not bounded by the counter, so the
// ordinary copy must run and its index checks must stay.
function fill(a: number[], lo: number, hi: number): void {
  let i = 0;
  for (let k = lo; k < hi; k++) {
    a[k] = a[k]! + 1;
    a[i] = k;
    i++;
    i++;
  }
}

const a: number[] = [10, 11, 12, 13, 14];
fill(a, 0, 5);
console.log(a.length, a.join(","));
