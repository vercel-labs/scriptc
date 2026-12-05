// A demoted derived field's initializer must define an own data property:
// a configurable accessor a base constructor installed under the same name
// is replaced, not assigned through.
function install(o: any): void {
  Object.defineProperty(o, "x", {
    configurable: true,
    get(): string {
      return "getter";
    },
    set(value: unknown): void {
      console.log("setter called", value);
    },
  });
}
class Base {
  constructor() {
    install(this);
  }
}
class Derived extends Base {
  x: any = 42;
}
const d = new Derived();
const desc = Object.getOwnPropertyDescriptor(d, "x");
console.log("value", d.x);
console.log(
  "descriptor",
  desc === undefined ? "none" : "value" in desc ? desc.value : "accessor",
);
