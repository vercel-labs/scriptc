// util.isDeepStrictEqual reads `constructor` and Symbol.toStringTag with a Get
// before it settles a value's kind, so an accessor runs its getter with the
// value as `this`, and the constructor gate compares a built-in by native
// identity rather than by the name that built-in carries.
const { isDeepStrictEqual: equal } = require("node:util");

function attempt(label, run) {
  try {
    console.log(label + ": " + String(run()));
  } catch (error) {
    console.log(label + ": threw " + error.name + ": " + error.message);
  }
}

const tally = () => ({ reads: 0 });
const ownValue = (value) => Object.defineProperty({}, "constructor", { value });
function ownGetter(value, counter) {
  return Object.defineProperty({}, "constructor", {
    get() {
      counter.reads += 1;
      return value;
    },
  });
}

const First = function First() {};
for (const [label, left, right] of [
  ["own-data-vs-missing", { x: 1, constructor: First }, { x: 1 }],
  ["own-data-same", { x: 1, constructor: First }, { x: 1, constructor: First }],
  ["own-data-undefined-vs-missing", { x: 1, constructor: undefined }, { x: 1 }],
  ["own-data-null", { x: 1, constructor: null }, { x: 1, constructor: null }],
]) attempt(label, () => equal(left, right));

const left = tally();
const right = tally();
attempt("own-accessor-same", () => equal(ownGetter(Object, left), ownGetter(Object, right)));
console.log("own-accessor-same-reads: " + left.reads + "/" + right.reads);
attempt("own-accessor-throws", () =>
  equal(
    Object.defineProperty({}, "constructor", {
      get() {
        throw new RangeError("ctor-boom");
      },
    }),
    [],
  ),
);

const UserMap = class Map {};
const UserSet = class Set {};
attempt("user-class-named-map-vs-set", () => equal(ownGetter(UserMap, tally()), ownGetter(UserSet, tally())));
attempt("user-class-instances", () => equal(new UserMap(), new UserMap()));
attempt("user-class-instances-differ", () => equal(new UserMap(), new UserSet()));

const builtins = [Object, Array, Map, Set, WeakMap, RegExp, Date, Error, Uint8Array, Float64Array, Buffer, DataView, ArrayBuffer];
for (const builtin of builtins) attempt("builtin-" + builtin.name, () => equal(ownGetter(builtin, tally()), {}));
for (const userClass of [UserMap, UserSet, class Uint8Array {}, class Buffer {}, class DataView {}])
  attempt("user-" + userClass.name, () => equal(ownGetter(userClass, tally()), {}));

function tagged(counter, value) {
  const object = { x: 1 };
  Object.defineProperty(object, Symbol.toStringTag, {
    get() {
      counter.reads += 1;
      return value;
    },
  });
  return object;
}

for (const [label, leftTag, rightTag] of [
  ["same", "Custom", "Custom"],
  ["differ", "One", "Two"],
  ["undefined", undefined, undefined],
]) {
  const leftCounter = tally();
  const rightCounter = tally();
  attempt("tag-accessor-" + label, () => equal(tagged(leftCounter, leftTag), tagged(rightCounter, rightTag)));
  console.log("tag-accessor-" + label + "-reads: " + leftCounter.reads + "/" + rightCounter.reads);
}
attempt("tag-accessor-undefined-vs-object-string", () =>
  equal(tagged(tally(), undefined), tagged(tally(), "Object")),
);
function throwingTag() {
  const object = { x: 1 };
  Object.defineProperty(object, Symbol.toStringTag, {
    get() {
      throw new SyntaxError("tag-boom");
    },
  });
  return object;
}
attempt("tag-accessor-throws", () => equal(throwingTag(), { x: 1 }));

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

const arrayLeft = tally();
const arrayRight = tally();
attempt("tag-array-same", () => equal(taggedArray(arrayLeft, "T"), taggedArray(arrayRight, "T")));
console.log("tag-array-same-reads: " + arrayLeft.reads + "/" + arrayRight.reads);
attempt("tag-array-differ", () => equal(taggedArray(tally(), "T"), taggedArray(tally(), "U")));
function throwingTagArray() {
  const array = JSON.parse("[1,2]");
  Object.defineProperty(array, Symbol.toStringTag, {
    get() {
      throw new SyntaxError("arr-tag-boom");
    },
  });
  return array;
}
attempt("tag-array-unequal-len", () => equal(throwingTagArray(), JSON.parse("[1]")));
attempt("tag-array-vs-object", () => equal(throwingTagArray(), JSON.parse('{"x":0,"y":0}'), true));
attempt("tag-error-throws", () => {
  const err = new Error("e");
  Object.defineProperty(err, Symbol.toStringTag, {
    get() {
      throw new SyntaxError("err-tag-boom");
    },
  });
  return equal(err, new Error("e"));
});
attempt("own-constructor-SharedArrayBuffer", () => equal(ownValue(SharedArrayBuffer), {}));

function dataTag(value) {
  const object = { x: 1 };
  Object.defineProperty(object, Symbol.toStringTag, { value });
  return object;
}
attempt("tag-data-object-string", () => equal(dataTag("Object"), { x: 1 }));
attempt("tag-data-other-string", () => equal(dataTag("A"), { x: 1 }));
attempt("tag-inherited", () => {
  const inherited = {
    get [Symbol.toStringTag]() {
      return "Inherited";
    },
  };
  const first = Object.create(inherited);
  const second = Object.create(inherited);
  first.x = 1;
  second.x = 1;
  return equal(first, second);
});
