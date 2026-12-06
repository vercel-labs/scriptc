// An array method on another array can run a callback that shrinks the
// guarded array through a global, so the ordinary copy must run.
const g: number[] = [10, 11, 12, 13];
let armed = true;
function fill(n: number): void {
  const scratch: number[] = [1];
  for (let i = 0; i < n; i++) {
    g[i] = (g[i] ?? 0) + 1;
    scratch.forEach(() => {
      if (armed) {
        armed = false;
        g.length = 1;
      }
    });
  }
}

fill(4);
console.log(g.length, g.join(","));
