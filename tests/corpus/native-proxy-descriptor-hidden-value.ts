// A getOwnPropertyDescriptor trap hides a configurable object-valued property
// of the target. The target's descriptor copy is released once, so the value
// the target still holds stays alive: the reads below see it. A second release
// frees it, and the sanitized lane reports the use after free instead.
const value = { n: 7 };
const target: Record<string, unknown> = { x: value };
const proxy = new Proxy(target, {
  getOwnPropertyDescriptor() {
    return undefined;
  },
});

const descriptor = Object.getOwnPropertyDescriptor(proxy, "x");
console.log("hidden", descriptor === undefined);
console.log("value", (target.x as { n: number }).n);
console.log("same", target.x === value);
