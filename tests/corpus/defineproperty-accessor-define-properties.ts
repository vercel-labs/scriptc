// Object.defineProperties installs accessor descriptors for declared
// TypeScript class fields; both reads and reflection answer them.
class C {
  a = 1;
  b = 2;
}
function define(o: object): void {
  Object.defineProperties(o, {
    a: { get: function () { return 7; } },
    b: { get: function () { return 9; } },
  });
}
const c = new C();
define(c);
console.log(c.a, c.b, (c as any).a, (c as any).b);
console.log(Object.keys(c).join(","), JSON.stringify(c), JSON.stringify(Object.entries(c)));
export {};
