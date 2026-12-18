// A constructor function's `prototype` is a live object: definitions there
// reach every instance, and replacing its [[Prototype]] does too.
function Counter(this: any, start: number) {
  this.n = start;
}
const proto: any = Counter.prototype;
Object.defineProperties(proto, {
  inc: { value: function (this: any) { this.n += 1; }, writable: true, configurable: true },
  label: { value: "counter", enumerable: true },
});
const c: any = new (Counter as any)(3);
c.inc();
c.inc();
console.log(c.n, proto.label, proto.constructor === Counter, Object.keys(proto).join(","));

function Base(this: any) {}
Base.prototype.greet = function (this: any) {
  return "hello " + this.n;
};
function Derived(this: any, n: number) {
  this.n = n;
}
Object.setPrototypeOf(Derived.prototype, Base.prototype);
const d: any = new (Derived as any)(7);
console.log(d.greet(), Object.getPrototypeOf(Derived.prototype) === Base.prototype);

Object.defineProperty(Derived.prototype, "tag", { value: "d", writable: false, configurable: false });
console.log(Derived.prototype.tag, Object.getOwnPropertyDescriptor(Derived.prototype, "tag")?.writable);
