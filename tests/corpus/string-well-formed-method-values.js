// String.prototype.isWellFormed / toWellFormed read as values: the interned
// prototype function runs on any receiver through RequireObjectCoercible and
// ToString, like the trim family the same table answers.
const isWellFormed = String.prototype.isWellFormed;
console.log(typeof isWellFormed, isWellFormed.call("valid"), isWellFormed.call("\uD800"));
const toWellFormed = String.prototype.toWellFormed;
console.log(typeof toWellFormed, toWellFormed.call("a\uD800b").length);
const fromInstance = "".isWellFormed;
console.log(typeof fromInstance, fromInstance.call("valid"), fromInstance.call(42));
console.log(String.prototype.isWellFormed === "".isWellFormed);
