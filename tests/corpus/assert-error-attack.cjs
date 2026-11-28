// Security regressions for the Error comparison and the ifError renderer:
// user code that runs in the middle of a comparison or render (a getter, a
// custom inspector) mutates the structures the runtime is walking. Nothing
// it does may free storage the walk still reads, and it may only ever throw
// a catchable error.
const assert = require("node:assert");
const util = require("node:util");

const show = (label, f) => {
  try {
    f();
    console.log(label, "ok");
  } catch (e) {
    console.log(label, e.name, JSON.stringify(e.message));
  }
};

// A custom inspector on a Map key clears the map before the renderer reads
// the key's value: the render answers the entries it started with and the
// inspector's error is the one that escapes.
const cleared = new Map();
class ClearingKey {
  [util.inspect.custom]() {
    cleared.clear();
    throw new RangeError("key");
  }
}
cleared.set(new ClearingKey(), 1);
show("map-clear", () => assert.ifError(cleared));

// An accessor whose getter deletes its own descriptor: the getter keeps
// running after its property (and the function's own entry) is gone.
const deleting = () => {
  const e = new Error("x");
  Reflect.defineProperty(e, "cause", {
    configurable: true,
    get() {
      delete this.cause;
      return 1;
    },
  });
  return e;
};
show("self-deleting-getter", () => assert.deepStrictEqual(deleting(), deleting()));

// An Error class check runs the compared error's constructor getter, which
// mutates the container the walk is inside: the walk keeps its own
// references and answers the mutation, as Node does.
class MyError extends Error {}
const hold = (v) => v;
const a = new MyError("x");
const b = new MyError("x");
const left = hold({ e: a, x: 1 });
const right = hold({ e: b, x: 1 });
Reflect.defineProperty(a, "constructor", {
  configurable: true,
  get() {
    right.x = 3;
    return MyError;
  },
});
const verdict = (label, f) => {
  try {
    f();
    console.log(label, "ok");
  } catch (e) {
    console.log(label, e.name);
  }
};
// The verdict only: the failure text renders the nested errors' stacks,
// which carry absolute paths.
verdict("ancestor-mutation", () => assert.deepStrictEqual(left, right));
