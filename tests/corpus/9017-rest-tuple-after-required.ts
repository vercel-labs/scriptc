// A rest position after a required prefix is absent when the tuple value
// stops at the prefix: Node reads undefined, so an untyped let keeps it.
const f: [string, ...string[]] = ["f"];
let b;
b = f[1];
console.log("rest1", b === undefined, b);
console.log("past", f[5] === undefined);
