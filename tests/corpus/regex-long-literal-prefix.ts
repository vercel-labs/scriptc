// A long literal prefix takes the Horspool skip path: the shift is the
// decoded run's byte length, so a run well past 255 bytes must still move
// the search forward.
const prefix = "a".repeat(32766);
const pattern = new RegExp(prefix);
const subject = "b".repeat(100000);
console.log(pattern.test(subject));
console.log(new RegExp(prefix + "b").test(prefix + "b"));
console.log(new RegExp(prefix + "b").test(prefix + "c"));
