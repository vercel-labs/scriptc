// A cursor declared before the loop with an entry value above the counter's
// start must fail the entry test and take the ordinary copy, which extends
// the array exactly as Node does.
function fill(a: number[], lo: number, hi: number): void {
  let i = 100;
  for (let k = lo; k < hi; k++) {
    a[k] = a[k]! + 1;
    a[i] = k;
    i++;
  }
}

const a: number[] = [10, 11, 12];
fill(a, 0, 3);
console.log(a.length, a[100], a[102]);
