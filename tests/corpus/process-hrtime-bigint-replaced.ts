// Replacing process.hrtime.bigint is observable: every call site sees the
// replacement (directly, through a cast, and through an untyped alias), and
// the original function value still reads the clock.
const original = process.hrtime.bigint;
console.log(typeof original(), original() > 0n);

(process.hrtime as any).bigint = () => 42n;
console.log(process.hrtime.bigint());
console.log(typeof process.hrtime.bigint);

const held: any = process.hrtime;
held.bigint = () => 7n;
console.log(process.hrtime.bigint(), held.bigint());

// Restoring the original brings the clock back.
(process.hrtime as any).bigint = original;
console.log(process.hrtime.bigint() > 0n, process.hrtime.bigint === original);
