// A dense loop's entry test must fail when the array's hole-free prefix is
// shorter than the loop's bound: the ordinary copy keeps reading the holes
// as missing elements.
function sumBelow(a: number[], lo: number, hi: number): number {
  let total = 0;
  for (let i = lo; i < hi; i++) total += a[i] ?? -1;
  return total;
}

const a: number[] = [];
a[0] = 4;
a[2] = 7;
console.log(sumBelow(a, 0, 5));
console.log(sumBelow(a, 0, 3));
