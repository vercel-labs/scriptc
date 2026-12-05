// Object.defineProperty answers its target. Through an untyped parameter an
// accessor descriptor over a class instance must answer the instance, not a
// property bag, so the caller can read it and chain on the result.
class Widget {
  constructor() {
    this.value = 1;
  }
}
function define(o) {
  return Object.defineProperty(o, "x", { get() { return 2; } });
}
const w = new Widget();
const ret = define(w);
console.log("identity", ret === w, ret.value, w.x);
const w2 = new Widget();
console.log("chained", define(w2).value === 1);
