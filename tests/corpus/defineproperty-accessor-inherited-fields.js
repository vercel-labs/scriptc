class Base {
  constructor() {
    this.baseField = 1;
    this.other = "o";
  }
}
class Sub extends Base {
  constructor() {
    super();
    this.map = null;
  }
}
function define(o) {
  Object.defineProperty(o, "map", { get() { return 7; } });
  return o;
}
const s = define(new Sub());
console.log("keys", Object.keys(s).join(","));
console.log("json", JSON.stringify(s));
console.log("values", s.baseField, s.other, s.map);
console.log("in", "baseField" in s, "map" in s);
