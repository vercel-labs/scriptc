// A length write inside a guarded loop shrinks the hole-free prefix, so the
// entry-time proof is void and the ordinary copy must run.
function fill(a: number[], n: number): void {
  for (let i = 0; i < n; i++) {
    if (i === 3) a.length = 2;
    a[i] = (a[i] ?? 0) + 1;
  }
}

const a: number[] = [10, 11, 12, 13, 14, 15];
fill(a, 6);
console.log(a.length, a.join(","));
