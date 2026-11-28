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
