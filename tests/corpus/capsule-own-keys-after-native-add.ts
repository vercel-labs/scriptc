class Point {
  x: number = 1;
  y: number = 2;
}
const p: any = new Point();
const dyn: any = p as unknown;
// (1) materialise the capsule's view through a dynamic read.
const seen = dyn.x;
console.log("read:", seen);
// (2) add a property through the native source (the static object).
p.z = 3;
// (3) own-property checks through the capsule must see it, as Node does.
console.log("own x:", Object.hasOwn(dyn, "x"));
console.log("own z:", Object.hasOwn(dyn, "z"));
console.log("in z:", "z" in dyn);
