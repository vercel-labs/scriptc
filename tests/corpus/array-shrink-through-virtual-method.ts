// A virtual method call can dispatch to an override that shrinks the array
// through a global, so the ordinary copy must keep its checks.
const arr: number[] = [10, 11, 12, 13];
let armed = true;
class Base {
  act(): void {}
}
class Grow extends Base {
  act(): void {
    if (armed) {
      armed = false;
      arr.length = 1;
    }
  }
}
class Noop extends Base {
  act(): void {}
}
function fill(a: number[], o: Base, n: number): void {
  for (let i = 0; i < n; i++) {
    a[i] = (a[i] ?? 0) + 1;
    o.act();
  }
}

const flag = process.argv.length >= 0;
const o: Base = flag ? new Grow() : new Noop();
fill(arr, o, 4);
console.log(arr.length, arr.join(","));
