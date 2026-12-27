class Box {
  constructor(v) {
    this.v = v;
  }
}
function apply(f) {
  return f;
}
const earlier = apply(() => later);
const make = (v) => new Box(v);
const later = make(1);
console.log(earlier().v);
