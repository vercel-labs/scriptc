// A dynamically typed method call on an alias can shrink the guarded array;
// the prefix proof accepts only operations it can prove effect-free, so the
// ordinary copy keeps its checks.
const arr: number[] = [10, 11, 12, 13];
let armed = true;
function fill(a: number[], rec: any, n: number): void {
  for (let i = 0; i < n; i++) {
    a[i] = (a[i] ?? 0) + 1;
    if (armed) {
      armed = false;
      rec.pop();
    }
  }
}

fill(arr, arr, 4);
console.log(arr.length, arr.join(","));
