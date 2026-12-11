// Replacing process.hrtime.bigint is observable at every shape a program can
// write it: a direct cast, an inferred alias, a bracket key, and
// defineProperty. Every direct call site must see the replacement, as Node.
const original = process.hrtime.bigint;
console.log(typeof original(), original() > 0n);

(process.hrtime as any).bigint = () => 42n;
console.log(process.hrtime.bigint(), process.hrtime.bigint === (process.hrtime as any).bigint);

const alias = process.hrtime;
alias.bigint = () => 43n;
console.log(process.hrtime.bigint(), alias.bigint());

(process.hrtime as any)["bigint"] = () => 44n;
console.log(process.hrtime.bigint());

globalThis.Object.defineProperty(process.hrtime, "bigint", {
  value: () => 45n,
  configurable: true,
  writable: true,
});
console.log(process.hrtime.bigint());

// Restoring the original brings the clock back.
(process.hrtime as any).bigint = original;
console.log(process.hrtime.bigint() > 0n, process.hrtime.bigint === original);
