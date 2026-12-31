// Array.prototype.concat spreads a checked-dynamic argument when
// IsConcatSpreadable accepts it: an array spreads unless its
// @@isConcatSpreadable is false, any other object spreads only when it is
// true — its length and indexes are then read the way a spread of an
// array-like reads them, holes staying holes — and every other value lands
// as one element.
//
// Each argument below reaches the compiled concat at the checked-dynamic
// type it has, and the result's elements are numbers (or strings), so the
// program pins the decision and the reads it makes against Node. A value
// that lands as one element keeps its identity in Node and cannot become an
// element of a number[], so the "one element" side is pinned by a number,
// which has nothing to spread.
const attempt = (label, run) => {
  try {
    console.log(label, run());
  } catch (error) {
    console.log(label, `${error.constructor.name}: ${error.message}`);
  }
};

// The length, the joined values, and the indexes the result carries, so a
// hole shows up as a missing key rather than as a value.
const shape = (value) =>
  `len=${value.length} values=[${value.join("|")}] keys=[${Object.keys(value).join("|")}]`;

// A checked-dynamic value, whatever its own type is.
const asAny = (value) => value;

// An array spreads.
attempt("array", () => shape([0].concat(asAny([1, 2]))));

// A number has nothing to spread: it is one element.
attempt("number", () => shape([0].concat(asAny(7))));

// An array-like with @@isConcatSpreadable true spreads its indexes below the
// length, and an index it does not carry stays a hole.
const sparse = { 0: 4, 2: 6, length: 3 };
sparse[Symbol.isConcatSpreadable] = true;
attempt("spreadable", () => shape([0].concat(asAny(sparse))));

// The length goes through ToLength, so a string length counts its digits.
const stringLength = { 0: 8, 1: 9, length: "2" };
stringLength[Symbol.isConcatSpreadable] = true;
attempt("string-length", () => shape([0].concat(asAny(stringLength))));

// A truthy non-boolean counts as true, and the symbol is read before the
// length.
const truthy = { 0: 5, length: 1 };
truthy[Symbol.isConcatSpreadable] = 1;
attempt("truthy", () => shape([0].concat(asAny(truthy))));

// Each argument of one call is decided on its own: a spreadable array-like,
// an array, and a number.
attempt("mixed", () => shape([0].concat(asAny(sparse), [9], asAny(3))));

// A string receiver appends a string, which has nothing to spread.
attempt("string", () => shape(["h"].concat(asAny("ab"))));

// A spreadable array-like's length is read through ToLength, so a length
// that throws does.
const brokenLength = { 0: 1, length: { valueOf: null, toString: null } };
brokenLength[Symbol.isConcatSpreadable] = true;
attempt("length-broken", () => shape([0].concat(asAny(brokenLength))));

// A Proxy answers the symbol read through its handler: the flag first, then
// the length and each index it carries. Only the concat's own reads are
// reported, because the traps a rendering fires would make the order depend
// on how the result is printed.
let trapped = [];
const record = (key) => {
  trapped.push(typeof key === "symbol" ? "symbol" : String(key));
};
const spreadTarget = { 0: 1, 1: 2, length: 2 };
spreadTarget[Symbol.isConcatSpreadable] = true;
const spreadProxy = new Proxy(spreadTarget, {
  get(object, key) {
    record(key);
    return object[key];
  },
});
attempt("proxy-spread", () => {
  trapped = [];
  const out = [0].concat(asAny(spreadProxy));
  const values = out.join("|");
  return `values=[${values}] reads=[${trapped.join("|")}]`;
});
