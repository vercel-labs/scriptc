// A guarded dense loop's entry test must reject limits that cannot become an
// integer: NaN, both infinities and a magnitude past 2^53 take the ordinary
// copy, which stops at the array's length exactly as Node does.
function fill(a: number[], lo: number, limit: number): void {
  for (let i = lo; i < limit; i++) {
    if (i >= a.length) break;
    a[i] = (a[i] ?? 0) + 1;
  }
}

function run(limit: number): string {
  const a: number[] = [1, 2, 3];
  fill(a, 0, limit);
  return a.join(",");
}

console.log(run(Number.POSITIVE_INFINITY));
console.log(run(Number.NEGATIVE_INFINITY));
console.log(run(Number.NaN));
console.log(run(1e100));
console.log(run(2));
