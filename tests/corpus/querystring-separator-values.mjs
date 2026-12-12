// node:querystring's sep and eq arguments as values: stringify appends each
// one with `+=`, so an object converts at every separator it joins and a
// symbol throws the concatenation's TypeError, while parse converts them once
// with String(value) after the empty-query check. The function-valued encode
// and decode options run in those same loops.
import qs from "node:querystring";

function attempt(label, fn) {
  try {
    console.log(label, "ok", JSON.stringify(fn()));
  } catch (e) {
    console.log(label, "ERR", e.name, e.message);
  }
}

const pairs = { a: "1", b: "2", c: "3" };
const obj = (text) => ({ toString: () => text });
const throwing = {
  toString() {
    throw new RangeError("sep");
  },
};

let conversions = 0;
const counting = { toString: () => (conversions += 1, conversions === 1 ? ";" : "|") };
attempt("stringify stateful sep", () => qs.stringify(pairs, counting));
console.log("stringify stateful sep conversions", conversions);
attempt("stringify object both", () => qs.stringify({ a: ["1", "2"], b: "3" }, obj(";"), obj(":")));
attempt("stringify valueOf first", () => qs.stringify(pairs, { valueOf: () => "V", toString: () => "T" }));
attempt("stringify empty sep", () => qs.stringify({ "": ["", ""], b: "2" }, obj("")));
attempt("stringify array sep and empty array eq", () => qs.stringify(pairs, [";"], []));
attempt("stringify empty array then key", () => qs.stringify({ a: [], b: "2" }, ";"));
attempt("stringify number sep", () => qs.stringify(pairs, 5));
attempt("stringify false sep", () => qs.stringify(pairs, false));
attempt("stringify plain object sep", () => qs.stringify(pairs, {}));
attempt("stringify null prototype sep", () => qs.stringify(pairs, Object.create(null)));
attempt("stringify non-primitive sep", () => qs.stringify(pairs, obj({})));
attempt("stringify throwing sep", () => qs.stringify(pairs, throwing));
attempt("stringify symbol sep", () => qs.stringify(pairs, Symbol("s")));
attempt("stringify symbol sep single key", () => qs.stringify({ a: "1" }, Symbol("s")));
attempt("stringify symbol eq", () => qs.stringify({ a: "1" }, "&", Symbol("s")));
attempt("stringify symbol eq empty array", () => qs.stringify({ a: [] }, "&", Symbol("s")));
attempt("custom object sep", () =>
  qs.stringify(pairs, obj(";"), obj(":"), { encodeURIComponent: (t) => t.toUpperCase() }),
);
attempt("custom symbol eq", () => qs.stringify({ a: "1" }, "&", Symbol("s"), { encodeURIComponent: (t) => t }));
attempt("custom number encoder symbol eq", () =>
  qs.stringify({ a: "x" }, "&", Symbol("s"), { encodeURIComponent: () => 1 }),
);
attempt("custom number encoder", () => qs.stringify({ a: "x" }, "&", 2, { encodeURIComponent: () => 1 }));
attempt("custom empty prefix array", () =>
  qs.stringify({ "": ["", ""] }, "&", obj(""), { encodeURIComponent: (t) => t.toUpperCase() }),
);

const grown = JSON.parse('["1","2"]');
attempt("grow array sep", () => qs.stringify({ a: grown }, { toString: () => (grown.length === 2 && grown.push("3"), "&") }));
console.log("grow array sep length", grown.length);
const shrunk = JSON.parse('["1","2","3"]');
attempt("shrink array sep", () => qs.stringify({ a: shrunk }, { toString: () => (shrunk.length === 3 && shrunk.pop(), "&") }));
console.log("shrink array sep length", shrunk.length);
const eqGrown = JSON.parse('["1","2"]');
attempt("eq grow array", () => qs.stringify({ a: eqGrown }, "&", { toString: () => (eqGrown.length === 2 && eqGrown.push("3"), "=") }));
console.log("eq grow array length", eqGrown.length);

let parseConversions = 0;
const parseSep = { toString: () => (parseConversions += 1, ";") };
attempt("parse counting sep", () => qs.parse("a=1;b=2;c=3", parseSep));
console.log("parse counting sep conversions", parseConversions);
attempt("parse object sep and eq", () => qs.parse("a#1;b#2", obj(";"), obj("#")));
attempt("parse valueOf vs toString sep", () =>
  qs.parse("a=1Vb=2", { valueOf: () => "V", toString: () => "T" }),
);
attempt("parse symbol sep", () => qs.parse("a=1&b=2", Symbol("s")));
attempt("parse throwing sep", () => qs.parse("a=1", throwing));
attempt("parse empty query throwing sep", () => qs.parse("", throwing));
attempt("parse number query throwing sep", () => qs.parse(42, throwing));
attempt("parse decoder object sep", () =>
  qs.parse("a%20b=1;c=2", obj(";"), "=", { decodeURIComponent: (t) => t.toUpperCase() }),
);
