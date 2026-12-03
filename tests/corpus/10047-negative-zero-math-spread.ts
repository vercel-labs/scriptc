// A module array holding -0: Math.min keeps the sign of zero, as Node does.
// The same array is deliberately not an Int32 source: -0 is not
// representable in Int32, and a store conversion would turn it into 0.
const values = [-0, 1];
const lo = Math.min(...values);
const hi = Math.max(...values);
console.log(Object.is(lo, -0), 1 / lo, Object.is(hi, 1), hi);
