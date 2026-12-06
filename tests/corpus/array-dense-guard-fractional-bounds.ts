// A dense loop's start must be an exact integer; fractional bounds keep the
// ordinary property-lookup semantics on every access.
function bump(a: number[], lo: number, hi: number): void {
  for (let i = lo; i < hi; i++) a[i] = (a[i] ?? 0) + 1;
}

const a: number[] = [10, 20, 30];
bump(a, 0.5, 2.5);
console.log(a.join(","));
console.log(a[0.5]!);
console.log(a.length);
