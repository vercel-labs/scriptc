// util.isDeepStrictEqual reads Symbol.toStringTag with a Get, so an accessor
// tag runs its getter with the object as `this`. Node's tag gates read the
// first side's tag three times and the second side's once or twice: a pair
// whose tags are undefined compares the "[object X]" strings instead, and a
// getter that throws reaches the caller.
const { isDeepStrictEqual: equal } = require("node:util");

function show(label, value) {
  console.log(label + ": " + String(value));
}

function attempt(label, run) {
  try {
    show(label, run());
  } catch (error) {
    show(label, "threw " + error.name + ": " + error.message);
  }
}

function tagged(counter, value, enumerable) {
  const object = { x: 1 };
  Object.defineProperty(object, Symbol.toStringTag, {
    get() {
      counter.reads += 1;
      return value;
    },
    enumerable: Boolean(enumerable),
  });
  return object;
}

const sameLeft = { reads: 0 };
const sameRight = { reads: 0 };
attempt("tag-same-string", () => equal(tagged(sameLeft, "Custom"), tagged(sameRight, "Custom")));
show("tag-same-string-reads", sameLeft.reads + "/" + sameRight.reads);

const differLeft = { reads: 0 };
const differRight = { reads: 0 };
attempt("tag-differ", () => equal(tagged(differLeft, "One"), tagged(differRight, "Two")));
show("tag-differ-reads", differLeft.reads + "/" + differRight.reads);

const undefinedLeft = { reads: 0 };
const undefinedRight = { reads: 0 };
attempt("tag-undefined", () =>
  equal(tagged(undefinedLeft, undefined), tagged(undefinedRight, undefined)),
);
show("tag-undefined-reads", undefinedLeft.reads + "/" + undefinedRight.reads);

const numberLeft = { reads: 0 };
const numberRight = { reads: 0 };
attempt("tag-number", () => equal(tagged(numberLeft, 5), tagged(numberRight, 5)));
show("tag-number-reads", numberLeft.reads + "/" + numberRight.reads);

const mixedLeft = { reads: 0 };
const mixedRight = { reads: 0 };
attempt("tag-number-vs-string", () => equal(tagged(mixedLeft, 5), tagged(mixedRight, "5")));
show("tag-number-vs-string-reads", mixedLeft.reads + "/" + mixedRight.reads);

const shared = {};
const objectLeft = { reads: 0 };
const objectRight = { reads: 0 };
attempt("tag-shared-object", () => equal(tagged(objectLeft, shared), tagged(objectRight, shared)));
show("tag-shared-object-reads", objectLeft.reads + "/" + objectRight.reads);

const oneSide = { reads: 0 };
attempt("tag-one-side", () => equal(tagged(oneSide, "One"), { x: 1 }));
show("tag-one-side-reads", oneSide.reads);

const undefinedVsObjectLeft = { reads: 0 };
const undefinedVsObjectRight = { reads: 0 };
attempt("tag-undefined-vs-object-string", () =>
  equal(tagged(undefinedVsObjectLeft, undefined), tagged(undefinedVsObjectRight, "Object")),
);
show(
  "tag-undefined-vs-object-string-reads",
  undefinedVsObjectLeft.reads + "/" + undefinedVsObjectRight.reads,
);

attempt("tag-getter-throws", () => {
  const object = { x: 1 };
  Object.defineProperty(object, Symbol.toStringTag, {
    get() {
      throw new SyntaxError("tag-boom");
    },
  });
  return equal(object, { x: 1 });
});

const arrayLeft = { reads: 0 };
const arrayRight = { reads: 0 };
function taggedArray(counter, value) {
  const array = JSON.parse("[1,2]");
  Object.defineProperty(array, Symbol.toStringTag, {
    get() {
      counter.reads += 1;
      return value;
    },
  });
  return array;
}
attempt("array-tag-same", () => equal(taggedArray(arrayLeft, "T"), taggedArray(arrayRight, "T")));
show("array-tag-same-reads", arrayLeft.reads + "/" + arrayRight.reads);

const arrayDifferLeft = { reads: 0 };
const arrayDifferRight = { reads: 0 };
attempt("array-tag-differ", () =>
  equal(taggedArray(arrayDifferLeft, "T"), taggedArray(arrayDifferRight, "U")),
);
show("array-tag-differ-reads", arrayDifferLeft.reads + "/" + arrayDifferRight.reads);

function throwingTagArray() {
  const array = JSON.parse("[]");
  Object.defineProperty(array, Symbol.toStringTag, {
    get() {
      throw new Error("array-tag");
    },
  });
  return array;
}
attempt("array-length-before-tag", () => equal(throwingTagArray(), [0]));
attempt("array-tag-read-same-length", () => equal(throwingTagArray(), []));
attempt("array-vs-plain-record-tag", () => equal(throwingTagArray(), JSON.parse("{}"), true));

function taggedError() {
  const error = new Error("x");
  Object.defineProperty(error, Symbol.toStringTag, {
    get() {
      throw new SyntaxError("error-tag");
    },
  });
  return error;
}
attempt("error-tag-getter", () => equal(taggedError(), new Error("x")));
attempt("error-vs-plain-record", () => equal(new Error("x"), { x: 1 }));
attempt("error-vs-error", () => equal(new Error("x"), new Error("x")));

const inherited = { get [Symbol.toStringTag]() { return "Inherited"; } };
function inheritedPair() {
  const left = Object.create(inherited);
  const right = Object.create(inherited);
  left.x = 1;
  right.x = 1;
  return equal(left, right);
}
attempt("inherited-tag-getter", inheritedPair);

function dataTag(value, enumerable) {
  const object = { x: 1 };
  Object.defineProperty(object, Symbol.toStringTag, { value, enumerable: Boolean(enumerable) });
  return object;
}
attempt("data-tag-same", () => equal(dataTag("A"), dataTag("A")));
attempt("data-tag-differ", () => equal(dataTag("A"), dataTag("B")));
attempt("data-tag-vs-missing", () => equal(dataTag("A"), { x: 1 }));
attempt("data-tag-enumerable", () => equal(dataTag("A", true), dataTag("A", true)));
attempt("data-tag-enumerable-vs-not", () => equal(dataTag("A", true), dataTag("A")));
attempt("data-tag-object-string", () => equal(dataTag("Object"), { x: 1 }));

class Tagged {
  constructor() {
    this.x = 1;
  }
  get [Symbol.toStringTag]() {
    return "Tagged";
  }
}
attempt("class-tag-getter", () => equal(new Tagged(), new Tagged()));
attempt("class-tag-vs-plain", () => equal(new Tagged(), tagged({ reads: 0 }, "Tagged")));
