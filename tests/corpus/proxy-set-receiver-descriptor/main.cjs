// A Proxy with no set trap follows OrdinarySet: the RECEIVER's own property
// (through its getOwnPropertyDescriptor trap) decides whether a writable
// data write proceeds, and a throwing trap propagates.
const target = { open: 1 };
const seen = [];
const proxy = new Proxy(target, {
  getOwnPropertyDescriptor(t, key) {
    seen.push(String(key));
    if (key === "open") {
      return { value: target.open, writable: false, enumerable: true, configurable: true };
    }
    return Reflect.getOwnPropertyDescriptor(t, key);
  },
});
proxy.open = 2;
proxy.fresh = 3;
console.log("target", target.open, target.fresh);
console.log("seen", seen.join(","));

const thrower = new Proxy(
  {},
  {
    getOwnPropertyDescriptor() {
      throw new Error("blocked");
    },
  },
);
try {
  thrower.x = 1;
  console.log("thrower", "wrote");
} catch (err) {
  console.log("thrower", err.message);
}

// An accessor's own descriptor on the receiver refuses a data write.
const accessorTarget = {};
const accessorProxy = new Proxy(accessorTarget, {
  getOwnPropertyDescriptor() {
    return { get() { return 1; }, enumerable: true, configurable: true };
  },
});
accessorProxy.x = 2;
console.log("accessor", accessorTarget.x);
