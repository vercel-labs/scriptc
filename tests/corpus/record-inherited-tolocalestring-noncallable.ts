// Object.prototype.toLocaleString runs this.toString(). A record whose own
// toString holds a value that is not callable throws Node's TypeError there,
// instead of answering "[object Object]" for the method the own entry
// shadows.
const numberField = { toString: 42 };
const stringField = { toString: "text" };
const booleanField = { toString: true };
const recordField = { toString: { note: "not callable" } };
const arrayField = { toString: [1, 2] };
const counts: Record<string, number> = { a: 1 };
const callable = { toString: () => "own toString" };

/** The call's answer, or Node's error for a callee that is not callable:
 * a TypeError whose message ends "is not a function". */
function attempt(run: () => string): string {
  try {
    return run();
  } catch (error) {
    const message = (error as Error).message;
    return error instanceof TypeError && message.endsWith(" is not a function")
      ? "TypeError"
      : (error as Error).name + ": " + message;
  }
}

console.log(attempt(() => numberField.toLocaleString()));
console.log(attempt(() => stringField.toLocaleString()));
console.log(attempt(() => booleanField.toLocaleString()));
console.log(attempt(() => recordField.toLocaleString()));
console.log(attempt(() => arrayField.toLocaleString()));

// A key added to an index-signature record at run time shadows the built-in
// the same way, and deleting it brings the built-in back.
console.log(attempt(() => counts.toLocaleString()));
counts["toString"] = 5;
console.log(attempt(() => counts.toLocaleString()));
delete counts["toString"];
console.log(attempt(() => counts.toLocaleString()));

// A callable own toString answers through the built-in's this.toString(),
// and the record's own calls answer it too.
console.log(attempt(() => callable.toLocaleString()));
console.log(callable.toLocaleString(), callable.toString());
