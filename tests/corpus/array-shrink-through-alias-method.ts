// A shrinking method called through another name for the array voids the
// entry-time prefix proof.
function fill(a: number[], n: number): void {
  const b = a;
  for (let i = 0; i < n; i++) {
    a[i] = (a[i] ?? 0) + 1;
    if (i === 0) b.splice(0, 1);
  }
}

const a: number[] = [10, 11, 12, 13];
fill(a, 4);
console.log(a.length, a.join(","));
