// A shorthand accessor descriptor ({ get }) over a declared TypeScript class
// field is the same accessor definition as { get: fn }.
class C {
  a = 1;
  b = 2;
}
function define(o: object): void {
  const get = function () { return 7; };
  Object.defineProperty(o, "a", { get });
}
const c = new C();
define(c);
console.log(c.a, c.b, Object.keys(c).join(","), JSON.stringify(c));
export {};
