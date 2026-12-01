class Widget { constructor() { this.value = 1; } }
function defineOnce(o) {
  Object.defineProperty(o, "x", { get() { return 2; } });
  return o;
}
const w = new Widget();
const ret = defineOnce(w);
console.log("identity", ret === w, ret.value, w.x);
const w2 = new Widget();
console.log("chained", defineOnce(w2).value === 1);
