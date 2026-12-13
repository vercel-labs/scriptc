// A readonly tuple's rest position after the required prefix is absent when
// the value stops at the prefix.
const f: readonly [string, ...string[]] = ["f"];
let b;
b = f[1];
console.log("readonly", b === undefined, b);
console.log("past", f[4] === undefined);
