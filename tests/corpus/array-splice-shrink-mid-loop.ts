// A splice inside a guarded loop may shrink the array through another name,
// so the entry-time prefix proof is void and the ordinary copy must run.
function fill(a: number[], n: number): void {
  for (let i = 0; i < n; i++) {
    if (i === 2) a.splice(0, 1);
    a[i] = (a[i] ?? 0) + 1;
  }
}

const a: number[] = [10, 11, 12, 13, 14];
fill(a, 5);
console.log(a.length, a.join(","));
