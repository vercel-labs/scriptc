interface Adder {
  addAll<T>(a: number, ...xs: T[]): string;
}
class Sum implements Adder {
  addAll<T>(a: number, ...xs: T[]): string {
    return `${a}:${xs.length}:${xs.join(",")}`;
  }
}
const one = [1, 2];
const two = [3, 4];
function go(a: Adder, first: number[], second: number[]) {
  return a.addAll(0, ...first, ...second);
}
console.log(go(new Sum(), one, two));
