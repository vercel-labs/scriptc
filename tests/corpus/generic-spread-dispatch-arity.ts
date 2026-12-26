interface Adder {
  addAll<T>(a: number, ...xs: T[]): string;
}
class Sum implements Adder {
  addAll<T>(a: number, ...xs: T[]): string {
    return `${a}:${xs.length}`;
  }
}
const one = [1, 2];
function go2(a: Adder) {
  return a.addAll(0, one);
}
function go1(a: Adder) {
  return a.addAll(0, ...one);
}
console.log(go2(new Sum()), go1(new Sum()));
