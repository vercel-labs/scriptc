// A getOwnPropertyDescriptor trap answers a typed descriptor whose `value`
// getter adds thousands of properties to the Proxy target. Reading the
// descriptor's fields runs that getter, which reallocates the target's
// property dictionary; the invariant check must read the target's own
// descriptor afterwards, not a pointer taken before the getter ran.
class GrownDescriptor {
  readonly writable = true;
  readonly enumerable = true;
  readonly configurable = true;
  target: Record<string, unknown>;
  constructor(target: Record<string, unknown>) {
    this.target = target;
  }
  get value(): number {
    for (let i = 0; i < 20000; i++) this.target["k" + i] = i;
    return 1;
  }
}
const target: Record<string, unknown> = { x: 0 };
const handler = {
  getOwnPropertyDescriptor(_t: any, _k: any): any {
    return new GrownDescriptor(target);
  },
};
const proxy = new Proxy(target, handler);
const descriptor = Object.getOwnPropertyDescriptor(proxy, "x");
console.log("value=" + String(descriptor?.value));
console.log("keys=" + (Object.keys(target).length > 20000));
