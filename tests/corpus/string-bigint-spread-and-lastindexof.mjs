function attempt(label, fn) {
  try {
    console.log(label, JSON.stringify(fn()));
  } catch (error) {
    console.log(label, error.name + ": " + error.message);
  }
}

// A BigInt typed array's elements are BigInts: ToNumber rejects them, so the
// non-empty forms throw and the empty forms spread no argument at all.
attempt("fromCharCode-i64", () => String.fromCharCode(...new BigInt64Array([65n])));
attempt("fromCharCode-u64", () => String.fromCharCode(...new BigUint64Array([65n])));
attempt("fromCodePoint-i64", () => String.fromCodePoint(...new BigInt64Array([65n])));
attempt("apply-i64", () => String.fromCharCode.apply(null, new BigInt64Array([65n])));
attempt("empty-i64", () => String.fromCharCode(...new BigInt64Array(0)));
attempt("empty-u64", () => String.fromCodePoint(...new BigUint64Array(0)));

// The number-typed array spread keeps its code-unit reading.
console.log("u8-spread", JSON.stringify(String.fromCharCode(...new Uint8Array([72, 105]))));

// The position form converts its search value with ToString like the one
// argument form.
console.log("position-undefined", "xundefinedy".lastIndexOf(undefined, 10));
console.log("position-number", "a123b123".lastIndexOf(123, 4));
console.log("position-string", "a123b123".lastIndexOf("123", 4));
console.log("position-past-end", "a123b123".lastIndexOf(123, 99));
console.log("one-undefined", "xundefinedy".lastIndexOf(undefined));
console.log("one-number", "a123b123".lastIndexOf(123));

// Node evaluates the receiver and both raw arguments before it converts the
// search value, so the position expression still runs when that conversion
// throws.
const order = [];
function receiverString() {
  order.push("receiver");
  return "abcabc";
}
function searchValue() {
  order.push("needle");
  return Symbol("n");
}
function positionValue() {
  order.push("position");
  return 3;
}
try {
  receiverString().lastIndexOf(searchValue(), positionValue());
} catch (error) {
  order.push(error.name + ": " + error.message);
}
console.log("order", order.join("|"));

// A throwing position conversion follows the search value's conversion.
const positionOrder = [];
function positionSymbol() {
  positionOrder.push("position");
  return Symbol("p");
}
try {
  "abc".lastIndexOf("b", positionSymbol());
} catch (error) {
  positionOrder.push(error.name + ": " + error.message);
}
console.log("position-order", positionOrder.join("|"));

// Spread iterates the typed array, so a detached view throws the values
// iterator's TypeError, while apply only reads its length and answers "".
const detachedSpread = new BigInt64Array([65n]);
detachedSpread.buffer.transfer();
attempt("detached-spread-i64", () => String.fromCharCode(...detachedSpread));
const detachedApply = new BigInt64Array([65n]);
detachedApply.buffer.transfer();
attempt("detached-apply-i64", () => String.fromCharCode.apply(null, detachedApply));
const detachedEmpty = new BigUint64Array(0);
detachedEmpty.buffer.transfer();
attempt("detached-empty-spread-u64", () => String.fromCodePoint(...detachedEmpty));

// `String.fromCharCode.apply(null, arr as any)`: the erased type takes the
// checked-dynamic array-like path, which reads the typed array's length and
// elements as JS values.
/** @param {any} list */
function applyCodes(list) {
  return String.fromCharCode.apply(null, list);
}
attempt("any-apply-i64", () => applyCodes(new BigInt64Array([65n])));
attempt("any-apply-empty-i64", () => applyCodes(new BigInt64Array(0)));
attempt("any-apply-empty-u64", () => applyCodes(new BigUint64Array(0)));

// The position form reads each variable before a later argument assigns it.
let snapshotSubject = "xyz";
let snapshotNeedle = "z";
function reassignOperands() {
  snapshotSubject = "zz";
  snapshotNeedle = "q";
  return 5;
}
console.log("snapshot", snapshotSubject.lastIndexOf(snapshotNeedle, reassignOperands()));

// A position call that returns nothing runs, then reads as the omitted position.
function voidPosition() {
  console.log("void-position called");
}
console.log("void-position", "aba".lastIndexOf("a", voidPosition()));

// An untyped spread iterates its source and converts each element with
// ToNumber, so a BigInt typed array throws and an empty one spreads nothing.
/** @param {any} list */
function spreadCodes(list) {
  return String.fromCharCode(...list);
}
/** @param {any} list */
function spreadCodePoints(list) {
  return String.fromCodePoint(...list);
}
attempt("any-spread-i64", () => spreadCodes(new BigInt64Array([65n])));
attempt("any-spread-u64", () => spreadCodePoints(new BigUint64Array([65n])));
attempt("any-spread-empty-i64", () => spreadCodes(new BigInt64Array(0)));
attempt("any-spread-empty-u64", () => spreadCodePoints(new BigUint64Array(0)));
attempt("any-spread-numbers", () => spreadCodes([72, 105]));
attempt("any-spread-u8", () => spreadCodePoints(new Uint8Array([72, 105])));

// apply checks the argument count before it converts any element: an
// over-limit list fails on its length (Node's stack RangeError, the native
// argument-limit error), never on the first BigInt.
const native = process.versions.v8 === undefined;
try {
  String.fromCharCode.apply(null, new BigInt64Array(1000001));
  console.log("over-limit-apply-i64 no throw");
} catch (error) {
  const limit = native ? error.code === "SC2020" : error instanceof RangeError;
  console.log("over-limit-apply-i64", limit ? "argument limit" : error.name + ": " + error.message);
}
