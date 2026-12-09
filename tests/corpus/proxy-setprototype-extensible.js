// An extensible target has no prototype constraint, so a successful
// setPrototypeOf trap does not read the target's prototype (a nested Proxy
// getPrototypeOf trap must not run).
let protoReads = 0;
const target = new Proxy(
  {},
  {
    getPrototypeOf() {
      protoReads++;
      throw new Error("nested prototype read");
    },
  },
);
let setTrapCalls = 0;
const outer = new Proxy(target, {
  setPrototypeOf() {
    setTrapCalls++;
    return true;
  },
});
let result;
try {
  result = Reflect.setPrototypeOf(outer, {});
} catch (error) {
  result = error.message;
}
console.log(result, setTrapCalls, protoReads);
