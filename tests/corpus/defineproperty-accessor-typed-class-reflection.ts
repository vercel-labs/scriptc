// An accessor descriptor installed through an untyped parameter over a
// declared TypeScript class field: the demoted field lives in the instance's
// property bag, so typed reads, reflection and serialization all answer the
// accessor as Node does.
class C {
  a = 1;
  b = 2;
}
function define(o: object): void {
  Object.defineProperty(o, "a", { get: function () { return 7; } });
}
const c = new C();
define(c);
console.log("typed", c.a, c.b);
console.log("untyped", (c as any).a, (c as any).b);
console.log("keys", Object.keys(c).join(","));
console.log("names", Object.getOwnPropertyNames(c).join(","));
const descriptor = Object.getOwnPropertyDescriptor(c, "a")!;
console.log("descriptor", typeof descriptor.get, descriptor.enumerable, descriptor.configurable);
console.log("entries", JSON.stringify(Object.entries(c)));
console.log("json", JSON.stringify(c));
console.log("in", "a" in c, Object.prototype.hasOwnProperty.call(c, "a"));
export {};
