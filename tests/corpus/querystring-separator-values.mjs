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

// One conversion per separator stringify appends.
let conversions = 0;
const counting = {
  toString() {
    conversions += 1;
    return conversions === 1 ? ";" : "|";
  },
};
attempt("stringify stateful sep", () => qs.stringify(pairs, counting));
console.log("stringify stateful sep conversions", conversions);

attempt("stringify object sep", () => qs.stringify(pairs, { toString: () => ";" }));
attempt("stringify object eq", () => qs.stringify(pairs, "&", { toString: () => "#" }));
attempt("stringify object both", () =>
  qs.stringify({ a: ["1", "2"], b: "3" }, { toString: () => ";" }, { toString: () => ":" }),
);
attempt("stringify object eq arrays", () =>
  qs.stringify({ a: ["1", "2", "3"] }, "&", { toString: () => "#" }),
);
attempt("stringify valueOf sep", () =>
  qs.stringify(pairs, { valueOf: () => "V", toString: () => "T" }),
);
attempt("stringify empty sep", () => qs.stringify(pairs, { toString: () => "" }));
attempt("stringify empty sep empty key", () =>
  qs.stringify({ "": "", b: "2" }, "&", { toString: () => "" }),
);
// A field that appends nothing still separates the next array element, while
// an empty array adds no separator of its own.
let emptyPrefixConversions = 0;
const emptyPrefix = {
  toString() {
    emptyPrefixConversions += 1;
    return "";
  },
};
attempt("stringify empty prefix array", () => qs.stringify({ "": ["", ""] }, "&", emptyPrefix));
console.log("stringify empty prefix conversions", emptyPrefixConversions);
attempt("stringify empty key array", () => qs.stringify({ "": ["", ""] }, "&"));
attempt("stringify empty array then key", () => qs.stringify({ a: [], b: "2" }, ";"));
attempt("stringify array sep", () => qs.stringify(pairs, [";"]));
attempt("stringify array eq", () => qs.stringify(pairs, "&", []));
attempt("stringify date sep", () => qs.stringify(pairs, new Date(0)));
attempt("stringify boxed sep", () => qs.stringify(pairs, new String(";")));
attempt("stringify function sep", () => qs.stringify(pairs, function named() {}));
attempt("stringify plain object", () => qs.stringify(pairs, {}));
attempt("stringify null prototype sep", () => qs.stringify(pairs, Object.create(null)));
attempt("stringify no primitive sep", () => qs.stringify(pairs, { toString: () => ({}) }));
attempt("stringify throwing sep", () =>
  qs.stringify(pairs, {
    toString() {
      throw new RangeError("sep");
    },
  }),
);
attempt("stringify number sep", () => qs.stringify(pairs, 5));
attempt("stringify bigint sep", () => qs.stringify(pairs, 10n));
attempt("stringify false sep", () => qs.stringify(pairs, false));
attempt("stringify zero sep", () => qs.stringify(pairs, 0));
attempt("stringify NaN sep", () => qs.stringify(pairs, NaN));
attempt("stringify undefined sep", () => qs.stringify(pairs, undefined));

attempt("stringify symbol single key", () => qs.stringify({ a: "1" }, Symbol("s")));
attempt("stringify symbol sep", () => qs.stringify(pairs, Symbol("s")));
attempt("stringify symbol eq", () => qs.stringify({ a: "1" }, "&", Symbol("s")));
attempt("stringify symbol eq empty array", () => qs.stringify({ a: [] }, "&", Symbol("s")));
attempt("stringify symbol eq no keys", () => qs.stringify({}, "&", Symbol("s")));

attempt("custom object sep", () =>
  qs.stringify(
    pairs,
    { toString: () => ";" },
    { toString: () => ":" },
    { encodeURIComponent: (text) => text.toUpperCase() },
  ),
);
attempt("custom symbol sep", () =>
  qs.stringify(pairs, Symbol("s"), "=", { encodeURIComponent: (text) => text }),
);
attempt("custom symbol eq", () =>
  qs.stringify({ a: "1" }, "&", Symbol("s"), { encodeURIComponent: (text) => text }),
);
attempt("custom number key", () =>
  qs.stringify({ a: "x" }, "&", 2, { encodeURIComponent: () => 1 }),
);
attempt("custom number key symbol eq", () =>
  qs.stringify({ a: "x" }, "&", Symbol("s"), { encodeURIComponent: () => 1 }),
);
attempt("custom empty prefix array", () =>
  qs.stringify({ "": ["", ""] }, "&", { toString: () => "" }, {
    encodeURIComponent: (text) => text,
  }),
);
attempt("custom empty array then key", () =>
  qs.stringify({ a: [], b: "2" }, ";", "=", { encodeURIComponent: (text) => text }),
);
attempt("custom empty key empty eq", () =>
  qs.stringify({ "": "", b: "2" }, "&", { toString: () => "" }, {
    encodeURIComponent: (text) => text,
  }),
);

// An array's length reads once, after the key's eq conversion and before any
// separator runs; its elements read as the loop reaches them.
const grown = JSON.parse('["1","2"]');
let growOnce = 0;
attempt("grow array sep", () =>
  qs.stringify({ a: grown }, {
    toString() {
      if (growOnce++ === 0) grown.push("3");
      return "&";
    },
  }),
);
console.log("grow array sep length", grown.length);

const shrunk = JSON.parse('["1","2","3"]');
let shrinkOnce = 0;
attempt("shrink array sep", () =>
  qs.stringify({ a: shrunk }, {
    toString() {
      if (shrinkOnce++ === 0) shrunk.pop();
      return "&";
    },
  }),
);
console.log("shrink array sep length", shrunk.length);

const eqGrown = JSON.parse('["1","2"]');
let eqOnce = 0;
attempt("eq grow array", () =>
  qs.stringify({ a: eqGrown }, "&", {
    toString() {
      if (eqOnce++ === 0) eqGrown.push("3");
      return "=";
    },
  }),
);
console.log("eq grow array length", eqGrown.length);

attempt("parse object sep", () => qs.parse("a=1;b=2", { toString: () => ";" }));
attempt("parse object eq", () => qs.parse("a#1&b#2", "&", { toString: () => "#" }));
attempt("parse valueOf sep", () =>
  qs.parse("a=1Vb=2", { valueOf: () => "V", toString: () => "T" }),
);
attempt("parse array sep", () => qs.parse("a=1;b=2", [";"]));
attempt("parse symbol sep", () => qs.parse("a=1&b=2", Symbol("s")));
attempt("parse symbol eq", () => qs.parse("a=1&b=2", "&", Symbol("s")));
attempt("parse throwing sep", () =>
  qs.parse("a=1", {
    toString() {
      throw new RangeError("sep");
    },
  }),
);
attempt("parse empty query throwing sep", () =>
  qs.parse("", {
    toString() {
      throw new RangeError("sep");
    },
  }),
);
attempt("parse number query throwing sep", () =>
  qs.parse(
    42,
    {
      toString() {
        throw new RangeError("sep");
      },
    },
  ),
);

// parse converts each separator once, however many pairs it scans.
let parseConversions = 0;
const parseSep = {
  toString() {
    parseConversions += 1;
    return ";";
  },
};
attempt("parse counting sep", () => qs.parse("a=1;b=2;c=3", parseSep));
console.log("parse counting sep conversions", parseConversions);
attempt("parse decoder object sep", () =>
  qs.parse("a%20b=1;c=2", { toString: () => ";" }, "=", {
    decodeURIComponent: (text) => text.toUpperCase(),
  }),
);
attempt("parse decoder throwing sep", () =>
  qs.parse("a=1", {
    toString() {
      throw new RangeError("sep");
    },
  }, "=", { decodeURIComponent: (text) => text }),
);
