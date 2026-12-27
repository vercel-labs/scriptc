// A runtime-optional string (an unchecked index read) in a relational
// comparison: each operand is read in source order, so the right operand's
// side effects cannot change the value the left operand read.
const xs = ["b"];
let s = xs[0];
const kept = s < ((s = "y"), "c");
console.log("snapshot", kept, s);

// The same shape where the left operand is absent: the comparison is false
// however the right operand leaves the variable.
let t = xs[1];
const absent = t < ((t = "0"), "b");
console.log("absent", absent, t);
