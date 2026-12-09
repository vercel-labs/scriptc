// A dynamic function's `apply` read before the program has read any
// Function.prototype member still answers the one interned function, so the
// identity Node reports holds in both read orders.
const holder: any = function target(a: number, b: number): number {
  return a + b;
};
const early: any = holder.apply;
console.log(early === Function.prototype.apply);
console.log(early === holder.apply);
console.log(early.name, early.length);
console.log(early.call(holder, undefined, [2, 3]));
