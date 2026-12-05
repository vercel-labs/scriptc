// An untyped defineProperty data descriptor over a declared class field must
// change the native field (the view/commit path), not only the property bag:
// later typed reads, reflection and serialization see the new value.
class C {
  x = 1;
  y = 2;
}
function set(o: any): void {
  Object.defineProperty(o, "x", { value: 7 });
}
function add(o: any): void {
  Object.defineProperty(o, "z", { value: 9, enumerable: true });
}
const c = new C();
set(c);
console.log("typed", c.x, c.y);
console.log("untyped", (c as any).x, (c as any).y);
console.log("keys", Object.keys(c).join(","));
console.log("json", JSON.stringify(c));
add(c);
console.log("added", (c as any).z, Object.keys(c).join(","), JSON.stringify(c));
export {};
