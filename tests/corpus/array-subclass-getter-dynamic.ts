// A getter declared on an Array subclass answers through a dynamic value:
// the class branches must stay in the receiver set even though the value's
// static type is an array.
class Sums extends Array<number> {
  get total(): number {
    let sum = 0;
    for (let i = 0; i < this.length; i++) sum += this[i]!;
    return sum;
  }
}
const sums: any = new Sums();
sums.push(1, 2, 3);
const key: any = "total";
console.log(sums.length, sums.total, sums[key]);
