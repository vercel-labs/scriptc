// Extracting a symbol-keyed method evaluates a side-effecting receiver once,
// as Node does (a call receiver runs a single time).
const K = Symbol.for("k");
class Base {
  [K](): string {
    return "base";
  }
}
class Sub extends Base {
  [K](): string {
    return "sub";
  }
}
let calls = 0;
const recv = (): Base => {
  calls += 1;
  return new Sub();
};
const m = recv()[K];
console.log(typeof m, calls);
