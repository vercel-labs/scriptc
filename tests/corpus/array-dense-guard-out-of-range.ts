// A dense loop's entry test must fail when a covered index is past the
// hole-free prefix: writes below the bound extend the array exactly as the
// ordinary copy does.
function fill(a: number[], lo: number, hi: number): void {
  for (let i = lo; i < hi; i++) a[i] = (a[i] ?? 0) + 10;
}

const a: number[] = [];
a[0] = 1;
a[5] = 2;
fill(a, 0, 6);
console.log(JSON.stringify(a));
console.log(a.length);
