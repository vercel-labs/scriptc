// assert deep equality snapshots the enumerable own keys before it runs a
// getter, as Object.keys does in Node: a getter that deletes a later key does
// not end the walk before that key is compared, so the missing value still
// fails the assertion; a key a getter adds after the snapshot is not visited.
import assert from "node:assert";

const verdict = (label, run) => {
  try {
    run();
    console.log(label, "ok");
  } catch (error) {
    console.log(label, "threw", error.name, error.code ?? "no code");
  }
};

const actualDeletesLater = () => {
  const actual = {};
  Object.defineProperty(actual, "x", {
    enumerable: true,
    configurable: true,
    get() {
      delete actual.y;
      return 1;
    },
  });
  actual.y = 2;
  return [actual, { x: 1, y: 2 }];
};

verdict("strict actual getter deletes later", () => {
  const [actual, expected] = actualDeletesLater();
  assert.deepStrictEqual(actual, expected);
});
verdict("loose actual getter deletes later", () => {
  const [actual, expected] = actualDeletesLater();
  assert.deepEqual(actual, expected);
});

const expectedDeletesLater = () => {
  const expected = {};
  Object.defineProperty(expected, "x", {
    enumerable: true,
    configurable: true,
    get() {
      delete expected.y;
      return 1;
    },
  });
  expected.y = 2;
  return [{ x: 1, y: 2 }, expected];
};

verdict("strict expected getter deletes later", () => {
  const [actual, expected] = expectedDeletesLater();
  assert.deepStrictEqual(actual, expected);
});
verdict("loose expected getter deletes later", () => {
  const [actual, expected] = expectedDeletesLater();
  assert.deepEqual(actual, expected);
});

const actualAddsKey = () => {
  const actual = {};
  Object.defineProperty(actual, "x", {
    enumerable: true,
    configurable: true,
    get() {
      actual.z = 3;
      return 1;
    },
  });
  return [actual, { x: 1 }];
};

verdict("strict actual getter adds later", () => {
  const [actual, expected] = actualAddsKey();
  assert.deepStrictEqual(actual, expected);
});
verdict("loose actual getter adds later", () => {
  const [actual, expected] = actualAddsKey();
  assert.deepEqual(actual, expected);
});

// A getter that deletes a later key whose own value is undefined: the
// snapshot fixes which keys the walk visits, and the expected value is a live
// read, so the deleted key still answers undefined and matches the actual
// side. The same rule applies to an array's named properties, and a deleted
// own key may uncover an inherited value.

const undefinedDeleteObject = () => {
  const object = {};
  Object.defineProperty(object, "x", {
    enumerable: true,
    configurable: true,
    get() {
      delete object.y;
      return 1;
    },
  });
  object.y = undefined;
  return object;
};

const undefinedDeleteArray = () => {
  const array = [];
  Object.defineProperty(array, "x", {
    enumerable: true,
    configurable: true,
    get() {
      delete array.y;
      return 1;
    },
  });
  array.y = undefined;
  return array;
};

const expectedUndefinedNamedArray = () => {
  const array = [];
  array.x = 1;
  array.y = undefined;
  return array;
};

verdict("strict expected getter deletes undefined", () => {
  assert.deepStrictEqual({ x: 1, y: undefined }, undefinedDeleteObject());
});
verdict("loose expected getter deletes undefined", () => {
  assert.deepEqual({ x: 1, y: undefined }, undefinedDeleteObject());
});
verdict("partial expected getter deletes undefined", () => {
  assert.partialDeepStrictEqual({ x: 1, y: undefined }, undefinedDeleteObject());
});
verdict("strict actual getter deletes undefined", () => {
  assert.deepStrictEqual(undefinedDeleteObject(), { x: 1, y: undefined });
});
verdict("loose actual getter deletes undefined", () => {
  assert.deepEqual(undefinedDeleteObject(), { x: 1, y: undefined });
});

verdict("strict array named expected getter deletes undefined", () => {
  assert.deepStrictEqual(expectedUndefinedNamedArray(), undefinedDeleteArray());
});
verdict("loose array named expected getter deletes undefined", () => {
  assert.deepEqual(expectedUndefinedNamedArray(), undefinedDeleteArray());
});
verdict("partial array named expected getter deletes undefined", () => {
  assert.partialDeepStrictEqual(expectedUndefinedNamedArray(), undefinedDeleteArray());
});

const inheritedPair = () => {
  const proto = { y: 1 };
  const actual = Object.create(proto);
  actual.x = 1;
  actual.y = 1;
  const expected = Object.create(proto);
  Object.defineProperty(expected, "x", {
    enumerable: true,
    configurable: true,
    get() {
      delete expected.y;
      return 1;
    },
  });
  expected.y = undefined;
  return [actual, expected];
};

verdict("strict expected getter uncovers inherited value", () => {
  const [actual, expected] = inheritedPair();
  assert.deepStrictEqual(actual, expected);
});
verdict("partial expected getter uncovers inherited value", () => {
  const [actual, expected] = inheritedPair();
  assert.partialDeepStrictEqual(actual, expected);
});
