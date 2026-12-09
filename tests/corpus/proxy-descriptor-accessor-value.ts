// A getOwnPropertyDescriptor trap that answers a typed class instance: Node
// reads the descriptor's fields with a property Get, so an accessor-backed
// `value` runs (and can validate) before the descriptor is materialized.
class ValidatedDescriptor {
  readonly writable = true;
  readonly enumerable = true;
  readonly configurable = true;
  raw: number;
  constructor(raw: number) {
    this.raw = raw;
  }
  get value(): number {
    if (this.raw < 0) throw new RangeError("negative value");
    return this.raw + 1;
  }
}
const target: Record<string, unknown> = {};
const handler = {
  getOwnPropertyDescriptor(_t: any, _k: any): any {
    return new ValidatedDescriptor(1);
  },
};
const proxy = new Proxy(target, handler);
const descriptor = Object.getOwnPropertyDescriptor(proxy, "x");
console.log("value=" + String(descriptor?.value));
console.log("writable=" + String(descriptor?.writable));
console.log("enumerable=" + String(descriptor?.enumerable));
console.log("configurable=" + String(descriptor?.configurable));
