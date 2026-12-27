// A rest binding beside a runtime computed key excludes the property that
// key read, matching Node: the key expression and its ToPropertyKey
// conversion run once, a symbol key compares by identity, and the rest copy
// runs after every read in source order.

function omit(messages, key) {
  const { [key]: said, ...others } = messages ?? {};
  console.log(said, JSON.stringify(others));
}
omit({ a: 1, b: 2 }, "a");
omit({ a: 1, b: 2 }, "b");
omit({ a: 1, b: 2 }, "missing");

// A numeric key converts with ToPropertyKey: 1 names the property "1".
function takeNumeric(source, key) {
  const { [key]: picked, ...rest } = source;
  console.log(picked, JSON.stringify(rest));
}
takeNumeric({ 1: "one", 2: "two" }, 1);
takeNumeric({ 1: "one", 2: "two" }, 2);
takeNumeric({ 1: "one", 2: "two" }, 3);

// The key expression's conversion runs once, not once per use.
let conversions = 0;
const noisyKey = {
  toString() {
    conversions += 1;
    return "a";
  },
};
function countConversions(source, key) {
  const { [key]: picked, ...rest } = source;
  console.log(picked, JSON.stringify(rest));
}
countConversions({ a: "A", b: "B" }, noisyKey);
countConversions({ a: "A" }, noisyKey);
console.log("conversions", conversions);

// Two computed keys mixed with an ordinary binding, all excluded from rest.
const k1 = "b";
const k2 = "d";
const { [k1]: vb, c, [k2]: vd, ...mixedLeft } = { a: 1, b: 2, c: 3, d: 4 };
console.log(vb, c, vd, JSON.stringify(mixedLeft));

// Nested computed bindings with a rest at both levels: each key expression
// converts once, in source order, and each rest excludes only its level's key.
let outerKeyRuns = 0;
let innerKeyRuns = 0;
const outerKey = {
  toString() {
    outerKeyRuns += 1;
    return "a";
  },
};
const innerKey = {
  toString() {
    innerKeyRuns += 1;
    return "x";
  },
};
function nested(source, outer, inner) {
  const { [outer]: { [inner]: innerValue, ...innerRest }, ...outerRest } = source;
  console.log(innerValue, JSON.stringify(innerRest), JSON.stringify(outerRest));
}
nested({ a: { x: 1, y: 2 }, b: 3 }, outerKey, innerKey);
console.log("key runs", outerKeyRuns, innerKeyRuns);

// Distinct symbols with one description: the read and the exclusion both use
// the key's identity.
const first = Symbol("tag");
const second = Symbol("tag");
const tagged = { [first]: "first", [second]: "second", plain: 1 };
const { [first]: onlyFirst, ...withoutFirst } = tagged;
console.log(onlyFirst, withoutFirst[first], withoutFirst[second], withoutFirst.plain);
console.log("symbols left", Object.getOwnPropertySymbols(withoutFirst).length);

function pickSymbol(source, key) {
  const { [key]: picked, ...rest } = source;
  console.log(picked, rest[first], rest[second], Object.getOwnPropertySymbols(rest).length);
}
pickSymbol(tagged, second);
pickSymbol(tagged, first);

// A computed key whose Symbol.toPrimitive answers a symbol: Node runs the
// hook once with the "string" hint and keeps the symbol as the property key.
const shared = Symbol("shared");
let primitiveHints = 0;
let primitiveCalls = 0;
const symbolKey = {
  [Symbol.toPrimitive](hint) {
    primitiveCalls += 1;
    primitiveHints = hint;
    return shared;
  },
};
function pickPrimitive(source, key) {
  const { [key]: value, ...rest } = source;
  console.log(value, JSON.stringify(rest), rest[shared], primitiveHints, primitiveCalls);
}
pickPrimitive({ [shared]: 7, b: 1 }, symbolKey);
pickPrimitive({ b: 1 }, symbolKey);

// Evaluation order: key conversion, the keyed read, each remaining own
// property's read, then the rest copy.
const order = [];
const tracedSource = {
  get a() {
    order.push("get a");
    return 1;
  },
  get b() {
    order.push("get b");
    return 2;
  },
};
const tracedKey = {
  toString() {
    order.push("key");
    return "a";
  },
};
function trace(source, key) {
  const { [key]: traced, ...traceRest } = source;
  order.push("rest");
  console.log(traced, JSON.stringify(traceRest), order.join(","));
}
trace(tracedSource, tracedKey);

// A default applies to the undefined read; the rest copy still excludes the
// key.
function defaulted(source, key) {
  const { [key]: value = "fallback", ...rest } = source;
  console.log(value, JSON.stringify(rest));
}
defaulted({ a: undefined, b: 1 }, "a");
defaulted({ b: 1 }, "a");
defaulted({ a: null, b: 1 }, "a");

// The same conversion reaches the shared ToPropertyKey helpers: Object and
// Reflect defineProperty keep the symbol a key object answers, and String()
// renders a symbol but throws for an object whose conversion answers one.
const sharedKey = Symbol("shared");
let converted = 0;
const converter = {
  [Symbol.toPrimitive]() {
    converted += 1;
    return sharedKey;
  },
};
const defined = { b: 1 };
Object.defineProperty(defined, converter, { value: 9, enumerable: true });
console.log(
  converted,
  defined[sharedKey],
  Reflect.getOwnPropertyDescriptor(defined, sharedKey)?.value,
  Object.getOwnPropertySymbols(defined).length,
);
const reflected = {};
Reflect.defineProperty(reflected, converter, { value: 10 });
console.log(converted, Reflect.getOwnPropertyDescriptor(reflected, sharedKey)?.value);
function stringOf(value) {
  try {
    console.log("string", String(value));
  } catch (error) {
    console.log("string threw", error.name);
  }
}
stringOf(sharedKey);
stringOf(converter);

// A nullish source throws before the first key converts, so its side effect
// never runs.
let ranKey = 0;
const throwingKey = {
  toString() {
    ranKey += 1;
    return "a";
  },
};
function nullish(source, key) {
  const { [key]: value, ...rest } = source;
  return [value, rest];
}
for (const source of [null, undefined]) {
  try {
    nullish(source, throwingKey);
    console.log("no throw");
  } catch (error) {
    console.log(error.name, ranKey);
  }
}
